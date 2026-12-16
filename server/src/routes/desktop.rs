//! The desktop app, offered for download from the home Quill. An admin
//! uploads each new build (the .dmg for Macs, the .exe for Windows) in
//! Settings → Desktop app; anyone on the network can download it, and the
//! app itself checks here for a newer version.

use axum::{
    body::Body,
    extract::{Path, State},
    http::{header, HeaderMap},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;

use crate::{
    auth::ReadyUser,
    error::{AppError, AppResult},
    state::AppState,
    store,
};

const MAX_BYTES: u64 = 800 * 1024 * 1024;

fn dir(s: &AppState) -> std::path::PathBuf {
    s.cfg.data_dir.join("desktop")
}

/// "Quill-0.2.0-arm64.dmg" → ("mac", "0.2.0"); "Quill Setup 0.2.0.exe" → ("windows", "0.2.0").
fn parse(name: &str) -> Option<(&'static str, String)> {
    let ok = !name.is_empty() && name.len() < 120 && name.chars().all(|c| c.is_ascii_alphanumeric() || " ._-".contains(c)) && !name.starts_with('.');
    if !ok {
        return None;
    }
    let lower = name.to_ascii_lowercase();
    let platform = if lower.ends_with(".dmg") {
        "mac"
    } else if lower.ends_with(".exe") {
        "windows"
    } else {
        return None;
    };
    let re = regex::Regex::new(r"(\d+)\.(\d+)\.(\d+)").ok()?;
    let v = re.find(name)?.as_str().to_string();
    Some((platform, v))
}

fn listing(s: &AppState) -> Value {
    let mut out = json!({ "mac": null, "windows": null });
    let Ok(rd) = std::fs::read_dir(dir(s)) else { return out };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if let Some((platform, version)) = parse(&name) {
            let size = e.metadata().map(|m| m.len()).unwrap_or(0);
            out[platform] = json!({ "version": version, "file": name, "size": size, "url": format!("/api/desktop/download/{name}") });
        }
    }
    out
}

/// What's on offer. Public: the app asks before anyone signs in.
pub async fn info(State(s): State<AppState>) -> Json<Value> {
    Json(listing(&s))
}

/// The file itself. Public, like the page that links to it.
pub async fn download(State(s): State<AppState>, Path(name): Path<String>) -> AppResult<Response> {
    if parse(&name).is_none() {
        return Err(AppError::NotFound);
    }
    let path = dir(&s).join(&name);
    let file = tokio::fs::File::open(&path).await.map_err(|_| AppError::NotFound)?;
    let len = file.metadata().await.map(|m| m.len()).unwrap_or(0);
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}\"")),
            (header::CONTENT_LENGTH, len.to_string()),
        ],
        Body::from_stream(super::server::tokio_util_stream(file)),
    )
        .into_response())
}

/// An admin uploads a new build; it replaces the old one for that platform.
pub async fn upload(State(s): State<AppState>, ReadyUser(who): ReadyUser, headers: HeaderMap, body: Body) -> AppResult<Json<Value>> {
    who.require_admin()?;
    let name = headers.get("x-filename").and_then(|v| v.to_str().ok()).map(|n| n.rsplit(['/', '\\']).next().unwrap_or(n).to_string()).unwrap_or_default();
    let Some((platform, version)) = parse(&name) else {
        return Err(AppError::bad("desktop", "Upload the .dmg (Mac) or .exe (Windows) from desktop/release, with its version in the name."));
    };
    let d = dir(&s);
    tokio::fs::create_dir_all(&d).await.map_err(|e| AppError::bad("desktop", format!("Couldn't save it: {e}")))?;
    let part = d.join(".upload.part");
    let mut out = tokio::fs::File::create(&part).await.map_err(|e| AppError::bad("desktop", format!("Couldn't save it: {e}")))?;
    let mut stream = body.into_data_stream();
    let mut total = 0u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| AppError::bad("desktop", "The upload stopped part way. Try again."))?;
        total += chunk.len() as u64;
        if total > MAX_BYTES {
            let _ = tokio::fs::remove_file(&part).await;
            return Err(AppError::bad("desktop", "That file is too big."));
        }
        out.write_all(&chunk).await.map_err(|e| AppError::bad("desktop", format!("Couldn't save it: {e}")))?;
    }
    out.flush().await.ok();
    drop(out);
    if total < 1024 * 1024 {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(AppError::bad("desktop", "That file is too small to be the app."));
    }
    // Replace the old build for this platform.
    if let Ok(mut rd) = tokio::fs::read_dir(&d).await {
        while let Ok(Some(e)) = rd.next_entry().await {
            let n = e.file_name().to_string_lossy().to_string();
            if parse(&n).is_some_and(|(p, _)| p == platform) {
                let _ = tokio::fs::remove_file(e.path()).await;
            }
        }
    }
    tokio::fs::rename(&part, d.join(&name)).await.map_err(|e| AppError::bad("desktop", format!("Couldn't save it: {e}")))?;
    store::audit(&s.db, Some(&who.user.id), "desktop.upload", None, Some(&name)).await;
    Ok(Json(json!({ "platform": platform, "version": version, "file": name })))
}

#[cfg(test)]
mod tests {
    #[test]
    fn names() {
        assert_eq!(super::parse("Quill-0.2.0-arm64.dmg"), Some(("mac", "0.2.0".into())));
        assert_eq!(super::parse("Quill Setup 1.10.3.exe"), Some(("windows", "1.10.3".into())));
        assert_eq!(super::parse("../Quill-0.2.0.dmg"), None);
        assert_eq!(super::parse("Quill.dmg"), None);
        assert_eq!(super::parse("Quill-0.2.0.zip"), None);
    }
}
