use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;

use crate::{
    auth::ReadyUser,
    error::{AppError, AppResult},
    files::{self, Attachment, StoredFile},
    state::AppState,
    util::{new_id, now},
};

#[derive(Deserialize)]
pub struct UploadQuery {
    name: String,
}

/// Upload one file (the raw bytes as the body, its name in `?name=`).
/// Quill reads its text straight away, so problems show before sending.
pub async fn upload(State(s): State<AppState>, ReadyUser(who): ReadyUser, Query(q): Query<UploadQuery>, body: Bytes) -> AppResult<Json<Attachment>> {
    if body.is_empty() {
        return Err(AppError::bad("empty", "That file is empty."));
    }
    if body.len() > files::MAX_BYTES {
        return Err(AppError::bad("too_big", "That file is too big. Quill takes files up to 25 MB."));
    }
    let name = files::clean_name(&q.name);
    let kind = files::kind_of(&name, &body).map_err(|m| AppError::bad("unsupported", m))?;
    let mime = files::mime_for(&kind, &name).to_string();
    let bytes = body.to_vec();
    let (text, pages) = tokio::task::spawn_blocking(move || files::extract(&kind, &bytes))
        .await
        .map_err(anyhow::Error::from)?
        .map_err(|m| AppError::bad("unreadable", m))?;

    let f = StoredFile { id: new_id(), user_id: who.user.id.clone(), chat_id: None, name, mime, size: body.len() as i64, pages, text, created_at: now() };
    let path = files::path(&s.cfg.data_dir, &who.user.username, &f.id);
    if let Some(dir) = path.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(anyhow::Error::from)?;
    }
    tokio::fs::write(&path, &body).await.map_err(anyhow::Error::from)?;
    files::insert(&s.db, &f).await?;
    Ok(Json((&f).into()))
}

/// Download one of your own files.
pub async fn download(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Response> {
    let f = files::own_file(&s.db, &who.user.id, &id).await?;
    let bytes = tokio::fs::read(files::path(&s.cfg.data_dir, &who.user.username, &f.id)).await.map_err(|_| AppError::NotFound)?;
    let disposition = format!("attachment; filename=\"{}\"", f.name.replace(['"', '\\'], "_"));
    Ok((
        [(header::CONTENT_TYPE, f.mime), (header::CONTENT_DISPOSITION, disposition), (header::X_CONTENT_TYPE_OPTIONS, "nosniff".into())],
        bytes,
    )
        .into_response())
}
