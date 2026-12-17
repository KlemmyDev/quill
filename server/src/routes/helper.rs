//! The Mac helper's side of a home Quill: is it there, give it work, take
//! its answers. See `crate::helper`.

use axum::{extract::State, Json};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::ReadyUser,
    error::{AppError, AppResult},
    state::AppState,
    store::Role,
};

/// Whether folders on the person's computer work here right now.
pub async fn status(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    let kid = who.user.role == Role::Kid;
    Ok(Json(json!({
        "ready": !kid && crate::folders::ready(s.cfg.desktop, &who.user.id),
        "local": s.cfg.desktop,
    })))
}

/// The helper asks for work (a long poll).
pub async fn next(ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    if who.user.role == Role::Kid {
        return Err(AppError::forbidden("Folders aren't for kids' accounts."));
    }
    Ok(Json(match crate::helper::next(&who.user.id).await {
        Some(job) => serde_json::to_value(job).unwrap_or_default(),
        None => json!({}),
    }))
}

#[derive(Deserialize)]
pub struct Done {
    id: String,
    ok: bool,
    value: Option<Value>,
    error: Option<String>,
}

pub async fn done(ReadyUser(who): ReadyUser, Json(b): Json<Done>) -> AppResult<Json<Value>> {
    let result = if b.ok { Ok(b.value.unwrap_or(Value::Null)) } else { Err(b.error.unwrap_or_else(|| "It didn't work.".into())) };
    if !crate::helper::finish(&who.user.id, &b.id, result) {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}
