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
}

impl From<ModelSettings> for SettingsView {
    fn from(m: ModelSettings) -> Self {
        Self { has_api_key: !m.api_key.is_empty(), base_url: m.base_url, model: m.model, parallel: m.parallel, ctx_size: m.ctx_size }
    }
}

#[derive(Deserialize)]
pub struct SaveSettings {
    base_url: String,
    #[serde(default)]
    model: String,
    parallel: i64,
    ctx_size: Option<i64>,
    /// Left out: keep the saved key. "": remove it. Anything else: the new key.
    api_key: Option<String>,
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
    let url = b.base_url.trim();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(AppError::bad("bad_url", "The address should start with http:// or https://"));
    }
    if !(1..=16).contains(&b.parallel) {
        return Err(AppError::bad("bad_parallel", "Chats at once should be between 1 and 16."));
    }
    let m = ModelSettings {
        base_url: url.trim_end_matches('/').to_string(),
        model: b.model.trim().to_string(),
        parallel: b.parallel,
        ctx_size: b.ctx_size,
        api_key: key_or_saved(b.api_key, &saved.api_key)?,
    };
    let key_changed = m.api_key != saved.api_key;
    store::save_model_settings(&s.db, &m).await?;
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
