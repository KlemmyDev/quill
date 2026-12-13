use axum::{
    extract::{Path, State},
    http::header,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    artifacts::{self, Artifact, Version},
    auth::ReadyUser,
    error::{AppError, AppResult},
    state::AppState,
    util::now,
};

pub async fn list(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    let items = artifacts::list(&s.db, &who.user.id).await?;
    Ok(Json(json!({ "artifacts": items })))
}

#[derive(serde::Serialize)]
pub struct Detail {
    #[serde(flatten)]
    artifact: Artifact,
    chat_title: Option<String>,
    history: Vec<Version>,
}

pub async fn get(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Detail>> {
    let mut a = artifacts::own(&s.db, &who.user.id, &id).await?.ok_or(AppError::NotFound)?;
    a.shared_with = artifacts::shared_with(&s.db, &a.id).await?;
    let history = artifacts::versions(&s.db, &a.id).await?;
    let chat_title: Option<String> = match &a.chat_id {
        Some(c) => sqlx::query_scalar("SELECT title FROM chats WHERE id = ?").bind(c).fetch_optional(&s.db).await?,
        None => None,
    };
    Ok(Json(Detail { artifact: a, chat_title, history }))
}

#[derive(Deserialize)]
pub struct Rename {
    title: String,
}

pub async fn update(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<Rename>) -> AppResult<Json<Value>> {
    let a = artifacts::own(&s.db, &who.user.id, &id).await?.ok_or(AppError::NotFound)?;
    let title: String = b.title.trim().chars().take(120).collect();
    if title.is_empty() {
        return Err(AppError::bad("empty", "Give it a name."));
    }
    sqlx::query("UPDATE artifacts SET title = ?, updated_at = ? WHERE id = ?").bind(&title).bind(now()).bind(&a.id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn delete(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let a = artifacts::own(&s.db, &who.user.id, &id).await?.ok_or(AppError::NotFound)?;
    sqlx::query("DELETE FROM artifacts WHERE id = ?").bind(&a.id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

/// The page itself, for the locked-down frame. Its headers sandbox it: no
/// network, an opaque origin, nothing but its own script and styles.
pub async fn frame(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path((id, v)): Path<(String, i64)>) -> AppResult<Response> {
    let a = artifacts::own(&s.db, &who.user.id, &id).await?.ok_or(AppError::NotFound)?;
    let ver = artifacts::version(&s.db, &a.id, v).await?.ok_or(AppError::NotFound)?;
    let body = artifacts::frame_html(&a.kind, &ver.content);
    Ok((
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CONTENT_SECURITY_POLICY, artifacts::FRAME_CSP),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            // Not CSP frame-ancestors: the sandbox makes this page's origin
            // opaque, so 'self' would never match and the frame stays blank.
            (header::X_FRAME_OPTIONS, "SAMEORIGIN"),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CACHE_CONTROL, "private, no-cache"),
        ],
        body,
    )
        .into_response())
}
