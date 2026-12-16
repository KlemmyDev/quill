//! Parents looking after the kids: a week at a glance, reading a chat (the
//! kid sees a "Mom read this" note), what Quill noticed, notes to a kid, and
//! how Quill looks after them. Kids get their notes and read receipts here.

use std::collections::HashMap;

use axum::{
    extract::{Path, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    auth::{AuthUser, ReadyUser},
    care::{self, Care},
    error::{AppError, AppResult},
    limits,
    state::AppState,
    store::{self, Chat, Message, Role, User},
    util::{new_id, now},
};

async fn kid_you_look_after(s: &AppState, who: &AuthUser, id: &str) -> AppResult<User> {
    let kid = store::user_by_id(&s.db, id).await.map_err(|_| AppError::NotFound)?;
    if kid.role != Role::Kid || !who.can_manage(&kid) {
        return Err(AppError::forbidden("Only a parent can see that."));
    }
    Ok(kid)
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Notice {
    id: String,
    chat_id: Option<String>,
    message_id: Option<String>,
    kind: String,
    summary: String,
    created_at: i64,
    resolved_at: Option<i64>,
}

#[derive(Serialize)]
pub struct KidWeek {
    user: User,
    chats: i64,
    used_seconds: i64,
    allowed_seconds: i64,
    made: i64,
    topics: Vec<String>,
    notices: Vec<Notice>,
}

/// GET /kids: each kid's last 7 days.
pub async fn overview(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    if who.user.role == Role::Kid {
        return Err(AppError::forbidden("Only a parent can see that."));
    }
    let since = now() - 7 * 86_400;
    let mut kids = vec![];
    for kid in store::list_users(&s.db).await?.into_iter().filter(|u| u.role == Role::Kid && who.can_manage(u)) {
        let chats: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM chats WHERE user_id = ? AND updated_at > ? AND title != 'New chat'")
            .bind(&kid.id)
            .bind(since)
            .fetch_one(&s.db)
            .await?;
        let made: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM artifacts WHERE user_id = ? AND created_at > ?").bind(&kid.id).bind(since).fetch_one(&s.db).await?;
        let topics: Vec<String> = sqlx::query_scalar("SELECT title FROM chats WHERE user_id = ? AND updated_at > ? AND title != 'New chat' ORDER BY updated_at DESC LIMIT 5")
            .bind(&kid.id)
            .bind(since)
            .fetch_all(&s.db)
            .await?;
        let notices: Vec<Notice> = sqlx::query_as("SELECT id, chat_id, message_id, kind, summary, created_at, resolved_at FROM kid_notices WHERE kid_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 5")
            .bind(&kid.id)
            .bind(since)
            .fetch_all(&s.db)
            .await?;
        let (used_seconds, allowed_seconds) = limits::week(&s.db, &kid.id).await;
        kids.push(KidWeek { user: kid, chats, used_seconds, allowed_seconds, made, topics, notices });
    }
    Ok(Json(json!({ "kids": kids })))
}

#[derive(Serialize, sqlx::FromRow)]
pub struct KidChat {
    id: String,
    title: String,
    updated_at: i64,
    noticed: bool,
    made: bool,
    via_mesh: bool,
}

/// GET /kids/{id}/chats
pub async fn chats(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let kid = kid_you_look_after(&s, &who, &id).await?;
    let rows: Vec<KidChat> = sqlx::query_as(
        "SELECT c.id, c.title, c.updated_at, c.via_mesh,
                EXISTS(SELECT 1 FROM kid_notices n WHERE n.chat_id = c.id AND n.resolved_at IS NULL) AS noticed,
                EXISTS(SELECT 1 FROM artifacts a WHERE a.chat_id = c.id) AS made
         FROM chats c WHERE c.user_id = ? AND c.title != 'New chat' ORDER BY c.updated_at DESC LIMIT 200",
    )
    .bind(&kid.id)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(json!({ "kid": kid, "chats": rows })))
}

#[derive(Serialize)]
pub struct ReadChat {
    chat: Chat,
    messages: Vec<Message>,
    notices: Vec<Notice>,
}

/// GET /kids/{id}/chats/{chat}: read only. The kid will see who read it.
pub async fn read_chat(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path((id, chat_id)): Path<(String, String)>) -> AppResult<Json<ReadChat>> {
    let kid = kid_you_look_after(&s, &who, &id).await?;
    let chat = store::own_chat(&s.db, &kid.id, &chat_id).await.map_err(|_| AppError::NotFound)?;
    let messages = store::messages(&s.db, &chat.id).await?.into_iter().filter(|m| m.role != "system").collect();
    let notices: Vec<Notice> = sqlx::query_as("SELECT id, chat_id, message_id, kind, summary, created_at, resolved_at FROM kid_notices WHERE chat_id = ? ORDER BY created_at")
        .bind(&chat.id)
        .fetch_all(&s.db)
        .await?;
    sqlx::query("INSERT INTO chat_reads (chat_id, reader_id, read_at) VALUES (?, ?, ?) ON CONFLICT(chat_id, reader_id) DO UPDATE SET read_at = excluded.read_at")
        .bind(&chat.id)
        .bind(&who.user.id)
        .bind(now())
        .execute(&s.db)
        .await?;
    store::audit(&s.db, Some(&who.user.id), "kids.read_chat", Some(&kid.username), Some(&chat.id)).await;
    Ok(Json(ReadChat { chat, messages, notices }))
}

/// POST /kids/notices/{id}/resolve: "That's fine".
pub async fn resolve(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let kid_id: Option<String> = sqlx::query_scalar("SELECT kid_id FROM kid_notices WHERE id = ?").bind(&id).fetch_optional(&s.db).await?;
    let kid_id = kid_id.ok_or(AppError::NotFound)?;
    kid_you_look_after(&s, &who, &kid_id).await?;
    sqlx::query("UPDATE kid_notices SET resolved_by = ?, resolved_at = ? WHERE id = ?").bind(&who.user.id).bind(now()).bind(&id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct NewNote {
    text: String,
    quill_hint: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Note {
    id: String,
    from_name: Option<String>,
    from_color: Option<String>,
    text: String,
    created_at: i64,
    seen_at: Option<i64>,
    hearted_at: Option<i64>,
}

const NOTE_COLS: &str = "n.id, u.display_name AS from_name, u.color AS from_color, n.text, n.created_at, n.seen_at, n.hearted_at FROM kid_notes n LEFT JOIN users u ON u.id = n.from_id";

/// POST /kids/{id}/notes
pub async fn add_note(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<NewNote>) -> AppResult<Json<Value>> {
    let kid = kid_you_look_after(&s, &who, &id).await?;
    let text = b.text.trim();
    if text.is_empty() {
        return Err(AppError::bad("empty", "Write a note first."));
    }
    if text.chars().count() > 500 {
        return Err(AppError::bad("too_long", "Keep the note short."));
    }
    let hint = b.quill_hint.as_deref().map(str::trim).filter(|h| !h.is_empty());
    if hint.is_some_and(|h| h.chars().count() > 300) {
        return Err(AppError::bad("too_long", "Keep the instruction for Quill short."));
    }
    sqlx::query("INSERT INTO kid_notes (id, kid_id, from_id, text, quill_hint, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(new_id())
        .bind(&kid.id)
        .bind(&who.user.id)
        .bind(text)
        .bind(hint)
        .bind(now())
        .execute(&s.db)
        .await?;
    store::audit(&s.db, Some(&who.user.id), "kids.note", Some(&kid.username), None).await;
    notes(State(s), ReadyUser(who), Path(id)).await
}

/// GET /kids/{id}/notes: what this kid has been sent lately.
pub async fn notes(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let kid = kid_you_look_after(&s, &who, &id).await?;
    let rows: Vec<Note> = sqlx::query_as(&format!("SELECT {NOTE_COLS} WHERE n.kid_id = ? ORDER BY n.created_at DESC LIMIT 20")).bind(&kid.id).fetch_all(&s.db).await?;
    Ok(Json(json!({ "notes": rows })))
}

#[derive(Serialize)]
pub struct CareOut {
    care: Care,
}

pub async fn get_care(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<CareOut>> {
    let kid = kid_you_look_after(&s, &who, &id).await?;
    Ok(Json(CareOut { care: care::get(&s.db, &kid.id).await }))
}

pub async fn put_care(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(mut c): Json<Care>) -> AppResult<Json<CareOut>> {
    let kid = kid_you_look_after(&s, &who, &id).await?;
    c.validate().map_err(|m| AppError::bad("bad_care", m))?;
    care::set(&s.db, &kid.id, &c).await?;
    store::audit(&s.db, Some(&who.user.id), "kids.care", Some(&kid.username), None).await;
    Ok(Json(CareOut { care: c }))
}

// ---------- the kid's side ----------

/// GET /notes/me: notes from the last week a kid hasn't hearted yet.
pub async fn my_notes(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    let rows: Vec<Note> = sqlx::query_as(&format!("SELECT {NOTE_COLS} WHERE n.kid_id = ? AND n.hearted_at IS NULL AND n.created_at > ? ORDER BY n.created_at DESC LIMIT 3"))
        .bind(&who.user.id)
        .bind(now() - 7 * 86_400)
        .fetch_all(&s.db)
        .await?;
    Ok(Json(json!({ "notes": rows })))
}

#[derive(Deserialize)]
pub struct NoteAction {
    action: String,
}

/// POST /notes/{id}: { action: "seen" | "heart" }
pub async fn note_action(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<NoteAction>) -> AppResult<Json<Value>> {
    let col = match b.action.as_str() {
        "seen" => "seen_at",
        "heart" => "hearted_at",
        _ => return Err(AppError::bad("bad_action", "Unknown action.")),
    };
    let done = sqlx::query(&format!("UPDATE kid_notes SET {col} = COALESCE({col}, ?) WHERE id = ? AND kid_id = ?"))
        .bind(now())
        .bind(&id)
        .bind(&who.user.id)
        .execute(&s.db)
        .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}

/// GET /chats/reads: for each of my chats, who has read it (kids only).
pub async fn my_reads(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT r.chat_id, u.display_name, r.read_at FROM chat_reads r JOIN chats c ON c.id = r.chat_id JOIN users u ON u.id = r.reader_id
         WHERE c.user_id = ? ORDER BY r.read_at",
    )
    .bind(&who.user.id)
    .fetch_all(&s.db)
    .await?;
    let mut by_chat: HashMap<String, Vec<Value>> = HashMap::new();
    for (chat, name, at) in rows {
        by_chat.entry(chat).or_default().push(json!({ "name": name, "at": at }));
    }
    Ok(Json(json!({ "reads": by_chat })))
}
