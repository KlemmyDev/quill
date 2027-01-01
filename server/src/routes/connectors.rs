//! Connections: add, test, share and remove connectors, and set what each
//! tool may do. Grown-ups add connectors; anyone can use one shared with them.

use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

use axum::{
    extract::{Path, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    auth::ReadyUser,
    connectors::{self, github, Connector},
    error::{AppError, AppResult},
    secret,
    state::AppState,
    store::{self, Role},
    util::{new_id, now},
};

#[derive(Serialize)]
pub struct Card {
    id: String,
    kind: String,
    name: String,
    place: String,
    status: String,
    error: Option<String>,
    tools: usize,
    ask: usize,
    last_used: Option<i64>,
    mine: bool,
    owner: String,
    shared_with: usize,
    /// On in this person's new chats.
    auto_on: bool,
}

fn card(c: &Connector, me: &str, owner: &str) -> Card {
    let tools = c.tools();
    let usable: Vec<_> = tools.iter().filter(|t| c.rule_for(me, t) != "off").collect();
    Card {
        id: c.id.clone(),
        kind: c.kind.clone(),
        name: c.name.clone(),
        place: c.place(),
        status: c.status.clone(),
        error: c.error.clone(),
        tools: usable.len(),
        ask: usable.iter().filter(|t| c.rule_for(me, t) == "ask").count(),
        last_used: c.last_used,
        mine: c.user_id == me,
        owner: owner.to_string(),
        shared_with: c.shared().len(),
        auto_on: c.auto_on_for(me),
    }
}

pub async fn list(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    let users = store::list_users(&s.db).await?;
    let name = |id: &str| users.iter().find(|u| u.id == id).map(|u| u.display_name.clone()).unwrap_or_default();
    let all = connectors::usable(&s.db, &who.user).await?;
    let (mine, shared): (Vec<_>, Vec<_>) = all.iter().partition(|c| c.user_id == who.user.id);
    Ok(Json(json!({
        "mine": mine.iter().map(|c| card(c, &who.user.id, &name(&c.user_id))).collect::<Vec<_>>(),
        "shared": shared.iter().map(|c| card(c, &who.user.id, &name(&c.user_id))).collect::<Vec<_>>(),
        "can_add": who.user.role != Role::Kid,
        "can_run_commands": who.user.role == Role::Admin,
        "github_device": s.cfg.github_client_id.is_some(),
    })))
}

#[derive(Deserialize)]
pub struct NewConnector {
    kind: String,
    name: Option<String>,
    #[serde(default)]
    config: Value,
    #[serde(default)]
    secret: Value,
}

/// Keep only the settings each kind uses, and check they make sense.
fn clean(kind: &str, config: &Value, role: Role) -> AppResult<Value> {
    let url = config["url"].as_str().unwrap_or("").trim().trim_end_matches('/').to_string();
    let web = |u: &str| u.starts_with("http://") || u.starts_with("https://");
    Ok(match kind {
        "mcp_http" => {
            if !web(&url) {
                return Err(AppError::bad("bad_url", "The address should start with http:// or https://"));
            }
            json!({ "url": url })
        }
        "mcp_stdio" => {
            if role != Role::Admin {
                return Err(AppError::forbidden("Only an admin can add a connector that runs a command on the server."));
            }
            let command = config["command"].as_str().unwrap_or("").trim().to_string();
            if command.is_empty() {
                return Err(AppError::bad("bad_command", "Which command starts the connector?"));
            }
            let args: Vec<String> = config["args"].as_array().into_iter().flatten().filter_map(|a| a.as_str().map(|s| s.trim().to_string())).filter(|a| !a.is_empty()).collect();
            json!({ "command": command, "args": args })
        }
        "proxmox" => {
            if !web(&url) {
                return Err(AppError::bad("bad_url", "Use the address you open Proxmox at, like https://pve.home:8006"));
            }
            let token_id = config["token_id"].as_str().unwrap_or("").trim().to_string();
            if !token_id.contains('!') || !token_id.contains('@') {
                return Err(AppError::bad("bad_token", "The token ID looks like quill@pve!quill"));
            }
            json!({ "url": url, "token_id": token_id, "insecure": config["insecure"].as_bool().unwrap_or(true) })
        }
        "github" => json!({}),
        _ => return Err(AppError::bad("bad_kind", "Unknown kind of connector.")),
    })
}

/// Only string values, so nothing odd ends up stored.
fn clean_secret(v: &Value) -> Value {
    fn strings(v: &Value) -> Value {
        match v {
            Value::String(s) => json!(s.trim()),
            Value::Object(o) => Value::Object(
                o.iter()
                    .filter(|(k, _)| !k.trim().is_empty())
                    .map(|(k, v)| (k.trim().to_string(), strings(v)))
                    .filter(|(_, v)| !v.is_null() && v != &json!(""))
                    .collect(),
            ),
            _ => Value::Null,
        }
    }
    strings(v)
}

fn default_name(kind: &str) -> &'static str {
    match kind {
        "github" => "GitHub",
        "proxmox" => "Proxmox",
        _ => "Connector",
    }
}

async fn save_new(s: &AppState, user_id: &str, kind: &str, name: &str, config: Value, secret_v: Value) -> AppResult<Connector> {
    let (tools, extra) = connectors::discover(&s.http, kind, &config, &secret_v).await.map_err(|e| AppError::bad("connect_failed", e))?;
    let mut config = config;
    if let (Some(c), Some(e)) = (config.as_object_mut(), extra.as_object()) {
        for (k, v) in e {
            c.insert(k.clone(), v.clone());
        }
    }
    let id = new_id();
    let sealed = (secret_v.as_object().is_some_and(|o| !o.is_empty())).then(|| secret::seal(&secret_v.to_string()));
    sqlx::query("INSERT INTO connectors (id, user_id, kind, name, config, secret, tools, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(&id)
        .bind(user_id)
        .bind(kind)
        .bind(name)
        .bind(config.to_string())
        .bind(sealed)
        .bind(serde_json::to_string(&tools).unwrap_or_else(|_| "[]".into()))
        .bind(now())
        .bind(now())
        .execute(&s.db)
        .await?;
    Ok(connectors::get(&s.db, &id).await?.ok_or(AppError::NotFound)?)
}

pub async fn create(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<NewConnector>) -> AppResult<Json<Value>> {
    if who.user.role == Role::Kid {
        return Err(AppError::forbidden("Ask a parent to add connectors."));
    }
    let config = clean(&b.kind, &b.config, who.user.role)?;
    let secret_v = clean_secret(&b.secret);
    if b.kind == "github" && secret_v["token"].as_str().unwrap_or("").is_empty() {
        return Err(AppError::bad("no_token", "Paste a GitHub token."));
    }
    let name = b.name.as_deref().map(str::trim).filter(|n| !n.is_empty()).map(|n| n.chars().take(60).collect()).unwrap_or_else(|| default_name(&b.kind).to_string());
    let c = save_new(&s, &who.user.id, &b.kind, &name, config, secret_v).await?;
    Ok(Json(json!({ "id": c.id })))
}

fn owned(c: &Connector, user_id: &str) -> AppResult<()> {
    if c.user_id == user_id {
        Ok(())
    } else {
        Err(AppError::forbidden("Only the person who added this connector can change it."))
    }
}

pub async fn get(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let c = connectors::get(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    let me = &who.user.id;
    let mine = &c.user_id == me;
    if !mine && !c.shared().contains(me) {
        return Err(AppError::NotFound);
    }
    let users = store::list_users(&s.db).await?;
    let tools: Vec<Value> = c
        .tools()
        .iter()
        .filter(|t| mine || t.group == "look")
        .map(|t| json!({ "name": t.name, "description": t.description, "group": t.group, "rule": c.rule_for(if mine { me } else { &c.user_id }, t) }))
        .collect();
    let log: Vec<(String, String, String, Option<String>, i64)> = sqlx::query_as(
        "SELECT l.tool, l.summary, l.outcome, ch.title, l.at FROM connector_log l LEFT JOIN chats ch ON ch.id = l.chat_id
         WHERE l.connector_id = ? AND (? OR l.user_id = ?) ORDER BY l.at DESC LIMIT 12",
    )
    .bind(&c.id)
    .bind(mine)
    .bind(me)
    .fetch_all(&s.db)
    .await?;
    let config = c.config();
    // Settings for the edit form, never the secret itself: just which parts are saved.
    let saved: Vec<String> = c.secret().as_object().map(|o| o.keys().cloned().collect()).unwrap_or_default();
    let shared = c.shared();
    Ok(Json(json!({
        "connector": card(&c, me, &users.iter().find(|u| u.id == c.user_id).map(|u| u.display_name.clone()).unwrap_or_default()),
        "config": if mine { config } else { json!({}) },
        "saved": if mine { json!(saved) } else { json!([]) },
        "tools": tools,
        "family": users.iter().filter(|u| u.id != c.user_id).map(|u| json!({
            "id": u.id, "name": u.display_name, "color": u.color, "role": u.role, "shared": shared.contains(&u.id),
        })).collect::<Vec<_>>(),
        "log": log.into_iter().map(|(tool, summary, outcome, chat, at)| json!({ "tool": tool, "summary": summary, "outcome": outcome, "chat": chat, "at": at })).collect::<Vec<_>>(),
    })))
}

#[derive(Deserialize)]
pub struct Edit {
    /// Let models outside the home see pictures from this connector.
    cloud_pictures: Option<bool>,
    name: Option<String>,
    policy: Option<HashMap<String, String>>,
    shared: Option<Vec<String>>,
    config: Option<Value>,
    secret: Option<Value>,
}

pub async fn update(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<Edit>) -> AppResult<Json<Value>> {
    let c = connectors::get(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    owned(&c, &who.user.id)?;
    if let Some(n) = b.name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
        sqlx::query("UPDATE connectors SET name = ? WHERE id = ?").bind(n.chars().take(60).collect::<String>()).bind(&c.id).execute(&s.db).await?;
    }
    if let Some(p) = b.policy {
        let names: Vec<String> = c.tools().into_iter().map(|t| t.name).collect();
        let mut policy = c.policy();
        for (k, v) in p {
            if names.contains(&k) && matches!(v.as_str(), "allow" | "ask" | "off") {
                policy.insert(k, v);
            }
        }
        sqlx::query("UPDATE connectors SET policy = ? WHERE id = ?").bind(serde_json::to_string(&policy).unwrap()).bind(&c.id).execute(&s.db).await?;
    }
    if let Some(list) = b.shared {
        let family: Vec<String> = store::list_users(&s.db).await?.into_iter().map(|u| u.id).collect();
        let keep: Vec<String> = list.into_iter().filter(|u| family.contains(u) && u != &c.user_id).collect();
        sqlx::query("UPDATE connectors SET shared = ? WHERE id = ?").bind(serde_json::to_string(&keep).unwrap()).bind(&c.id).execute(&s.db).await?;
    }
    if b.config.is_some() || b.secret.is_some() {
        let config = match &b.config {
            Some(cfg) => clean(&c.kind, cfg, who.user.role)?,
            None => c.config(),
        };
        // A blank secret field keeps what's saved; a typed one replaces it.
        let mut secret_v = c.secret();
        if let (Some(new), Some(obj)) = (b.secret.as_ref().map(clean_secret), secret_v.as_object_mut()) {
            for (k, v) in new.as_object().into_iter().flatten() {
                obj.insert(k.clone(), v.clone());
            }
        }
        if !secret_v.is_object() {
            secret_v = b.secret.as_ref().map(clean_secret).unwrap_or(json!({}));
        }
        let (tools, extra) = connectors::discover(&s.http, &c.kind, &config, &secret_v).await.map_err(|e| AppError::bad("connect_failed", e))?;
        let mut config = config;
        if let (Some(cf), Some(e)) = (config.as_object_mut(), extra.as_object()) {
            for (k, v) in e {
                cf.insert(k.clone(), v.clone());
            }
        }
        sqlx::query("UPDATE connectors SET config = ?, secret = ?, tools = ?, status = 'ok', error = NULL WHERE id = ?")
            .bind(config.to_string())
            .bind(secret::seal(&secret_v.to_string()))
            .bind(serde_json::to_string(&tools).unwrap())
            .bind(&c.id)
            .execute(&s.db)
            .await?;
    }
    // Kept with the address, so pointing the connector somewhere else
    // switches it off again.
    if let Some(on) = b.cloud_pictures.filter(|_| c.kind.starts_with("mcp_")) {
        let mut config = connectors::get(&s.db, &id).await?.ok_or(AppError::NotFound)?.config();
        config["cloud_pictures"] = json!(on);
        sqlx::query("UPDATE connectors SET config = ? WHERE id = ?").bind(config.to_string()).bind(&c.id).execute(&s.db).await?;
    }
    sqlx::query("UPDATE connectors SET updated_at = ? WHERE id = ?").bind(now()).bind(&c.id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct AutoOn {
    on: bool,
}

/// Switch a connector on or off in this person's new chats. Anyone who can
/// use it decides this for themselves, so it isn't limited to the owner.
pub async fn set_auto_on(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<AutoOn>) -> AppResult<Json<Value>> {
    let c = connectors::get(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    let me = &who.user.id;
    if &c.user_id != me && !c.shared().contains(me) {
        return Err(AppError::NotFound);
    }
    let mut list: Vec<String> = serde_json::from_str(&c.auto_on).unwrap_or_default();
    list.retain(|u| u != me);
    if b.on {
        list.push(me.clone());
    }
    sqlx::query("UPDATE connectors SET auto_on = ? WHERE id = ?").bind(serde_json::to_string(&list).unwrap()).bind(&c.id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true, "auto_on": b.on })))
}

/// Check the address and key still work, and pick up new tools.
/// "Refresh": check the connector still answers and load its tools again,
/// so tools the app added since it was connected show up.
pub async fn test(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let c = connectors::get(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    owned(&c, &who.user.id)?;
    match connectors::discover(&s.http, &c.kind, &c.config(), &c.secret()).await {
        Ok((tools, _)) => {
            let n = tools.len();
            // What changed since the last check, so "Refresh" can say.
            let (added, removed) = connectors::tool_changes(&c.tools(), &tools);
            sqlx::query("UPDATE connectors SET tools = ?, status = 'ok', error = NULL, updated_at = ? WHERE id = ?")
                .bind(serde_json::to_string(&tools).unwrap())
                .bind(now())
                .bind(&c.id)
                .execute(&s.db)
                .await?;
            Ok(Json(json!({ "ok": true, "tools": n, "added": added, "removed": removed })))
        }
        Err(e) => {
            sqlx::query("UPDATE connectors SET status = 'error', error = ? WHERE id = ?").bind(&e).bind(&c.id).execute(&s.db).await?;
            Ok(Json(json!({ "ok": false, "error": e })))
        }
    }
}

pub async fn delete(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let c = connectors::get(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    owned(&c, &who.user.id)?;
    sqlx::query("DELETE FROM connectors WHERE id = ?").bind(&c.id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

// GitHub device sign-in: the code to type lives here, never in the browser.
struct Flow {
    user_id: String,
    device_code: String,
    started: Instant,
    expires: Duration,
}
static FLOWS: LazyLock<Mutex<HashMap<String, Flow>>> = LazyLock::new(Default::default);

pub async fn github_start(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    if who.user.role == Role::Kid {
        return Err(AppError::forbidden("Ask a parent to add connectors."));
    }
    let client_id = s.cfg.github_client_id.clone().ok_or_else(|| AppError::bad("no_client", "GitHub sign-in isn't set up on this server. Paste a token instead."))?;
    let v = github::device_start(&s.http, &client_id).await.map_err(|e| AppError::bad("github", e))?;
    let flow = new_id();
    let mut flows = FLOWS.lock().unwrap();
    flows.retain(|_, f| f.started.elapsed() < f.expires);
    flows.insert(flow.clone(), Flow {
        user_id: who.user.id.clone(),
        device_code: v["device_code"].as_str().unwrap_or("").to_string(),
        started: Instant::now(),
        expires: Duration::from_secs(v["expires_in"].as_u64().unwrap_or(900)),
    });
    Ok(Json(json!({
        "flow": flow,
        "user_code": v["user_code"],
        "verification_uri": v["verification_uri"],
        "interval": v["interval"].as_u64().unwrap_or(5),
    })))
}

pub async fn github_poll(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(flow): Path<String>) -> AppResult<Json<Value>> {
    let device_code = {
        let flows = FLOWS.lock().unwrap();
        match flows.get(&flow) {
            Some(f) if f.user_id == who.user.id && f.started.elapsed() < f.expires => f.device_code.clone(),
            _ => return Err(AppError::bad("expired", "The code ran out of time. Start again.")),
        }
    };
    let client_id = s.cfg.github_client_id.clone().unwrap_or_default();
    match github::device_poll(&s.http, &client_id, &device_code).await.map_err(|e| AppError::bad("github", e))? {
        None => Ok(Json(json!({ "state": "pending" }))),
        Some(token) => {
            FLOWS.lock().unwrap().remove(&flow);
            let c = save_new(&s, &who.user.id, "github", "GitHub", json!({}), json!({ "token": token })).await?;
            Ok(Json(json!({ "state": "connected", "id": c.id })))
        }
    }
}
