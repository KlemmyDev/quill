//! Settings for MeshChats: link codes and the radios linked to your account.

use axum::{
    extract::{Path, State},
    Json,
};
use serde::Serialize;
use serde_json::{json, Value};

use crate::{
    auth::ReadyUser,
    error::{AppError, AppResult},
    mesh::service::CODE_LIFETIME,
    state::AppState,
};

#[derive(Serialize, sqlx::FromRow)]
struct LinkRow {
    /// First 12 hex characters of the radio's public key.
    key: String,
    linked_at: i64,
    last_heard: Option<i64>,
}

/// Whether this server has a radio, and your linked radios.
pub async fn get(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_grown_up()?;
    let links: Vec<LinkRow> = sqlx::query_as(
        "SELECT key_prefix AS key, linked_at, last_heard FROM mesh_links WHERE user_id = ? ORDER BY linked_at",
    )
    .bind(&who.user.id)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(json!({ "enabled": s.mesh_on, "links": links })))
}

/// A code to DM to the Quill node, which links the sending radio to you.
pub async fn code(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_grown_up()?;
    if !s.mesh_on {
        return Err(AppError::bad("mesh_off", "This server has no mesh radio set up."));
    }
    let code = s.mesh_codes.issue(&who.user.id);
    Ok(Json(json!({ "code": code, "expires_in": CODE_LIFETIME.as_secs() })))
}

pub async fn unlink(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(key): Path<String>) -> AppResult<Json<Value>> {
    who.require_grown_up()?;
    let done = sqlx::query("DELETE FROM mesh_links WHERE key_prefix = ? AND user_id = ?")
        .bind(key.to_ascii_lowercase())
        .bind(&who.user.id)
        .execute(&s.db)
        .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}
