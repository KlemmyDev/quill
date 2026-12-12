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
}

/// "Is Quill working?" Everyone signed in can ask.
pub async fn status(State(s): State<AppState>, who: AuthUser) -> AppResult<Json<Status>> {
    let m = store::model_settings(&s.db, &s.cfg).await?;
    let info = llm::probe(&s.http, &m.base_url).await;
    Ok(Json(Status {
        model_ok: info.reachable,
        slots_total: s.slots.total(),
        slots_busy: s.slots.busy(),
        waiting: s.slots.waiting(),
        detail: (who.user.role == Role::Admin).then(|| StatusDetail {
            base_url: m.base_url,
            model: m.model,
            server: info,
        }),
    }))
}

pub async fn get_settings(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<ModelSettings>> {
    who.require_admin()?;
    Ok(Json(store::model_settings(&s.db, &s.cfg).await?))
}

pub async fn save_settings(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<ModelSettings>) -> AppResult<Json<ModelSettings>> {
    who.require_admin()?;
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
    };
    store::save_model_settings(&s.db, &m).await?;
    s.slots.resize(m.parallel as usize);
    store::audit(&s.db, Some(&who.user.id), "model.settings", None, Some(&m.base_url)).await;
    Ok(Json(m))
}

#[derive(Deserialize)]
pub struct TestBody {
    base_url: String,
}

pub async fn test(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<TestBody>) -> AppResult<Json<ServerInfo>> {
    who.require_admin()?;
    Ok(Json(llm::probe(&s.http, b.base_url.trim()).await))
}

/// Public and cheap: lets the sign-in screen show "Model ready" without an
/// account. Says only whether the model answers, nothing about it.
pub async fn health(State(s): State<AppState>) -> AppResult<Json<serde_json::Value>> {
    let m = store::model_settings(&s.db, &s.cfg).await?;
    let url = format!("{}/health", m.base_url.trim_end_matches('/'));
    let ok = matches!(
        s.http.get(url).timeout(std::time::Duration::from_millis(1500)).send().await,
        Ok(r) if r.status().is_success()
    );
    Ok(Json(serde_json::json!({ "ok": true, "model_ok": ok })))
}
