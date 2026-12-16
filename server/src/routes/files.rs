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
    llm,
    state::AppState,
    store::{self, Role},
    util::{new_id, now},
};

#[derive(Deserialize)]
pub struct UploadQuery {
    name: String,
    /// The chat's model ("<api id>:<model id>"), when it isn't the home server.
    model: Option<String>,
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
    let id = new_id();
    let path = files::path(&s.cfg.data_dir, &who.user.username, &id);
    if let Some(dir) = path.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(anyhow::Error::from)?;
    }

    let f = if kind == files::Kind::Picture {
        // Say so now, not after sending, when the model is known not to see.
        let other = match q.model.as_deref().map(str::trim).filter(|m| !m.is_empty()) {
            Some(r) => crate::providers::resolve(&s.db, &s.http, r, "upload").await,
            None => None,
        };
        if let Some(t) = &other {
            if t.info.vision == Some(false) {
                let label = t.model_name.clone().unwrap_or_else(|| t.endpoint.model.clone());
                return Err(AppError::bad("no_vision", format!("{label} can't look at pictures. Pick a model that can in the message box, then add the picture again.")));
            }
        } else {
            let model = store::model_settings(&s.db, &s.cfg).await?;
            if llm::sees_pictures(&s.http, &model.base_url, &model.api_key, &model.model).await == Some(false) {
                let msg = if who.user.role == Role::Admin {
                    "The model can't look at pictures. Load a vision model with its --mmproj file (see Settings → Model and server)."
                } else {
                    "Quill's model can't look at pictures yet. Ask whoever looks after Quill to add one that can."
                };
                return Err(AppError::bad("no_vision", msg));
            }
        }
        let bytes = body.to_vec();
        let pic = tokio::task::spawn_blocking(move || files::prepare_picture(&bytes))
            .await
            .map_err(anyhow::Error::from)?
            .map_err(|m| AppError::bad("unreadable", m))?;
        tokio::fs::write(&path, &pic.bytes).await.map_err(anyhow::Error::from)?;
        StoredFile {
            id, user_id: who.user.id.clone(), chat_id: None, name, mime: pic.mime.into(), size: pic.bytes.len() as i64, pages: None, text: String::new(),
            created_at: now(), width: Some(pic.width.into()), height: Some(pic.height.into()),
        }
    } else {
        let mime = files::mime_for(&kind, &name).to_string();
        let bytes = body.to_vec();
        let (text, pages) = tokio::task::spawn_blocking(move || files::extract(&kind, &bytes))
            .await
            .map_err(anyhow::Error::from)?
            .map_err(|m| AppError::bad("unreadable", m))?;
        tokio::fs::write(&path, &body).await.map_err(anyhow::Error::from)?;
        StoredFile { id, user_id: who.user.id.clone(), chat_id: None, name, mime, size: body.len() as i64, pages, text, created_at: now(), width: None, height: None }
    };
    files::insert(&s.db, &f).await?;
    Ok(Json((&f).into()))
}

/// Download one of your own files, or one in the chat of a kid you look
/// after (parents read kids' chats, pictures included). Pictures open in
/// the browser; other files download.
pub async fn download(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Response> {
    let f = files::by_id(&s.db, &id).await.map_err(|_| AppError::NotFound)?;
    let owner = if f.user_id == who.user.id {
        who.user.clone()
    } else {
        let owner = store::user_by_id(&s.db, &f.user_id).await.map_err(|_| AppError::NotFound)?;
        if owner.role != Role::Kid || !who.can_manage(&owner) || f.chat_id.is_none() {
            return Err(AppError::NotFound);
        }
        owner
    };
    let bytes = tokio::fs::read(files::path(&s.cfg.data_dir, &owner.username, &f.id)).await.map_err(|_| AppError::NotFound)?;
    let how = if f.is_picture() { "inline" } else { "attachment" };
    let disposition = format!("{how}; filename=\"{}\"", f.name.replace(['"', '\\'], "_"));
    Ok((
        [
            (header::CONTENT_TYPE, f.mime),
            (header::CONTENT_DISPOSITION, disposition),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".into()),
            // A file never changes once uploaded.
            (header::CACHE_CONTROL, "private, max-age=31536000, immutable".into()),
        ],
        bytes,
    )
        .into_response())
}
