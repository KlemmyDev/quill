//! Settings → Other models: OpenAI-compatible APIs offered in chats.

use axum::{
    extract::{Path, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::ReadyUser,
    error::{AppError, AppResult},
    providers::{self, View},
    secret,
    state::AppState,
    util::{new_id, now},
};

/// Everyone sees the list, to pick a model in a chat. Keys never leave.
pub async fn list(State(s): State<AppState>, ReadyUser(_who): ReadyUser) -> AppResult<Json<Vec<View>>> {
    Ok(Json(providers::list(&s.db).await?.iter().map(|p| p.view()).collect()))
}

#[derive(Deserialize)]
pub struct Body {
    name: String,
    base_url: String,
    /// None keeps the saved key; "" removes it.
    api_key: Option<String>,
    #[serde(default)]
    models: Vec<String>,
    ctx: Option<i64>,
}

struct Clean {
    name: String,
    base_url: String,
    models: String,
    ctx: Option<i64>,
}

fn clean(b: &Body) -> AppResult<Clean> {
    let name = b.name.trim().chars().take(60).collect::<String>();
    if name.is_empty() {
        return Err(AppError::bad("no_name", "Give it a name, like \"Ollama on the PC\"."));
    }
    let base_url = providers::clean_url(&b.base_url).map_err(|m| AppError::bad("bad_url", m))?;
    let mut models: Vec<String> = b.models.iter().map(|m| m.trim().to_string()).filter(|m| !m.is_empty() && m.len() <= 200).collect();
    models.dedup();
    if models.len() > 50 {
        return Err(AppError::bad("too_many", "Pick up to 50 models."));
    }
    if let Some(c) = b.ctx {
        if !(1_024..=4_000_000).contains(&c) {
            return Err(AppError::bad("bad_ctx", "The context size should be between 1,024 and 4,000,000 tokens."));
        }
    }
    Ok(Clean { name, base_url, models: serde_json::to_string(&models).unwrap_or_else(|_| "[]".into()), ctx: b.ctx })
}

fn seal(key: &str) -> String {
    let key = key.trim();
    if key.is_empty() { String::new() } else { secret::seal(key) }
}

pub async fn create(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<Body>) -> AppResult<Json<View>> {
    who.require_admin()?;
    let c = clean(&b)?;
    let id = new_id();
    sqlx::query("INSERT INTO providers (id, name, base_url, api_key, models, ctx, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(&id)
        .bind(&c.name)
        .bind(&c.base_url)
        .bind(seal(b.api_key.as_deref().unwrap_or("")))
        .bind(&c.models)
        .bind(c.ctx)
        .bind(now())
        .execute(&s.db)
        .await?;
    let p = providers::get(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    Ok(Json(p.view()))
}

pub async fn update(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<Body>) -> AppResult<Json<View>> {
    who.require_admin()?;
    let old = providers::get(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    let c = clean(&b)?;
    let key = match b.api_key.as_deref() {
        Some(k) => seal(k),
        None => old.api_key.clone(),
    };
    sqlx::query("UPDATE providers SET name = ?, base_url = ?, api_key = ?, models = ?, ctx = ? WHERE id = ?")
        .bind(&c.name)
        .bind(&c.base_url)
        .bind(&key)
        .bind(&c.models)
        .bind(c.ctx)
        .bind(&id)
        .execute(&s.db)
        .await?;
    let p = providers::get(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    // Chats on a model that's no longer offered go back to the home server.
    let offered = p.models();
    let refs: Vec<String> = sqlx::query_scalar("SELECT DISTINCT model_ref FROM chats WHERE model_ref LIKE ? || ':%'").bind(&id).fetch_all(&s.db).await?;
    for r in refs {
        if providers::split_ref(&r).is_none_or(|(_, m)| !offered.iter().any(|o| o == m)) {
            sqlx::query("UPDATE chats SET model_ref = NULL WHERE model_ref = ?").bind(&r).execute(&s.db).await?;
        }
    }
    Ok(Json(p.view()))
}

pub async fn remove(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    who.require_admin()?;
    sqlx::query("UPDATE chats SET model_ref = NULL WHERE model_ref LIKE ? || ':%'").bind(&id).execute(&s.db).await?;
    sqlx::query("DELETE FROM providers WHERE id = ?").bind(&id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct Probe {
    base_url: String,
    /// None: use the saved key of `id`, if given.
    api_key: Option<String>,
    id: Option<String>,
}

/// Lists what an API offers, before or after it's saved.
pub async fn models(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<Probe>) -> AppResult<Json<Value>> {
    who.require_admin()?;
    let base_url = providers::clean_url(&b.base_url).map_err(|m| AppError::bad("bad_url", m))?;
    let key = match (b.api_key.as_deref().map(str::trim), &b.id) {
        (Some(k), _) => k.to_string(),
        (None, Some(id)) => providers::get(&s.db, id).await?.map(|p| p.key()).unwrap_or_default(),
        (None, None) => String::new(),
    };
    match providers::fetch_models(&s.http, &base_url, &key).await {
        Ok(models) => Ok(Json(json!({ "ok": true, "base_url": base_url, "local": providers::is_local(&base_url), "models": models }))),
        Err(e) => Ok(Json(json!({ "ok": false, "base_url": base_url, "error": e }))),
    }
}
