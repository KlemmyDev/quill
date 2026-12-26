//! Database access. Handlers call these instead of writing SQL inline.

use std::path::Path;

use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    config::Config,
    util::{new_id, now},
};

// ---------- roles and users ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(rename_all = "lowercase", type_name = "TEXT")]
pub enum Role {
    Admin,
    Parent,
    Kid,
}

impl Role {
    pub fn is_grown_up(self) -> bool {
        matches!(self, Role::Admin | Role::Parent)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(rename_all = "lowercase", type_name = "TEXT")]
pub enum HomeworkStyle {
    /// Hints first, then more help if asked (default for older kids).
    Hints,
    /// Small guided steps with checks along the way (younger kids).
    Guided,
    /// Explain fully.
    Explain,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct User {
    pub id: String,
    pub username: String,
    pub display_name: String,
    pub role: Role,
    #[serde(skip)]
    pub password_hash: String,
    pub must_change_password: bool,
    pub age: Option<i64>,
    pub homework_style: Option<HomeworkStyle>,
    pub color: String,
    pub created_at: i64,
    pub last_seen_at: Option<i64>,
    /// Kids only: "reads" or "early". None means decide from age.
    #[sqlx(default)]
    pub reading: Option<String>,
}

impl User {
    /// A kid who is just starting to read: voice first, replies read aloud.
    pub fn early_reader(&self) -> bool {
        self.role == Role::Kid
            && match self.reading.as_deref() {
                Some("early") => true,
                Some(_) => false,
                None => self.age.is_some_and(|a| a < 8),
            }
    }
}

pub struct NewUser<'a> {
    pub username: &'a str,
    pub display_name: &'a str,
    pub role: Role,
    pub password_hash: &'a str,
    pub must_change_password: bool,
    pub age: Option<i64>,
    pub homework_style: Option<HomeworkStyle>,
    pub color: &'a str,
}

pub async fn count_users(db: &SqlitePool) -> sqlx::Result<i64> {
    sqlx::query_scalar("SELECT COUNT(*) FROM users").fetch_one(db).await
}

pub async fn count_admins(db: &SqlitePool) -> sqlx::Result<i64> {
    sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE role = 'admin'")
        .fetch_one(db)
        .await
}

pub async fn create_user(db: &SqlitePool, data_dir: &Path, u: NewUser<'_>) -> anyhow::Result<User> {
    let id = new_id();
    sqlx::query(
        "INSERT INTO users (id, username, display_name, role, password_hash, must_change_password,
                            age, homework_style, color, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(u.username)
    .bind(u.display_name)
    .bind(u.role)
    .bind(u.password_hash)
    .bind(u.must_change_password)
    .bind(u.age)
    .bind(u.homework_style)
    .bind(u.color)
    .bind(now())
    .execute(db)
    .await?;
    provision_user_dirs(data_dir, u.username)?;
    Ok(user_by_id(db, &id).await?)
}

/// Each person's private folder on the home server.
pub fn provision_user_dirs(data_dir: &Path, username: &str) -> std::io::Result<()> {
    let base = data_dir.join("users").join(username.to_lowercase());
    for sub in ["uploads", "artifacts", "projects", "code", "memory"] {
        std::fs::create_dir_all(base.join(sub))?;
    }
    Ok(())
}

pub async fn user_by_id(db: &SqlitePool, id: &str) -> sqlx::Result<User> {
    sqlx::query_as("SELECT * FROM users WHERE id = ?").bind(id).fetch_one(db).await
}

pub async fn user_by_username(db: &SqlitePool, username: &str) -> sqlx::Result<Option<User>> {
    sqlx::query_as("SELECT * FROM users WHERE username = ?")
        .bind(username)
        .fetch_optional(db)
        .await
}

pub async fn list_users(db: &SqlitePool) -> sqlx::Result<Vec<User>> {
    sqlx::query_as(
        "SELECT * FROM users
         ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'parent' THEN 1 ELSE 2 END, created_at",
    )
    .fetch_all(db)
    .await
}

pub async fn set_password(db: &SqlitePool, user_id: &str, hash: &str, must_change: bool) -> sqlx::Result<()> {
    sqlx::query("UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?")
        .bind(hash)
        .bind(must_change)
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn touch_user(db: &SqlitePool, user_id: &str) -> sqlx::Result<()> {
    sqlx::query("UPDATE users SET last_seen_at = ? WHERE id = ?")
        .bind(now())
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}

// ---------- sessions ----------

pub async fn create_session(db: &SqlitePool, token_hash: &str, user_id: &str, ttl_secs: i64) -> sqlx::Result<()> {
    let t = now();
    sqlx::query("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
        .bind(token_hash)
        .bind(user_id)
        .bind(t)
        .bind(t + ttl_secs)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn session_user(db: &SqlitePool, token_hash: &str) -> sqlx::Result<Option<User>> {
    sqlx::query_as(
        "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?",
    )
    .bind(token_hash)
    .bind(now())
    .fetch_optional(db)
    .await
}

pub async fn delete_session(db: &SqlitePool, token_hash: &str) -> sqlx::Result<()> {
    sqlx::query("DELETE FROM sessions WHERE token_hash = ?")
        .bind(token_hash)
        .execute(db)
        .await?;
    Ok(())
}

/// Sign someone out everywhere except the given session (after a password change).
pub async fn delete_other_sessions(db: &SqlitePool, user_id: &str, keep: Option<&str>) -> sqlx::Result<()> {
    sqlx::query("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?")
        .bind(user_id)
        .bind(keep.unwrap_or(""))
        .execute(db)
        .await?;
    Ok(())
}

// ---------- settings ----------

pub async fn get_setting(db: &SqlitePool, key: &str) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar("SELECT value FROM settings WHERE key = ?")
        .bind(key)
        .fetch_optional(db)
        .await
}

pub async fn set_setting(db: &SqlitePool, key: &str, value: &str) -> sqlx::Result<()> {
    sqlx::query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(key)
        .bind(value)
        .execute(db)
        .await?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelSettings {
    /// llama.cpp (or llama-swap) address, without `/v1`.
    pub base_url: String,
    /// Model id to request. Empty = whatever the server has loaded.
    pub model: String,
    /// Chats at once. Should match llama-server's `-np`.
    pub parallel: i64,
    /// Total context from llama-server's `-c`, if known.
    pub ctx_size: Option<i64>,
    /// llama-server's `--api-key`, if it was started with one. Kept on the
    /// server only: the API never sends it back (see `routes::model`).
    #[serde(default)]
    pub api_key: String,
    /// A smaller model for background jobs (summaries, memory, the kids'
    /// safety check). Empty = use the main model.
    #[serde(default)]
    pub helper_model: String,
    /// precise | balanced | creative. Sets the temperature for chats.
    #[serde(default = "balanced")]
    pub reply_style: String,
    /// off | auto | on: what "Auto" thinking means for chats.
    #[serde(default = "auto")]
    pub thinking: String,
    /// The model computer's graphics memory, for the "will it fit" estimates.
    #[serde(default)]
    pub gpu_gb: Option<f64>,
    /// llama-server options that only change the suggested command and the
    /// estimate. Quill can't restart llama-server itself.
    #[serde(default)]
    pub flags: ServerFlags,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ServerFlags {
    #[serde(default = "yes")]
    pub flash_attn: bool,
    #[serde(default = "yes")]
    pub kv_q8: bool,
    #[serde(default = "yes")]
    pub all_gpu: bool,
}

impl Default for ServerFlags {
    fn default() -> Self {
        Self { flash_attn: true, kv_q8: true, all_gpu: true }
    }
}

fn yes() -> bool {
    true
}
fn balanced() -> String {
    "balanced".into()
}
fn auto() -> String {
    "auto".into()
}

impl ModelSettings {
    /// The model background jobs should ask for.
    pub fn helper(&self) -> &str {
        if self.helper_model.is_empty() { &self.model } else { &self.helper_model }
    }
    /// Temperature for chats, from the reply style.
    pub fn temperature(&self) -> Option<f32> {
        match self.reply_style.as_str() {
            "precise" => Some(0.3),
            "creative" => Some(1.0),
            _ => None,
        }
    }
    /// Everything that decides whether the model answers. The key counts too,
    /// but only by whether it matches, so history never needs to show it.
    fn connection(&self) -> (&str, &str, &str, i64, Option<i64>) {
        (&self.base_url, &self.model, &self.api_key, self.parallel, self.ctx_size)
    }
}

pub async fn model_settings(db: &SqlitePool, cfg: &Config) -> sqlx::Result<ModelSettings> {
    match get_setting(db, "model").await? {
        Some(json) => Ok(serde_json::from_str(&json).unwrap_or_else(|_| default_model(cfg))),
        None => Ok(default_model(cfg)),
    }
}

fn default_model(cfg: &Config) -> ModelSettings {
    ModelSettings {
        base_url: cfg.default_model_url.clone(),
        model: String::new(),
        parallel: 3,
        ctx_size: None,
        api_key: cfg.default_model_api_key.clone(),
        helper_model: String::new(),
        reply_style: balanced(),
        thinking: auto(),
        gpu_gb: None,
        flags: ServerFlags::default(),
    }
}

/// One saved change to the model settings, newest first in `model_history`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelChange {
    pub at: i64,
    pub by: String,
    pub settings: ModelSettings,
}

/// Save new settings and remember the old ones (the last 10), so a bad
/// change can be undone.
pub async fn save_model_settings_by(db: &SqlitePool, old: &ModelSettings, new: &ModelSettings, by: &str) -> sqlx::Result<()> {
    if old.connection() != new.connection() {
        let mut hist = model_history(db).await?;
        hist.insert(0, ModelChange { at: crate::util::now(), by: by.to_string(), settings: old.clone() });
        hist.truncate(10);
        set_setting(db, "model_history", &serde_json::to_string(&hist).expect("serializable")).await?;
    }
    save_model_settings(db, new).await
}

pub async fn save_model_settings(db: &SqlitePool, m: &ModelSettings) -> sqlx::Result<()> {
    set_setting(db, "model", &serde_json::to_string(m).expect("serializable")).await
}

pub async fn model_history(db: &SqlitePool) -> sqlx::Result<Vec<ModelChange>> {
    Ok(get_setting(db, "model_history").await?.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default())
}

/// The connection settings the model last answered with.
pub async fn model_good(db: &SqlitePool) -> sqlx::Result<Option<ModelChange>> {
    Ok(get_setting(db, "model_good").await?.and_then(|j| serde_json::from_str(&j).ok()))
}

/// Called after a reply finishes: these settings work. Writes only when
/// they differ from the last good ones.
pub async fn mark_model_good(db: &SqlitePool, m: &ModelSettings) {
    if let Ok(Some(g)) = model_good(db).await {
        if g.settings.connection() == m.connection() {
            return;
        }
    }
    let good = ModelChange { at: crate::util::now(), by: String::new(), settings: m.clone() };
    let _ = set_setting(db, "model_good", &serde_json::to_string(&good).expect("serializable")).await;
}

/// Whether the saved settings differ from the ones that last worked.
pub fn differs_from_good(m: &ModelSettings, good: &ModelSettings) -> bool {
    m.connection() != good.connection()
}

pub async fn setup_complete(db: &SqlitePool) -> sqlx::Result<bool> {
    Ok(get_setting(db, "setup_complete").await?.as_deref() == Some("true"))
}

// ---------- chats and messages ----------

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct Chat {
    pub id: String,
    #[serde(skip)]
    #[allow(dead_code)]
    pub user_id: String,
    pub title: String,
    pub pinned: bool,
    pub created_at: i64,
    pub updated_at: i64,
    /// JSON list of connector ids switched on in this chat.
    pub tools: String,
    /// Started from a MeshCore radio.
    pub via_mesh: bool,
    /// Another API's model this chat uses ("<provider id>:<model id>");
    /// None = the home server.
    pub model_ref: Option<String>,
    /// JSON list of folders on this computer the chat works in (desktop app).
    pub folders: String,
    /// JSON list of folder tools always allowed in this chat.
    pub folder_allow: String,
    /// What asks first in a folder chat: ask, edits or all (see folders::mode_rule).
    pub folder_mode: String,
    /// The website or app this chat builds (see builds.rs).
    pub build_id: Option<String>,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct Message {
    pub id: String,
    #[serde(skip)]
    #[allow(dead_code)]
    pub chat_id: String,
    pub role: String,
    pub content: String,
    pub reasoning: Option<String>,
    pub status: String,
    pub tokens: Option<i64>,
    pub created_at: i64,
    /// JSON list of the memory notes sent with this reply.
    pub memories: Option<String>,
    /// JSON list of the files sent with this message.
    pub attachments: Option<String>,
    /// JSON list of memory notes Quill saved after this reply.
    pub learned: Option<String>,
    /// JSON list of connector steps behind this reply.
    pub steps: Option<String>,
    /// For a reply sent over a MeshCore radio: JSON {"parts", "sent"}.
    pub mesh_sent: Option<String>,
}

pub async fn list_chats(db: &SqlitePool, user_id: &str, q: Option<&str>) -> sqlx::Result<Vec<Chat>> {
    match q.map(str::trim).filter(|s| !s.is_empty()) {
        None => {
            sqlx::query_as("SELECT * FROM chats WHERE user_id = ? AND build_id IS NULL ORDER BY pinned DESC, updated_at DESC LIMIT 500")
                .bind(user_id)
                .fetch_all(db)
                .await
        }
        Some(q) => {
            let like = format!("%{}%", q.replace('%', "\\%").replace('_', "\\_"));
            sqlx::query_as(
                "SELECT DISTINCT c.* FROM chats c LEFT JOIN messages m ON m.chat_id = c.id
                 WHERE c.user_id = ? AND (c.title LIKE ? ESCAPE '\\' OR m.content LIKE ? ESCAPE '\\')
                 ORDER BY c.updated_at DESC LIMIT 100",
            )
            .bind(user_id)
            .bind(&like)
            .bind(&like)
            .fetch_all(db)
            .await
        }
    }
}

pub async fn create_chat(db: &SqlitePool, user_id: &str, title: &str) -> sqlx::Result<Chat> {
    let id = new_id();
    let t = now();
    sqlx::query("INSERT INTO chats (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
        .bind(&id)
        .bind(user_id)
        .bind(title)
        .bind(t)
        .bind(t)
        .execute(db)
        .await?;
    sqlx::query_as("SELECT * FROM chats WHERE id = ?").bind(&id).fetch_one(db).await
}

/// A chat, but only if it belongs to this person. Anyone else gets "not found".
pub async fn own_chat(db: &SqlitePool, user_id: &str, chat_id: &str) -> sqlx::Result<Chat> {
    sqlx::query_as("SELECT * FROM chats WHERE id = ? AND user_id = ?")
        .bind(chat_id)
        .bind(user_id)
        .fetch_one(db)
        .await
}

pub async fn update_chat(db: &SqlitePool, chat_id: &str, title: Option<&str>, pinned: Option<bool>) -> sqlx::Result<()> {
    sqlx::query("UPDATE chats SET title = COALESCE(?, title), pinned = COALESCE(?, pinned) WHERE id = ?")
        .bind(title)
        .bind(pinned)
        .bind(chat_id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn touch_chat(db: &SqlitePool, chat_id: &str) -> sqlx::Result<()> {
    sqlx::query("UPDATE chats SET updated_at = ? WHERE id = ?")
        .bind(now())
        .bind(chat_id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn delete_chat(db: &SqlitePool, chat_id: &str) -> sqlx::Result<()> {
    sqlx::query("DELETE FROM chats WHERE id = ?").bind(chat_id).execute(db).await?;
    Ok(())
}

pub async fn messages(db: &SqlitePool, chat_id: &str) -> sqlx::Result<Vec<Message>> {
    sqlx::query_as("SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at, rowid")
        .bind(chat_id)
        .fetch_all(db)
        .await
}

pub struct NewMessage<'a> {
    pub chat_id: &'a str,
    pub role: &'a str,
    pub content: &'a str,
    pub reasoning: Option<&'a str>,
    pub status: &'a str,
    pub tokens: Option<i64>,
    pub memories: Option<&'a str>,
    pub attachments: Option<&'a str>,
}

pub async fn add_message(db: &SqlitePool, m: NewMessage<'_>) -> sqlx::Result<Message> {
    let id = new_id();
    sqlx::query(
        "INSERT INTO messages (id, chat_id, role, content, reasoning, status, tokens, created_at, memories, attachments)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(m.chat_id)
    .bind(m.role)
    .bind(m.content)
    .bind(m.reasoning)
    .bind(m.status)
    .bind(m.tokens)
    .bind(now())
    .bind(m.memories)
    .bind(m.attachments)
    .execute(db)
    .await?;
    touch_chat(db, m.chat_id).await?;
    sqlx::query_as("SELECT * FROM messages WHERE id = ?").bind(&id).fetch_one(db).await
}

/// Remove the last assistant reply (for "Try again").
pub async fn delete_last_assistant(db: &SqlitePool, chat_id: &str) -> sqlx::Result<bool> {
    let r = sqlx::query(
        "DELETE FROM messages WHERE id = (
            SELECT id FROM messages WHERE chat_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1
         ) AND role = 'assistant'",
    )
    .bind(chat_id)
    .execute(db)
    .await?;
    Ok(r.rows_affected() > 0)
}

// ---------- audit ----------

pub async fn audit(db: &SqlitePool, actor: Option<&str>, action: &str, target: Option<&str>, detail: Option<&str>) {
    let r = sqlx::query("INSERT INTO audit_log (at, actor_id, action, target, detail) VALUES (?, ?, ?, ?, ?)")
        .bind(now())
        .bind(actor)
        .bind(action)
        .bind(target)
        .bind(detail)
        .execute(db)
        .await;
    if let Err(e) = r {
        tracing::warn!("audit log write failed: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_memory;

    async fn user(db: &SqlitePool, dir: &Path, name: &str, role: Role) -> User {
        create_user(db, dir, NewUser {
            username: name,
            display_name: name,
            role,
            password_hash: "x",
            must_change_password: false,
            age: None,
            homework_style: None,
            color: "#e2552d",
        })
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn chats_are_private_to_their_owner() {
        let db = open_memory().await;
        let dir = tempfile::tempdir().unwrap();
        let mom = user(&db, dir.path(), "mom", Role::Parent).await;
        let emma = user(&db, dir.path(), "emma", Role::Kid).await;
        assert!(dir.path().join("users/emma/artifacts").is_dir());

        let chat = create_chat(&db, &mom.id, "Dinners").await.unwrap();
        assert!(own_chat(&db, &mom.id, &chat.id).await.is_ok());
        assert!(matches!(own_chat(&db, &emma.id, &chat.id).await, Err(sqlx::Error::RowNotFound)));
        assert!(list_chats(&db, &emma.id, None).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn search_matches_titles_and_messages() {
        let db = open_memory().await;
        let dir = tempfile::tempdir().unwrap();
        let mom = user(&db, dir.path(), "mom", Role::Parent).await;
        let a = create_chat(&db, &mom.id, "Soccer snacks").await.unwrap();
        let b = create_chat(&db, &mom.id, "Dinners").await.unwrap();
        add_message(&db, NewMessage { chat_id: &b.id, role: "user", content: "after soccer practice", reasoning: None, status: "done", tokens: None, memories: None, attachments: None }).await.unwrap();
        let found: Vec<_> = list_chats(&db, &mom.id, Some("soccer")).await.unwrap().into_iter().map(|c| c.id).collect();
        assert!(found.contains(&a.id) && found.contains(&b.id));
    }

    #[tokio::test]
    async fn retry_removes_only_a_trailing_reply() {
        let db = open_memory().await;
        let dir = tempfile::tempdir().unwrap();
        let mom = user(&db, dir.path(), "mom", Role::Parent).await;
        let c = create_chat(&db, &mom.id, "x").await.unwrap();
        add_message(&db, NewMessage { chat_id: &c.id, role: "user", content: "hi", reasoning: None, status: "done", tokens: None, memories: None, attachments: None }).await.unwrap();
        assert!(!delete_last_assistant(&db, &c.id).await.unwrap());
        add_message(&db, NewMessage { chat_id: &c.id, role: "assistant", content: "hello", reasoning: None, status: "done", tokens: None, memories: None, attachments: None }).await.unwrap();
        assert!(delete_last_assistant(&db, &c.id).await.unwrap());
        assert_eq!(messages(&db, &c.id).await.unwrap().len(), 1);
    }
}
