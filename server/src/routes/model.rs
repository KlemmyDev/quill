use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

use crate::{
    auth::{AuthUser, ReadyUser},
    error::{AppError, AppResult},
    llm::{self, ServerInfo},
    state::AppState,
    store::{self, ModelSettings, Role},
};

#[derive(Serialize)]
pub struct Status {
    model_ok: bool,
    slots_total: usize,
    slots_busy: usize,
    waiting: usize,
    /// Only admins get the model name and address; others just see "working".
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<StatusDetail>,
}

#[derive(Serialize)]
pub struct StatusDetail {
    base_url: String,
    model: String,
    server: ServerInfo,
    /// How the model handled tools on the last code task: native | text | unsupported.
    tools_seen: Option<serde_json::Value>,
}

/// "Is Quill working?" Everyone signed in can ask.
pub async fn status(State(s): State<AppState>, who: AuthUser) -> AppResult<Json<Status>> {
    let m = store::model_settings(&s.db, &s.cfg).await?;
    let info = llm::probe(&s.http, &m.base_url, &m.api_key).await;
    let tools_seen = store::get_setting(&s.db, "tools_seen")
        .await?
        .and_then(|j| serde_json::from_str::<serde_json::Value>(&j).ok())
        // Only what was seen with the model server in use now.
        .filter(|v| v["base_url"].as_str() == Some(m.base_url.as_str()));
    Ok(Json(Status {
        model_ok: info.reachable,
        slots_total: s.slots.total(),
        slots_busy: s.slots.busy(),
        waiting: s.slots.waiting(),
        detail: (who.user.role == Role::Admin).then(|| StatusDetail {
            base_url: m.base_url,
            model: m.model,
            server: info,
            tools_seen,
        }),
    }))
}

/// Model settings as the app sees them: everything except the key itself.
#[derive(Serialize)]
pub struct SettingsView {
    base_url: String,
    model: String,
    parallel: i64,
    ctx_size: Option<i64>,
    has_api_key: bool,
    helper_model: String,
    reply_style: String,
    thinking: String,
    gpu_gb: Option<f64>,
    flags: store::ServerFlags,
}

impl From<ModelSettings> for SettingsView {
    fn from(m: ModelSettings) -> Self {
        Self {
            has_api_key: !m.api_key.is_empty(),
            base_url: m.base_url,
            model: m.model,
            parallel: m.parallel,
            ctx_size: m.ctx_size,
            helper_model: m.helper_model,
            reply_style: m.reply_style,
            thinking: m.thinking,
            gpu_gb: m.gpu_gb,
            flags: m.flags,
        }
    }
}

/// Every field optional: a page sends only what it shows.
#[derive(Deserialize)]
pub struct SaveSettings {
    base_url: Option<String>,
    model: Option<String>,
    parallel: Option<i64>,
    /// `null` clears it; left out keeps it.
    #[serde(default, deserialize_with = "maybe")]
    ctx_size: Option<Option<i64>>,
    /// Left out: keep the saved key. "": remove it. Anything else: the new key.
    api_key: Option<String>,
    helper_model: Option<String>,
    reply_style: Option<String>,
    thinking: Option<String>,
    #[serde(default, deserialize_with = "maybe")]
    gpu_gb: Option<Option<f64>>,
    flags: Option<store::ServerFlags>,
}

/// Tells "left out" (None) from "null" (Some(None)).
fn maybe<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

pub async fn get_settings(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<SettingsView>> {
    who.require_admin()?;
    Ok(Json(store::model_settings(&s.db, &s.cfg).await?.into()))
}

/// A key from the form, or the saved one when the form left it out.
fn key_or_saved(given: Option<String>, saved: &str) -> AppResult<String> {
    let key = match given {
        Some(k) => k.trim().to_string(),
        None => return Ok(saved.to_string()),
    };
    if key.len() > 512 || key.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::bad("bad_api_key", "That API key has spaces or odd characters in it. Paste it again."));
    }
    Ok(key)
}

pub async fn save_settings(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<SaveSettings>) -> AppResult<Json<SettingsView>> {
    who.require_admin()?;
    let saved = store::model_settings(&s.db, &s.cfg).await?;
    let mut m = saved.clone();
    if let Some(url) = b.base_url {
        let url = url.trim();
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            return Err(AppError::bad("bad_url", "The address should start with http:// or https://"));
        }
        m.base_url = url.trim_end_matches('/').to_string();
    }
    if let Some(p) = b.parallel {
        if !(1..=16).contains(&p) {
            return Err(AppError::bad("bad_parallel", "Chats at once should be between 1 and 16."));
        }
        m.parallel = p;
    }
    if let Some(c) = b.ctx_size {
        if c.is_some_and(|c| !(1024..=4_194_304).contains(&c)) {
            return Err(AppError::bad("bad_ctx", "That memory size doesn't look right."));
        }
        m.ctx_size = c;
    }
    if let Some(x) = b.model {
        m.model = x.trim().chars().take(200).collect();
    }
    if let Some(x) = b.helper_model {
        m.helper_model = x.trim().chars().take(200).collect();
    }
    if let Some(x) = b.reply_style {
        if !["precise", "balanced", "creative"].contains(&x.as_str()) {
            return Err(AppError::bad("bad_style", "Pick precise, balanced or creative."));
        }
        m.reply_style = x;
    }
    if let Some(x) = b.thinking {
        if !["off", "auto", "on"].contains(&x.as_str()) {
            return Err(AppError::bad("bad_thinking", "Pick off, auto or on."));
        }
        m.thinking = x;
    }
    if let Some(g) = b.gpu_gb {
        if g.is_some_and(|g| !(1.0..=2048.0).contains(&g)) {
            return Err(AppError::bad("bad_gpu", "Graphics memory should be between 1 and 2048 GB."));
        }
        m.gpu_gb = g;
    }
    if let Some(f) = b.flags {
        m.flags = f;
    }
    m.api_key = key_or_saved(b.api_key, &saved.api_key)?;
    let key_changed = m.api_key != saved.api_key;
    store::save_model_settings_by(&s.db, &saved, &m, &who.user.display_name).await?;
    s.slots.resize(m.parallel as usize);
    store::audit(&s.db, Some(&who.user.id), "model.settings", None, Some(&m.base_url)).await;
    if key_changed {
        // Record that it changed, never the key.
        let what = if m.api_key.is_empty() { "removed" } else { "set" };
        store::audit(&s.db, Some(&who.user.id), "model.api_key", None, Some(what)).await;
    }
    Ok(Json(m.into()))
}

#[derive(Deserialize)]
pub struct TestBody {
    base_url: String,
    /// Left out: test with the saved key.
    api_key: Option<String>,
}

pub async fn test(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<TestBody>) -> AppResult<Json<ServerInfo>> {
    who.require_admin()?;
    let saved = store::model_settings(&s.db, &s.cfg).await?;
    let key = key_or_saved(b.api_key, &saved.api_key)?;
    Ok(Json(llm::probe(&s.http, b.base_url.trim(), &key).await))
}

/// Public and cheap: lets the sign-in screen show "Model ready" without an
/// account. Says only whether the model answers, nothing about it.
///
/// Asks `/v1/models` rather than `/health`: llama-server answers `/health`
/// without the API key, so a wrong key would still look ready. `/v1/models`
/// needs the key, and returns 503 while the model is still loading.
pub async fn health(State(s): State<AppState>) -> AppResult<Json<serde_json::Value>> {
    let m = store::model_settings(&s.db, &s.cfg).await?;
    let url = format!("{}/v1/models", m.base_url.trim_end_matches('/').trim_end_matches("/v1"));
    let ok = matches!(
        llm::with_key(s.http.get(url), &m.api_key).timeout(std::time::Duration::from_millis(1500)).send().await,
        Ok(r) if r.status().is_success()
    );
    Ok(Json(serde_json::json!({ "ok": true, "model_ok": ok })))
}

/// The model server's own numbers for the admin's model page: model size,
/// slots, speeds. Read from llama-server's API, so it works on any OS.
pub async fn stats(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<llm::ServerStats>> {
    who.require_admin()?;
    let m = store::model_settings(&s.db, &s.cfg).await?;
    Ok(Json(llm::server_stats(&s.http, &m.base_url, &m.api_key).await))
}


/// The models llama.cpp (or a router in front of it) offers, with sizes.
pub async fn models(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Vec<llm::ModelMeta>>> {
    who.require_admin()?;
    let m = store::model_settings(&s.db, &s.cfg).await?;
    Ok(Json(llm::list_models(&s.http, &m.base_url, &m.api_key).await))
}

#[derive(Serialize)]
pub struct Now {
    holders: Vec<crate::slots::Holder>,
    waiting: usize,
    total: usize,
    /// Messages per hour today, midnight first (local server time).
    today: Vec<i64>,
}

/// Who's using the model right now, and how busy today has been.
pub async fn now(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Now>> {
    who.require_admin()?;
    let rows: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT CAST(strftime('%H', created_at, 'unixepoch', 'localtime') AS INTEGER) AS h, COUNT(*) \
         FROM messages WHERE role = 'assistant' \
         AND date(created_at, 'unixepoch', 'localtime') = date('now', 'localtime') GROUP BY h",
    )
    .fetch_all(&s.db)
    .await?;
    let mut today = vec![0; 24];
    for (h, n) in rows {
        if (0..24).contains(&h) {
            today[h as usize] = n;
        }
    }
    Ok(Json(Now { holders: s.slots.holders(), waiting: s.slots.waiting(), total: s.slots.total(), today }))
}

#[derive(Serialize)]
pub struct HistoryItem {
    at: i64,
    by: String,
    settings: SettingsView,
}

#[derive(Serialize)]
pub struct History {
    changes: Vec<HistoryItem>,
    /// The settings the model last answered with, when they differ from now.
    good: Option<HistoryItem>,
}

pub async fn history(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<History>> {
    who.require_admin()?;
    let now = store::model_settings(&s.db, &s.cfg).await?;
    let good = store::model_good(&s.db)
        .await?
        .filter(|g| store::differs_from_good(&now, &g.settings))
        .map(|g| HistoryItem { at: g.at, by: g.by, settings: g.settings.into() });
    let changes = store::model_history(&s.db)
        .await?
        .into_iter()
        .map(|c| HistoryItem { at: c.at, by: c.by, settings: c.settings.into() })
        .collect();
    Ok(Json(History { changes, good }))
}

/// Go back to the connection settings that last worked. Keeps the newer
/// performance and style choices; only how Quill reaches the model changes.
pub async fn rollback(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<SettingsView>> {
    who.require_admin()?;
    let now = store::model_settings(&s.db, &s.cfg).await?;
    let Some(good) = store::model_good(&s.db).await? else {
        return Err(AppError::bad("no_good", "Quill hasn't had a working reply yet, so there's nothing to go back to."));
    };
    let g = good.settings;
    let m = ModelSettings { base_url: g.base_url, model: g.model, api_key: g.api_key, parallel: g.parallel, ctx_size: g.ctx_size, ..now.clone() };
    store::save_model_settings_by(&s.db, &now, &m, &who.user.display_name).await?;
    s.slots.resize(m.parallel as usize);
    store::audit(&s.db, Some(&who.user.id), "model.rollback", None, Some(&m.base_url)).await;
    Ok(Json(m.into()))
}
