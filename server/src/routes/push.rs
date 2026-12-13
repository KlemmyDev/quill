//! Turning "tell me when a reply is ready" on and off, per device.

use axum::{extract::State, Json};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::AppResult,
    push::{self, Note, Subscription},
    state::AppState,
};

/// The key browsers need to subscribe to this server.
pub async fn key(State(s): State<AppState>, _who: AuthUser) -> Json<Value> {
    Json(json!({ "key": push::public_key(&s.cfg.data_dir) }))
}

pub async fn subscribe(State(s): State<AppState>, who: AuthUser, Json(sub): Json<Subscription>) -> AppResult<Json<Value>> {
    push::save(&s.db, &who.user.id, &sub).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct Unsubscribe {
    endpoint: String,
}

pub async fn unsubscribe(State(s): State<AppState>, who: AuthUser, Json(b): Json<Unsubscribe>) -> AppResult<Json<Value>> {
    push::remove(&s.db, &who.user.id, &b.endpoint).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct Presence {
    visible: bool,
}

/// Open pages say whether Quill is on screen, so a finished reply only
/// notifies when it isn't.
pub async fn presence(who: AuthUser, Json(b): Json<Presence>) -> Json<Value> {
    push::set_presence(&who.user.id, b.visible);
    Json(json!({ "ok": true }))
}

/// "Send a test": to every device this person turned it on for.
pub async fn test(State(s): State<AppState>, who: AuthUser) -> Json<Value> {
    let note = Note {
        title: "Quill".into(),
        body: "Notifications are on. You'll hear from Quill when a reply is ready.".into(),
        url: "/".into(),
        tag: "test".into(),
    };
    let sent = push::send_to_user(&s, &who.user.id, &note).await;
    Json(json!({ "sent": sent }))
}
