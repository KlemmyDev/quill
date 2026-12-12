//! "What Quill remembers": each person sees and edits only their own notes.

use axum::{
    extract::{Path, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    auth::ReadyUser,
    error::{AppError, AppResult},
    memory::{self, Note},
    state::AppState,
    store,
};

#[derive(Serialize)]
pub struct MemoryList {
    notes: Vec<Note>,
    auto: bool,
    topics: &'static [&'static str],
}

pub async fn list(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<MemoryList>> {
    let notes = memory::list(&memory::dir(&s.cfg.data_dir, &who.user.username)).await;
    Ok(Json(MemoryList { notes, auto: memory::auto_learn(&s, &who.user.id).await, topics: memory::TOPICS }))
}

#[derive(Deserialize)]
pub struct NoteBody {
    title: String,
    #[serde(default)]
    topic: String,
    #[serde(default)]
    keywords: Vec<String>,
    #[serde(default)]
    always: bool,
    text: String,
}

fn check(b: &NoteBody) -> AppResult<()> {
    if b.title.trim().is_empty() || b.text.trim().is_empty() {
        return Err(AppError::bad("empty", "Give the note a title and some text."));
    }
    if b.text.chars().count() > 400 {
        return Err(AppError::bad("too_long", "Keep a note under 400 characters. Split it into two if you need to."));
    }
    Ok(())
}

/// Fill in what the person left out: a topic and matching words, worked out
/// from the note itself, so a quick "add" still gets picked at the right time.
fn to_note(id: String, b: NoteBody) -> Note {
    let ws = memory::words(&format!("{} {}", b.title, b.text));
    let topic = if b.topic.trim().is_empty() || b.topic == "other" {
        let found = memory::topics_of(&ws);
        memory::TOPICS.iter().find(|t| found.contains(*t)).map(|t| t.to_string()).unwrap_or_else(|| "other".into())
    } else {
        b.topic
    };
    let keywords = if b.keywords.is_empty() {
        let mut seen = std::collections::HashSet::new();
        ws.into_iter().filter(|w| w.len() > 2 && seen.insert(w.clone())).take(8).collect()
    } else {
        b.keywords
    };
    Note { id, title: b.title, topic, keywords, always: b.always, source: "manual".into(), updated: 0, text: b.text }
}

pub async fn create(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<NoteBody>) -> AppResult<Json<Note>> {
    check(&b)?;
    let dir = memory::dir(&s.cfg.data_dir, &who.user.username);
    let n = memory::save(&dir, to_note(String::new(), b)).await.map_err(anyhow::Error::from)?;
    store::audit(&s.db, Some(&who.user.id), "memory.create", Some(&n.id), None).await;
    Ok(Json(n))
}

pub async fn update(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<NoteBody>) -> AppResult<Json<Note>> {
    check(&b)?;
    if !memory::valid_id(&id) {
        return Err(AppError::NotFound);
    }
    let dir = memory::dir(&s.cfg.data_dir, &who.user.username);
    if !tokio::fs::try_exists(dir.join(format!("{id}.md"))).await.unwrap_or(false) {
        return Err(AppError::NotFound);
    }
    // Once someone edits a note it's theirs, and Quill won't rewrite it.
    let n = memory::save(&dir, to_note(id, b)).await.map_err(anyhow::Error::from)?;
    Ok(Json(n))
}

pub async fn remove(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let dir = memory::dir(&s.cfg.data_dir, &who.user.username);
    memory::delete(&dir, &id).await.map_err(|_| AppError::NotFound)?;
    store::audit(&s.db, Some(&who.user.id), "memory.delete", Some(&id), None).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct AutoBody {
    auto: bool,
}

pub async fn set_auto(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<AutoBody>) -> AppResult<Json<Value>> {
    store::set_setting(&s.db, &format!("memory_auto:{}", who.user.id), if b.auto { "on" } else { "off" }).await?;
    Ok(Json(json!({ "auto": b.auto })))
}

#[derive(Deserialize)]
pub struct PreviewBody {
    text: String,
}

/// "Which notes would Quill use for this?" Lets people check the matching.
pub async fn preview(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<PreviewBody>) -> AppResult<Json<Value>> {
    let notes = memory::list(&memory::dir(&s.cfg.data_dir, &who.user.username)).await;
    let picked: Vec<&str> = memory::select(&notes, &b.text, "").iter().map(|n| n.id.as_str()).collect();
    Ok(Json(json!({ "ids": picked })))
}
