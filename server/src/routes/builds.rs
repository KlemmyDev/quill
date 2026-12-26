//! Build: the family's websites, and apps worked on through pull requests.

use std::collections::HashMap;

use axum::{
    extract::{Path, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::ReadyUser,
    builds::{self, Build},
    error::{AppError, AppResult},
    files, github_app,
    state::AppState,
    store::{self, Role, User},
    util::{new_id, now, random_token},
    worker::{self, Op},
};

fn page(b: &Build) -> String {
    format!("/preview/{}/", b.preview_key)
}

/// A project as its owner sees it in the list.
fn mine(b: &Build) -> Value {
    json!({ "id": b.id, "name": b.name, "kind": b.kind, "repo": b.repo, "share_state": b.share_state, "updated_at": b.updated_at, "page": page(b) })
}

pub async fn list(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    let own: Vec<Build> = sqlx::query_as("SELECT * FROM builds WHERE user_id = ? ORDER BY updated_at DESC").bind(&who.user.id).fetch_all(&s.db).await?;
    let others: Vec<Build> = sqlx::query_as("SELECT * FROM builds WHERE user_id != ? AND kind = 'site' AND share_state IS NOT NULL ORDER BY shared_at DESC")
        .bind(&who.user.id)
        .fetch_all(&s.db)
        .await?;
    let users: HashMap<String, User> = store::list_users(&s.db).await?.into_iter().map(|u| (u.id.clone(), u)).collect();
    let (mut family, mut requests) = (vec![], vec![]);
    for b in others {
        let Some(owner) = users.get(&b.user_id) else { continue };
        let item = json!({ "id": b.id, "name": b.name, "owner": owner.display_name, "color": owner.color, "page": page(&b) });
        if b.share_state.as_deref() == Some("shared") {
            family.push(item);
        } else if who.user.role.is_grown_up() {
            requests.push(item);
        }
    }
    let admin = who.user.role == Role::Admin;
    // Projects from the older Code screen are still there to finish or fetch.
    let older: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM code_projects WHERE user_id = ?").bind(&who.user.id).fetch_one(&s.db).await?;
    Ok(Json(json!({
        "mine": own.iter().map(mine).collect::<Vec<_>>(),
        "family": family,
        "requests": requests,
        "can_build": builds::check_allowed(&s, &who.user, "site").await.is_ok(),
        "admin": admin,
        "apps_ready": admin && worker::online() && github_app::apps(&s).await.iter().any(|a| a.installation.is_some()),
        "older": older,
    })))
}

#[derive(Deserialize)]
pub struct New {
    /// What they asked for; the project is named after it.
    #[serde(default)]
    name: String,
    /// For an app: owner/name on GitHub.
    repo: Option<String>,
}

pub async fn create(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(n): Json<New>) -> AppResult<Json<Value>> {
    let b = match n.repo {
        None => {
            builds::check_allowed(&s, &who.user, "site").await?;
            builds::create_site(&s, &who.user, &builds::clean_name(&n.name)).await?
        }
        Some(repo) => {
            builds::check_allowed(&s, &who.user, "app").await?;
            if !worker::online() {
                return Err(AppError::bad("worker", worker::OFFLINE));
            }
            let up = |e: String| AppError::bad("github", e);
            // Only repositories the app was given, named as GitHub names them.
            let r = github_app::repos(&s).await.map_err(up)?.into_iter().find(|r| r.name == repo).ok_or_else(|| up("Quill's GitHub app can't use that repository.".into()))?;
            let id = new_id();
            let short = r.name.rsplit('/').next().unwrap_or(&r.name).to_string();
            let b = builds::insert(&s.db, &id, &who.user.id, &short, "app", Some(&r.name), &r.branch, Some(&work_branch(&id, 1))).await?;
            if let Err(e) = github_app::fetch(&s, &who.user.username, &b).await {
                forget(&s, &who.user, &b).await?;
                return Err(up(e));
            }
            b
        }
    };
    store::audit(&s.db, Some(&who.user.id), "build.create", Some(&b.id), b.repo.as_deref()).await;
    let chat = builds::chat_for(&s.db, &b).await?;
    Ok(Json(json!({ "id": b.id, "chat_id": chat })))
}

fn work_branch(id: &str, n: usize) -> String {
    format!("quill/{}-{n}", &id[id.len() - 8..])
}

pub async fn get(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let b = builds::own(&s.db, &who.user.id, &id).await?;
    let mut v = mine(&b);
    v["chat_id"] = json!(builds::chat_for(&s.db, &b).await?);
    v["saved_at"] = json!(b.saved_at);
    // Only an admin can do anything about a failed save.
    v["save_error"] = json!(b.save_error.as_deref().filter(|_| who.user.role == Role::Admin));
    v["repo_url"] = json!(b.repo.as_ref().filter(|_| who.user.role.is_grown_up()).map(|r| format!("{}/{r}", github_app::web())));
    if b.is_app() {
        v["review"] = match b.pr_number {
            Some(n) => json!({ "number": n, "url": format!("{}/{}/pull/{n}", github_app::web(), b.repo.as_deref().unwrap_or("")), "state": github_app::review_state(&s, &b).await.unwrap_or("open") }),
            None => Value::Null,
        };
    } else {
        let dir = builds::site_dir(&s.cfg.data_dir, &who.user.username, &b.id);
        v["can_undo"] = json!(builds::undo_target(&dir, None).await.is_some());
        v["empty"] = json!(!dir.join("index.html").exists());
    }
    Ok(Json(v))
}

#[derive(Deserialize)]
pub struct Rename {
    name: String,
}

pub async fn rename(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(r): Json<Rename>) -> AppResult<Json<Value>> {
    let b = builds::own(&s.db, &who.user.id, &id).await?;
    let name: String = r.name.trim().chars().take(60).collect();
    if name.is_empty() {
        return Err(AppError::bad("name", "Give it a name."));
    }
    sqlx::query("UPDATE builds SET name = ? WHERE id = ?").bind(&name).bind(&b.id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

/// Deletes the project here: its files and chats. Its GitHub repository stays.
pub async fn delete(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let b = builds::own(&s.db, &who.user.id, &id).await?;
    let _busy = builds::begin(&b.id)?;
    if b.is_app() {
        let _ = worker::ask(&b, Op::Reset).await;
    }
    forget(&s, &who.user, &b).await?;
    store::audit(&s.db, Some(&who.user.id), "build.delete", Some(&b.id), Some(&b.name)).await;
    Ok(Json(json!({ "ok": true })))
}

async fn forget(s: &AppState, user: &User, b: &Build) -> AppResult<()> {
    let chats: Vec<String> = sqlx::query_scalar("SELECT id FROM chats WHERE build_id = ?").bind(&b.id).fetch_all(&s.db).await?;
    for c in chats {
        for f in files::ids_for_chat(&s.db, &c).await? {
            let _ = tokio::fs::remove_file(files::path(&s.cfg.data_dir, &user.username, &f)).await;
        }
    }
    sqlx::query("DELETE FROM builds WHERE id = ?").bind(&b.id).execute(&s.db).await?;
    let _ = tokio::fs::remove_dir_all(builds::root(&s.cfg.data_dir, &user.username, &b.id)).await;
    Ok(())
}

pub async fn undo(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let b = builds::own(&s.db, &who.user.id, &id).await?;
    let _busy = builds::begin(&b.id)?;
    let done = if b.is_app() {
        worker::ask(&b, Op::Undo).await.map(drop)
    } else {
        builds::undo(&builds::site_dir(&s.cfg.data_dir, &who.user.username, &b.id), None).await
    };
    done.map_err(|e| AppError::bad("undo", e))?;
    if !b.is_app() {
        tokio::spawn(github_app::save_site(s.clone(), who.user.username.clone(), b.id.clone()));
    }
    Ok(Json(json!({ "ok": true })))
}

// ---------- Sharing with the family ----------

pub async fn share(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let b = builds::own(&s.db, &who.user.id, &id).await?;
    if b.is_app() {
        return Err(AppError::bad("app", "Apps are shared on GitHub."));
    }
    let kid = who.user.role == Role::Kid;
    if kid && crate::care::get(&s.db, &who.user.id).await.share == "off" {
        return Err(AppError::forbidden("Sharing is turned off for you. Ask a parent."));
    }
    let state = if kid && b.share_state.as_deref() != Some("shared") { "pending" } else { "shared" };
    sqlx::query("UPDATE builds SET share_state = ?, shared_at = COALESCE(shared_at, ?) WHERE id = ?").bind(state).bind(now()).bind(&b.id).execute(&s.db).await?;
    Ok(Json(json!({ "state": state })))
}

/// Stop sharing: the owner, or a grown-up. The page's address changes, so
/// one someone kept stops working.
pub async fn unshare(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let b = builds::any(&s.db, &id).await?;
    if b.user_id != who.user.id {
        who.require_grown_up()?;
        if b.share_state.is_none() {
            return Err(AppError::NotFound);
        }
    }
    sqlx::query("UPDATE builds SET share_state = NULL, shared_at = NULL, preview_key = ? WHERE id = ?").bind(random_token()).bind(&b.id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn approve(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    who.require_grown_up()?;
    let n = sqlx::query("UPDATE builds SET share_state = 'shared', shared_at = ? WHERE id = ? AND share_state = 'pending'").bind(now()).bind(&id).execute(&s.db).await?.rows_affected();
    if n == 0 {
        return Err(AppError::bad("not_pending", "That isn't waiting for a yes any more."));
    }
    store::audit(&s.db, Some(&who.user.id), "build.share_approved", Some(&id), None).await;
    Ok(Json(json!({ "ok": true })))
}

// ---------- Apps: what changed, and sending it for review ----------

async fn own_app(s: &AppState, who: &crate::auth::AuthUser, id: &str) -> AppResult<Build> {
    who.require_admin()?;
    let b = builds::own(&s.db, &who.user.id, id).await?;
    if b.is_app() { Ok(b) } else { Err(AppError::NotFound) }
}

pub async fn changes(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let b = own_app(&s, &who, &id).await?;
    Ok(Json(worker::ask(&b, Op::Changes).await.map_err(|e| AppError::bad("worker", e))?))
}

#[derive(Deserialize)]
pub struct Review {
    title: String,
}

/// The person pressed the button: push the branch and open the pull request.
pub async fn review(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(r): Json<Review>) -> AppResult<Json<Value>> {
    use base64::Engine;
    let b = own_app(&s, &who, &id).await?;
    let title: String = r.title.lines().next().unwrap_or("").trim().chars().take(120).collect();
    if title.is_empty() {
        return Err(AppError::bad("title", "Say what changed, in a few words."));
    }
    let _busy = builds::begin(&b.id)?;
    let v = worker::ask(&b, Op::Bundle).await.map_err(|e| AppError::bad("worker", e))?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(v.as_str().unwrap_or("")).map_err(|_| AppError::bad("worker", "The finished work couldn't be read."))?;
    let summary: Option<String> = sqlx::query_scalar(
        "SELECT m.content FROM messages m JOIN chats c ON c.id = m.chat_id WHERE c.build_id = ? AND m.role = 'assistant' ORDER BY m.created_at DESC, m.id DESC LIMIT 1",
    )
    .bind(&b.id)
    .fetch_optional(&s.db)
    .await?;
    let body = format!("{}\n\nMade with Quill.", summary.unwrap_or_default().trim());
    let n = github_app::send_for_review(&s, &who.user.username, &b, &title, &body, &bytes).await.map_err(|e| AppError::bad("github", e))?;
    sqlx::query("UPDATE builds SET pr_number = ?, saved_at = ? WHERE id = ?").bind(n).bind(now()).bind(&b.id).execute(&s.db).await?;
    store::audit(&s.db, Some(&who.user.id), "build.review", b.repo.as_deref(), Some(&format!("#{n} {title}"))).await;
    Ok(Json(json!({ "number": n })))
}

/// The last change was merged (or closed): start the next from the newest code.
pub async fn again(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let b = own_app(&s, &who, &id).await?;
    let _busy = builds::begin(&b.id)?;
    let up = |e: String| AppError::bad("github", e);
    if b.pr_number.is_none() || github_app::review_state(&s, &b).await.map_err(up)? == "open" {
        return Err(AppError::bad("open", "The last change is still waiting for review."));
    }
    let n = b.work_branch.as_deref().and_then(|w| w.rsplit('-').next()).and_then(|n| n.parse::<usize>().ok()).unwrap_or(1);
    worker::ask(&b, Op::Reset).await.map_err(|e| AppError::bad("worker", e))?;
    sqlx::query("UPDATE builds SET pr_number = NULL, work_branch = ? WHERE id = ?").bind(work_branch(&b.id, n + 1)).bind(&b.id).execute(&s.db).await?;
    github_app::fetch(&s, &who.user.username, &builds::any(&s.db, &b.id).await?).await.map_err(up)?;
    Ok(Json(json!({ "ok": true })))
}

// ---------- The preview ----------

/// The page can only load its own files. Its origin is opaque (the sandbox),
/// so it can't see Quill's pages or cookies, and 'self' wouldn't mean this
/// folder: the address is spelled out instead.
fn preview_csp(host: &str, key: &str) -> Option<String> {
    if host.is_empty() || !host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']')) {
        return None;
    }
    let here = format!("http://{host}/preview/{key}/ https://{host}/preview/{key}/");
    Some(format!(
        "default-src 'none'; script-src {here} 'unsafe-inline'; style-src {here} 'unsafe-inline'; img-src {here} data: blob:; \
         font-src {here} data:; media-src {here} data: blob:; connect-src {here}; form-action 'none'; base-uri 'none'; sandbox allow-scripts allow-modals"
    ))
}

/// Sandboxed pages have no storage, and just touching localStorage throws.
/// Give them one that lasts until the page is closed, so games still run.
const STORAGE: &str = "<script>for(const k of['localStorage','sessionStorage']){try{window[k]}catch{const m=new Map;Object.defineProperty(window,k,{value:{getItem:a=>m.has(String(a))?m.get(String(a)):null,setItem:(a,b)=>void m.set(String(a),String(b)),removeItem:a=>void m.delete(String(a)),clear:()=>m.clear(),key:i=>[...m.keys()][i]??null,get length(){return m.size}}})}}</script>";

fn with_storage(html: &str) -> String {
    let start = html.trim_start();
    let doctype = start.get(..9).is_some_and(|d| d.eq_ignore_ascii_case("<!doctype"));
    let at = if doctype { start.find('>').map_or(0, |i| i + 1) } else { 0 };
    format!("{}{STORAGE}{}", &start[..at], &start[at..])
}

fn mime(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        _ => "text/plain; charset=utf-8",
    }
}

const NOTHING: &str = "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><body style='font:17px system-ui;color:#6b6b66;display:grid;place-items:center;height:90vh;margin:0;text-align:center'><p>There's no page here yet.";

pub async fn preview_root(Path(key): Path<String>) -> Redirect {
    // Links on the page are relative, so its address has to end in a slash.
    let key: String = key.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    Redirect::to(&format!("/preview/{key}/"))
}

pub async fn preview_index(s: State<AppState>, headers: HeaderMap, Path(key): Path<String>) -> AppResult<Response> {
    preview(s, headers, Path((key, String::new()))).await
}

/// One file of a site. The long key in the address is the permission: the
/// sandboxed page's own requests carry no cookies to check.
pub async fn preview(State(s): State<AppState>, headers: HeaderMap, Path((key, path)): Path<(String, String)>) -> AppResult<Response> {
    let row: Option<(String, String)> = sqlx::query_as("SELECT b.id, u.username FROM builds b JOIN users u ON u.id = b.user_id WHERE b.preview_key = ? AND b.kind = 'site'")
        .bind(&key)
        .fetch_optional(&s.db)
        .await?;
    let (id, username) = row.ok_or(AppError::NotFound)?;
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    let csp = preview_csp(host, &key).ok_or(AppError::NotFound)?;
    let dir = builds::site_dir(&s.cfg.data_dir, &username, &id);
    let rel = if path.is_empty() || path.ends_with('/') { format!("{path}index.html") } else { path };
    let found = builds::inside(&dir, &rel).filter(|p| p.is_file());
    let (status, kind, body) = match found {
        Some(p) => {
            let bytes = tokio::fs::read(&p).await.map_err(anyhow::Error::from)?;
            let kind = mime(&p);
            let body = if kind.starts_with("text/html") { with_storage(&String::from_utf8_lossy(&bytes)).into_bytes() } else { bytes };
            (StatusCode::OK, kind, body)
        }
        None => (StatusCode::NOT_FOUND, "text/html; charset=utf-8", NOTHING.as_bytes().to_vec()),
    };
    Ok((
        status,
        [
            (header::CONTENT_TYPE, kind),
            (header::CONTENT_SECURITY_POLICY, csp.as_str()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::X_FRAME_OPTIONS, "SAMEORIGIN"),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CACHE_CONTROL, "private, no-cache"),
            // Module scripts and fetch() of the site's own files come from an opaque origin.
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        ],
        body,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_preview_is_locked_to_its_own_files() {
        let csp = preview_csp("quill.home:8787", "abc").unwrap();
        assert!(csp.contains("connect-src http://quill.home:8787/preview/abc/"));
        assert!(csp.contains("sandbox allow-scripts allow-modals") && !csp.contains("allow-same-origin"));
        assert!(preview_csp("evil; script-src *", "abc").is_none());
    }

    #[test]
    fn storage_goes_after_the_doctype() {
        assert!(with_storage("\n<!DOCTYPE html><p>hi").starts_with("<!DOCTYPE html><script>"));
        assert!(with_storage("<p>é").ends_with("<p>é"));
        assert!(with_storage("ééééé").ends_with("ééééé"));
    }
}
