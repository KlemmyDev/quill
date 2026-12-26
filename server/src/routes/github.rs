//! Settings, GitHub and coding: connecting GitHub, and the coding container.

use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap},
    response::{IntoResponse, Redirect, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::ReadyUser,
    builds,
    error::{AppError, AppResult},
    github_app,
    state::AppState,
    store,
    util::{random_token, sha256_hex},
    worker,
};

const WORKER_KEY: &str = "worker_key";

pub async fn status(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_admin()?;
    let apps: Vec<Value> = github_app::refresh(&s)
        .await
        .into_iter()
        .map(|a| json!({ "id": a.id, "owner": a.owner, "org": a.org, "installed": a.installation.is_some(), "install_url": install_url(&a) }))
        .collect();
    let set = store::get_setting(&s.db, WORKER_KEY).await?.is_some_and(|k| !k.is_empty());
    Ok(Json(json!({ "accounts": apps, "worker": { "set": set, "online": worker::online() }, "repo": s.cfg.repo })))
}

fn install_url(a: &github_app::App) -> String {
    format!("{}/apps/{}/installations/new", github_app::web(), a.slug)
}

/// Connections under way: the state GitHub hands back, who started it, when.
static STARTED: LazyLock<Mutex<HashMap<String, (String, Instant)>>> = LazyLock::new(Default::default);

#[derive(Deserialize)]
pub struct Connect {
    /// An organisation's name, or empty for the admin's own account.
    #[serde(default)]
    org: String,
    origin: String,
}

/// What the browser posts to GitHub to make the App.
pub async fn connect(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<Connect>) -> AppResult<Json<Value>> {
    who.require_admin()?;
    let _ = &s;
    let org = b.org.trim().trim_start_matches("https://github.com/").trim_matches('/');
    if !org.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') || org.len() > 39 {
        return Err(AppError::bad("org", "Type the organisation's name as it is in its GitHub address."));
    }
    let origin = b.origin.trim_end_matches('/');
    let host = origin.strip_prefix("https://").or_else(|| origin.strip_prefix("http://")).unwrap_or("");
    if host.is_empty() || !host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']')) {
        return Err(AppError::bad("origin", "Open Quill in a browser to connect GitHub."));
    }
    let state = random_token();
    {
        let mut m = STARTED.lock().unwrap();
        m.retain(|_, (_, t)| t.elapsed() < Duration::from_secs(3600));
        m.insert(state.clone(), (who.user.id.clone(), Instant::now()));
    }
    // App names are unique across GitHub.
    let label: String = if org.is_empty() { "Family" } else { org }.chars().take(18).collect();
    let name = format!("Quill {label} {}", &random_token()[..6]);
    let at = if org.is_empty() { "/settings/apps/new".to_string() } else { format!("/organizations/{org}/settings/apps/new") };
    Ok(Json(json!({ "url": format!("{}{at}?state={state}", github_app::web()), "manifest": github_app::manifest(origin, &name).to_string() })))
}

#[derive(Deserialize)]
pub struct Back {
    #[serde(default)]
    code: String,
    #[serde(default)]
    state: String,
}

/// GitHub sends the admin back here with a one-time code; then on to install it.
pub async fn callback(State(s): State<AppState>, ReadyUser(who): ReadyUser, Query(q): Query<Back>) -> AppResult<Redirect> {
    who.require_admin()?;
    let ok = STARTED.lock().unwrap().remove(&q.state).is_some_and(|(u, t)| u == who.user.id && t.elapsed() < Duration::from_secs(3600));
    if !ok {
        return Ok(Redirect::to("/settings/github?problem=expired"));
    }
    match github_app::finish(&s, &q.code).await {
        Ok(a) => {
            store::audit(&s.db, Some(&who.user.id), "github.connect", Some(&a.owner), None).await;
            Ok(Redirect::to(&install_url(&a)))
        }
        Err(e) => {
            tracing::warn!("connecting GitHub: {e}");
            Ok(Redirect::to("/settings/github?problem=failed"))
        }
    }
}

pub async fn disconnect(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    who.require_admin()?;
    github_app::remove(&s, id).await?;
    store::audit(&s.db, Some(&who.user.id), "github.disconnect", Some(&id.to_string()), None).await;
    Ok(Json(json!({ "ok": true })))
}

pub async fn repos(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_admin()?;
    Ok(Json(json!({ "repos": github_app::repos(&s).await.map_err(|e| AppError::bad("github", e))? })))
}

// ---------- The coding container ----------

/// A new key for the container. Shown once; only its hash is kept.
pub async fn worker_setup(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_admin()?;
    let key = random_token();
    store::set_setting(&s.db, WORKER_KEY, &sha256_hex(&key)).await?;
    worker::forget();
    store::audit(&s.db, Some(&who.user.id), "worker.setup", None, None).await;
    Ok(Json(json!({ "key": key })))
}

pub async fn worker_remove(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_admin()?;
    store::set_setting(&s.db, WORKER_KEY, "").await?;
    worker::forget();
    store::audit(&s.db, Some(&who.user.id), "worker.remove", None, None).await;
    Ok(Json(json!({ "ok": true })))
}

async fn is_worker(s: &AppState, h: &HeaderMap) -> AppResult<()> {
    let key = h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).unwrap_or("");
    let want = store::get_setting(&s.db, WORKER_KEY).await?.unwrap_or_default();
    // Comparing hashes: timing says nothing useful about the key.
    if !key.is_empty() && !want.is_empty() && sha256_hex(key) == want { Ok(()) } else { Err(AppError::Unauthorized) }
}

pub async fn worker_next(State(s): State<AppState>, h: HeaderMap) -> AppResult<Response> {
    is_worker(&s, &h).await?;
    let job = match worker::next().await {
        Some(j) => serde_json::to_value(j).unwrap_or_default(),
        None => json!({}),
    };
    Ok(([(worker::FINGERPRINT, worker::fingerprint())], Json(job)).into_response())
}

#[derive(Deserialize)]
pub struct Done {
    id: String,
    ok: bool,
    value: Option<Value>,
    error: Option<String>,
}

pub async fn worker_done(State(s): State<AppState>, h: HeaderMap, body: axum::body::Bytes) -> AppResult<Json<Value>> {
    is_worker(&s, &h).await?;
    let d: Done = serde_json::from_slice(&body).map_err(|_| AppError::bad("answer", "That answer couldn't be read."))?;
    let r = if d.ok { Ok(d.value.unwrap_or(Value::Null)) } else { Err(d.error.unwrap_or_else(|| "It didn't work.".into())) };
    if worker::finish(&d.id, r) { Ok(Json(json!({ "ok": true }))) } else { Err(AppError::NotFound) }
}

/// An app's code for the container. Family sites are never handed over.
pub async fn worker_source(State(s): State<AppState>, h: HeaderMap, Path(id): Path<String>) -> AppResult<Response> {
    is_worker(&s, &h).await?;
    let b = builds::any(&s.db, &id).await?;
    if !b.is_app() {
        return Err(AppError::NotFound);
    }
    let owner = store::user_by_id(&s.db, &b.user_id).await?;
    let bytes = github_app::bundle(&s, &owner.username, &b).await.map_err(|e| AppError::bad("source", e))?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response())
}

/// This Quill's own program, so the container always runs the same version.
pub async fn worker_binary(State(s): State<AppState>, h: HeaderMap) -> AppResult<Response> {
    is_worker(&s, &h).await?;
    // /proc keeps working when an update has replaced the file.
    let exe = std::path::Path::new("/proc/self/exe");
    let exe = if exe.exists() { exe.to_path_buf() } else { std::env::current_exe().map_err(anyhow::Error::from)? };
    let bytes = tokio::fs::read(exe).await.map_err(anyhow::Error::from)?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response())
}
