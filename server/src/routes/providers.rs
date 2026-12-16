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
    providers::{self, Kind, View},
    secret,
    state::AppState,
    util::{new_id, now},
};

/// Everyone sees the list, to pick a model in a chat. Keys never leave.
/// Kids only see the models they may pick.
pub async fn list(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Vec<View>>> {
    let kid = who.user.role == crate::store::Role::Kid;
    Ok(Json(providers::list(&s.db).await?.iter().map(|p| p.view_for(kid)).filter(|v| !kid || !v.models.is_empty()).collect()))
}

#[derive(Deserialize)]
pub struct Body {
    #[serde(default = "openai")]
    kind: String,
    name: String,
    #[serde(default)]
    base_url: String,
    /// None keeps the saved key; "" removes it.
    api_key: Option<String>,
    /// OpenCode: a key that may read usage. None keeps it; "" removes it.
    usage_key: Option<String>,
    #[serde(default)]
    models: Vec<String>,
    ctx: Option<i64>,
    kid_daily_tokens: Option<i64>,
    /// The offered models kids may pick; missing or null = all of them.
    #[serde(default)]
    kid_models: Option<Vec<String>>,
}

fn openai() -> String {
    "openai".into()
}

struct Clean {
    kind: Kind,
    name: String,
    base_url: String,
    models: Vec<String>,
    ctx: Option<i64>,
    kid_daily_tokens: Option<i64>,
    /// JSON, or None for all models.
    kid_models: Option<String>,
}

fn clean(b: &Body) -> AppResult<Clean> {
    let name = b.name.trim().chars().take(60).collect::<String>();
    if name.is_empty() {
        return Err(AppError::bad("no_name", "Give it a name, like \"Ollama on the PC\"."));
    }
    let kind = Kind::parse(&b.kind);
    let base_url = providers::clean_url(kind, &b.base_url).map_err(|m| AppError::bad("bad_url", m))?;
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
    if let Some(t) = b.kid_daily_tokens {
        if !(0..=100_000_000).contains(&t) {
            return Err(AppError::bad("bad_cap", "The kids' daily cap should be between 0 and 100,000,000 tokens."));
        }
    }
    // Only offered models can be kids' models; all of them means no limit.
    let kid_models = b.kid_models.as_ref().map(|k| k.iter().filter(|m| models.contains(m)).cloned().collect::<Vec<_>>()).filter(|k| k.len() < models.len());
    let kid_models = kid_models.map(|k| serde_json::to_string(&k).unwrap_or_else(|_| "[]".into()));
    Ok(Clean { kind, name, base_url, models, ctx: b.ctx, kid_daily_tokens: b.kid_daily_tokens, kid_models })
}

/// What the API says about the offered models (size, prices, thinking
/// levels). Keeps what was known before when the API can't be reached.
/// The saved details, and every model id the API lists now (None when it
/// couldn't be asked): saving counts as having seen them all.
async fn model_info(s: &AppState, c: &Clean, key: &str, old: &str) -> (String, Option<String>) {
    let list = providers::fetch_models(&s.http, c.kind, &c.base_url, key).await.ok();
    let seen = list.as_ref().map(|l| serde_json::to_string(&l.iter().map(|o| o.id.as_str()).collect::<Vec<_>>()).unwrap_or_else(|_| "[]".into()));
    (providers::merge_info(old, &c.models, list.unwrap_or_default()), seen)
}

fn seal(key: &str) -> String {
    let key = key.trim();
    if key.is_empty() { String::new() } else { secret::seal(key) }
}

pub async fn create(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<Body>) -> AppResult<Json<View>> {
    who.require_admin()?;
    let c = clean(&b)?;
    let id = new_id();
    let key = b.api_key.as_deref().unwrap_or("").trim().to_string();
    let (info, seen) = model_info(&s, &c, &key, "{}").await;
    sqlx::query(
        "INSERT INTO providers (id, name, base_url, api_key, models, ctx, created_at, kind, usage_key, kid_daily_tokens, model_info, seen_models, kid_models) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&c.name)
    .bind(&c.base_url)
    .bind(seal(&key))
    .bind(serde_json::to_string(&c.models).unwrap_or_else(|_| "[]".into()))
    .bind(c.ctx)
    .bind(now())
    .bind(c.kind.as_str())
    .bind(seal(b.usage_key.as_deref().unwrap_or("")))
    .bind(c.kid_daily_tokens)
    .bind(info)
    .bind(seen.unwrap_or_else(|| "[]".into()))
    .bind(&c.kid_models)
    .execute(&s.db)
    .await?;
    let p = providers::get(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    Ok(Json(p.view()))
}

pub async fn update(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<Body>) -> AppResult<Json<View>> {
    who.require_admin()?;
    let old = providers::get(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    let c = clean(&b)?;
    let (key, plain_key) = match b.api_key.as_deref() {
        Some(k) => (seal(k), k.trim().to_string()),
        None => (old.api_key.clone(), old.key()),
    };
    let usage_key = match b.usage_key.as_deref() {
        Some(k) => seal(k),
        None => old.usage_key.clone(),
    };
    let (info, seen) = model_info(&s, &c, &plain_key, &old.model_info).await;
    // Saving counts as having looked at what's new.
    let (seen, new_models) = match seen {
        Some(seen) => (seen, "[]".to_string()),
        None => (old.seen_models.clone(), old.new_models.clone()),
    };
    sqlx::query("UPDATE providers SET name = ?, base_url = ?, api_key = ?, models = ?, ctx = ?, kind = ?, usage_key = ?, kid_daily_tokens = ?, model_info = ?, seen_models = ?, new_models = ?, kid_models = ? WHERE id = ?")
        .bind(&c.name)
        .bind(&c.base_url)
        .bind(&key)
        .bind(serde_json::to_string(&c.models).unwrap_or_else(|_| "[]".into()))
        .bind(c.ctx)
        .bind(c.kind.as_str())
        .bind(&usage_key)
        .bind(c.kid_daily_tokens)
        .bind(info)
        .bind(&seen)
        .bind(&new_models)
        .bind(&c.kid_models)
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
    #[serde(default = "openai")]
    kind: String,
    #[serde(default)]
    base_url: String,
    /// None: use the saved key of `id`, if given.
    api_key: Option<String>,
    id: Option<String>,
}

/// Lists what an API offers, before or after it's saved.
pub async fn models(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<Probe>) -> AppResult<Json<Value>> {
    who.require_admin()?;
    let kind = Kind::parse(&b.kind);
    let base_url = providers::clean_url(kind, &b.base_url).map_err(|m| AppError::bad("bad_url", m))?;
    let key = match (b.api_key.as_deref().map(str::trim), &b.id) {
        (Some(k), _) => k.to_string(),
        (None, Some(id)) => providers::get(&s.db, id).await?.map(|p| p.key()).unwrap_or_default(),
        (None, None) => String::new(),
    };
    match providers::fetch_models(&s.http, kind, &base_url, &key).await {
        Ok(models) => Ok(Json(json!({ "ok": true, "base_url": base_url, "local": providers::is_local(&base_url), "models": models }))),
        Err(e) => Ok(Json(json!({ "ok": false, "base_url": base_url, "error": e }))),
    }
}

/// Quill's own count of what each person used on each API: today, this week
/// and the last 30 days. Admins only.
pub async fn usage(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_admin()?;
    Ok(Json(json!({
        "today": providers::usage_since(&s.db, 0).await?,
        "week": providers::usage_since(&s.db, 6).await?,
        "month": providers::usage_since(&s.db, 29).await?,
    })))
}

/// What the API itself reports: OpenCode Go's allowance, OpenCode's
/// workspace spending, OpenRouter's key spending and limit. Admins only.
pub async fn live(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    who.require_admin()?;
    let p = providers::get(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    Ok(Json(providers::live(&s.http, &p).await))
}

/// What the chat window shows under the model button: this person's use of
/// the API today, a kid's daily cap, and OpenCode Go's allowance. Anyone who
/// can chat may ask; nothing here reveals another person's use.
pub async fn mine(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let p = providers::get(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    let (replies, tokens, cost, list_cost) = providers::mine_today(&s.db, &p.id, &who.user.id).await;
    let cap = if who.user.role == crate::store::Role::Kid { p.kid_daily_tokens } else { None };
    let mut out = json!({
        "kind": p.kind(),
        "local": p.view().local,
        "go": p.kind() == Kind::Opencode && p.is_go(),
        "today": { "replies": replies, "tokens": tokens, "cost_usd": cost, "list_cost_usd": list_cost },
        "cap": cap,
    });
    if p.kind() == Kind::Opencode && p.is_go() {
        out["allowance"] = providers::go_allowance_cached(&s.http, &p).await;
    }
    Ok(Json(out))
}
