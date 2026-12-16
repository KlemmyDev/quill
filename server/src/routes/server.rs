//! Admins: the home server page. How to reach Quill, storage, backups and
//! moving files, and recent activity. Plus restoring a moving file during
//! setup, before any account exists.

use axum::{
    body::Body,
    extract::{Path, State},
    http::{header, HeaderMap},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::{
    auth::ReadyUser,
    backup,
    error::{AppError, AppResult},
    state::AppState,
    store,
    util::{now, started},
};

#[derive(Serialize)]
pub struct Person {
    name: String,
    color: String,
    role: store::Role,
    bytes: u64,
    chats: i64,
    artifacts: i64,
    projects: i64,
}

#[derive(Serialize)]
pub struct ServerView {
    /// What the admin set as the address people open, if anything.
    public_url: Option<String>,
    /// The address this page was opened on (from the request).
    seen_url: String,
    /// The request arrived over HTTPS (directly or via nginx).
    https: bool,
    cookie_secure: bool,
    data_dir: String,
    started: i64,
    version: String,
    disk: Option<(u64, u64)>,
    db_bytes: u64,
    people: Vec<Person>,
    plan: backup::Plan,
    last: Option<backup::Last>,
    backups: Vec<backup::Saved>,
    running: bool,
}

fn seen(headers: &HeaderMap) -> (String, bool) {
    let h = |k: &str| headers.get(k).and_then(|v| v.to_str().ok()).map(str::to_string);
    let proto = h("x-forwarded-proto").unwrap_or_else(|| "http".into());
    let host = h("x-forwarded-host").or_else(|| h("host")).unwrap_or_else(|| "quill.local".into());
    let https = proto.eq_ignore_ascii_case("https");
    (format!("{}://{}", if https { "https" } else { "http" }, host), https)
}

pub async fn view(State(s): State<AppState>, ReadyUser(who): ReadyUser, headers: HeaderMap) -> AppResult<Json<ServerView>> {
    who.require_admin()?;
    let (seen_url, https) = seen(&headers);
    let data = s.cfg.data_dir.clone();
    let users = store::list_users(&s.db).await?;
    let mut people = vec![];
    for u in users {
        let dir = data.join("users").join(&u.username);
        let bytes = tokio::task::spawn_blocking({
            let dir = dir.clone();
            move || backup::folder_bytes(&dir)
        })
        .await
        .unwrap_or(0);
        let count = |sql: &'static str| {
            let db = s.db.clone();
            let id = u.id.clone();
            async move { sqlx::query_scalar::<_, i64>(sql).bind(id).fetch_one(&db).await.unwrap_or(0) }
        };
        people.push(Person {
            chats: count("SELECT COUNT(*) FROM chats WHERE user_id = ?").await,
            artifacts: count("SELECT COUNT(*) FROM artifacts WHERE user_id = ?").await,
            projects: count("SELECT COUNT(*) FROM code_projects WHERE user_id = ?").await,
            name: u.display_name,
            color: u.color,
            role: u.role,
            bytes,
        });
    }
    people.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    let db_bytes = ["quill.db", "quill.db-wal"].iter().filter_map(|f| std::fs::metadata(data.join(f)).ok()).map(|m| m.len()).sum();
    Ok(Json(ServerView {
        public_url: store::get_setting(&s.db, "public_url").await?.filter(|v| !v.is_empty()),
        seen_url,
        https,
        cookie_secure: s.cfg.cookie_secure,
        data_dir: data.display().to_string(),
        started: started(),
        version: env!("CARGO_PKG_VERSION").into(),
        disk: backup::disk(&data).await,
        db_bytes,
        people,
        plan: backup::plan(&s.db).await,
        last: backup::last(&s.db).await,
        backups: backup::list(&data),
        running: backup::running(),
    }))
}

#[derive(Deserialize)]
pub struct Address {
    public_url: String,
}

pub async fn set_address(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<Address>) -> AppResult<Json<serde_json::Value>> {
    who.require_admin()?;
    let url = b.public_url.trim().trim_end_matches('/').to_string();
    if !url.is_empty() && !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(AppError::bad("bad_url", "Start the address with https:// or http://"));
    }
    if url.len() > 200 || url.contains(char::is_whitespace) {
        return Err(AppError::bad("bad_url", "That doesn't look like an address."));
    }
    store::set_setting(&s.db, "public_url", &url).await?;
    store::audit(&s.db, Some(&who.user.id), "server.address", None, Some(&url)).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn set_plan(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(p): Json<backup::Plan>) -> AppResult<Json<backup::Plan>> {
    who.require_admin()?;
    if p.hour > 23 || !(1..=60).contains(&p.keep) {
        return Err(AppError::bad("bad_plan", "Pick an hour from 0 to 23 and keep 1 to 60 backups."));
    }
    backup::save_plan(&s.db, &p).await?;
    store::audit(&s.db, Some(&who.user.id), "backup.plan", None, Some(&format!("on={} hour={} keep={}", p.on, p.hour, p.keep))).await;
    Ok(Json(p))
}

pub async fn backup_now(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<serde_json::Value>> {
    who.require_admin()?;
    let name = backup::run(&s.db, &s.cfg.data_dir).await.map_err(|e| AppError::bad("backup_failed", e))?;
    store::audit(&s.db, Some(&who.user.id), "backup.run", None, Some(&name)).await;
    Ok(Json(serde_json::json!({ "name": name })))
}

pub async fn download(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(name): Path<String>) -> AppResult<Response> {
    who.require_admin()?;
    if !backup::valid_name(&name) {
        return Err(AppError::NotFound);
    }
    let path = backup::dir(&s.cfg.data_dir).join(&name);
    let file = tokio::fs::File::open(&path).await.map_err(|_| AppError::NotFound)?;
    let len = file.metadata().await.map(|m| m.len()).unwrap_or(0);
    store::audit(&s.db, Some(&who.user.id), "backup.download", None, Some(&name)).await;
    let body = Body::from_stream(tokio_util_stream(file));
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip".to_string()),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}\"")),
            (header::CONTENT_LENGTH, len.to_string()),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        body,
    )
        .into_response())
}

/// A file as a stream of chunks, without pulling in tokio-util.
pub(crate) fn tokio_util_stream(mut file: tokio::fs::File) -> impl futures_util::Stream<Item = std::io::Result<bytes::Bytes>> {
    use tokio::io::AsyncReadExt;
    async_stream_lite(move |tx| async move {
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            match file.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => {
                    if tx.send(Ok(bytes::Bytes::copy_from_slice(&buf[..n]))).await.is_err() {
                        break;
                    }
                }
                Err(e) => {
                    let _ = tx.send(Err(e)).await;
                    break;
                }
            }
        }
    })
}

fn async_stream_lite<F, Fut>(f: F) -> tokio_stream::wrappers::ReceiverStream<std::io::Result<bytes::Bytes>>
where
    F: FnOnce(tokio::sync::mpsc::Sender<std::io::Result<bytes::Bytes>>) -> Fut,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let (tx, rx) = tokio::sync::mpsc::channel(4);
    tokio::spawn(f(tx));
    tokio_stream::wrappers::ReceiverStream::new(rx)
}

pub async fn remove(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(name): Path<String>) -> AppResult<Json<serde_json::Value>> {
    who.require_admin()?;
    if !backup::valid_name(&name) {
        return Err(AppError::NotFound);
    }
    tokio::fs::remove_file(backup::dir(&s.cfg.data_dir).join(&name)).await.map_err(|_| AppError::NotFound)?;
    store::audit(&s.db, Some(&who.user.id), "backup.remove", None, Some(&name)).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Serialize)]
pub struct Activity {
    at: i64,
    who: Option<String>,
    color: Option<String>,
    action: String,
    detail: Option<String>,
}

pub async fn activity(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Vec<Activity>>> {
    who.require_admin()?;
    let rows: Vec<(i64, Option<String>, Option<String>, String, Option<String>)> = sqlx::query_as(
        "SELECT a.at, u.display_name, u.color, a.action, a.detail FROM audit_log a \
         LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 60",
    )
    .fetch_all(&s.db)
    .await?;
    Ok(Json(rows.into_iter().map(|(at, who, color, action, detail)| Activity { at, who, color, action, detail }).collect()))
}

/// The largest moving file Quill accepts during setup.
const MAX_RESTORE: u64 = 50 * 1024 * 1024 * 1024;

/// During setup only (no accounts yet): take a moving file, check it, and
/// restart Quill so it's unpacked before the database opens.
pub async fn setup_restore(State(s): State<AppState>, body: Body) -> AppResult<Json<serde_json::Value>> {
    if store::count_users(&s.db).await? > 0 {
        return Err(AppError::Conflict("already_set_up", "Quill already has accounts. Restore from the command line instead.".into()));
    }
    let data = s.cfg.data_dir.clone();
    let part = backup::upload_path(&data);
    let mut out = tokio::fs::File::create(&part).await.map_err(|e| AppError::bad("restore", format!("Couldn't save the file: {e}")))?;
    let mut stream = body.into_data_stream();
    let mut total: u64 = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| AppError::bad("restore", "The upload stopped part way. Try again."))?;
        total += chunk.len() as u64;
        if total > MAX_RESTORE {
            let _ = tokio::fs::remove_file(&part).await;
            return Err(AppError::bad("restore", "That file is too big."));
        }
        out.write_all(&chunk).await.map_err(|e| AppError::bad("restore", format!("Couldn't save the file: {e}")))?;
    }
    out.flush().await.ok();
    drop(out);
    let check = tokio::task::spawn_blocking({
        let part = part.clone();
        move || backup::file_looks_like_backup(&part)
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()));
    if let Err(e) = check {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(AppError::bad("restore", e));
    }
    backup::stage_uploaded(&data).map_err(|e| AppError::bad("restore", format!("Couldn't save the file: {e}")))?;
    tracing::info!("moving file staged ({total} bytes); restarting to restore it");
    // Exit with an error so systemd (Restart=on-failure) starts Quill again,
    // which unpacks the file before opening the database.
    tokio::spawn(async {
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        std::process::exit(75);
    });
    Ok(Json(serde_json::json!({ "ok": true, "at": now() })))
}
