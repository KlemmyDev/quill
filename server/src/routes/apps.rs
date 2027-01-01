//! Lets one app on the home network, such as Command Centre, ask the home
//! model about a few pictures. It has its own key, which can do nothing else:
//! it can't read chats, use connectors or reach a cloud model.

use std::time::Duration;

use axum::{
    extract::State,
    http::{header, HeaderMap},
    Json,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    auth::ReadyUser,
    error::{AppError, AppResult},
    llm::{self, ChatMessage},
    slots::Holder,
    state::AppState,
    store,
    util::{now, random_token, sha256_hex},
};

const SETTING: &str = "app_key";
const MAX_PICTURES: usize = 4;
const MAX_WORDS: usize = 8000;
/// Room for four pictures of a few megabytes each, as base64.
pub const MAX_BODY: usize = 24 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct Saved {
    /// Only a scrambled copy of the key is kept.
    hash: String,
    made: i64,
}

async fn saved(s: &AppState) -> AppResult<Option<Saved>> {
    Ok(store::get_setting(&s.db, SETTING).await?.and_then(|j| serde_json::from_str(&j).ok()))
}

pub async fn key(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_admin()?;
    Ok(Json(json!({ "made": saved(&s).await?.map(|k| k.made) })))
}

/// Makes a new key, which replaces the old one. It's only shown this once.
pub async fn make_key(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_admin()?;
    let key = format!("quill_app_{}", random_token());
    let k = Saved { hash: sha256_hex(&key), made: now() };
    store::set_setting(&s.db, SETTING, &serde_json::to_string(&k).map_err(anyhow::Error::from)?).await?;
    store::audit(&s.db, Some(&who.user.id), "app_key.make", None, None).await;
    Ok(Json(json!({ "key": key, "made": k.made })))
}

pub async fn drop_key(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_admin()?;
    store::set_setting(&s.db, SETTING, "").await?;
    store::audit(&s.db, Some(&who.user.id), "app_key.drop", None, None).await;
    Ok(Json(json!({ "made": null })))
}

/// Hashes are compared, so how long it takes says nothing about the key.
fn right_key(headers: &HeaderMap, hash: &str) -> bool {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .is_some_and(|k| !hash.is_empty() && sha256_hex(k.trim()) == hash)
}

#[derive(Deserialize)]
pub struct Ask {
    #[serde(default)]
    system: String,
    prompt: String,
    /// Base64, without the `data:` part.
    #[serde(default)]
    pictures: Vec<String>,
    #[serde(default)]
    max_chars: Option<usize>,
}

pub async fn ask(State(s): State<AppState>, headers: HeaderMap, Json(b): Json<Ask>) -> AppResult<Json<Value>> {
    if !saved(&s).await?.is_some_and(|k| right_key(&headers, &k.hash)) {
        return Err(AppError::Unauthorized);
    }
    if b.prompt.trim().is_empty() || b.prompt.len() + b.system.len() > MAX_WORDS || b.pictures.len() > MAX_PICTURES {
        return Err(AppError::bad("bad_ask", "Send a short question and at most four pictures."));
    }
    let m = store::model_settings(&s.db, &s.cfg).await?;
    if !crate::providers::is_local(&m.base_url) {
        return Err(AppError::bad("not_home", "Quill's own model isn't on the home network, so it wasn't asked."));
    }
    // Family chats come first: an app is told to try later rather than queue.
    let Some(_slot) = s.slots.try_acquire_as(Holder::quill("A question from Command Centre")) else {
        return Err(AppError::Conflict("busy", "Quill is busy with other chats.".into()));
    };
    if !b.pictures.is_empty() && llm::sees_pictures(&s.http, &m.base_url, &m.api_key, &m.model).await == Some(false) {
        return Err(AppError::bad("no_vision", "Quill's model can't see pictures. Load it with its --mmproj file."));
    }
    let pictures = b.pictures;
    let images = tokio::task::spawn_blocking(move || {
        pictures
            .iter()
            .map(|p| {
                let bytes = base64::engine::general_purpose::STANDARD.decode(p).map_err(|_| "Quill couldn't open this picture.".to_string())?;
                let p = crate::files::prepare_picture(&bytes)?;
                Ok(llm::Image { url: crate::files::data_url(p.mime, &p.bytes), tokens: crate::files::picture_tokens(Some(p.width.into()), Some(p.height.into())) })
            })
            .collect::<Result<Vec<_>, String>>()
    })
    .await
    .map_err(anyhow::Error::from)?
    .map_err(|e| AppError::bad("bad_picture", e))?;
    let mut asked = ChatMessage::new("user", b.prompt);
    asked.images = images;
    let mut msgs = vec![];
    if !b.system.trim().is_empty() {
        msgs.push(ChatMessage::new("system", b.system));
    }
    msgs.push(asked);
    let most = b.max_chars.unwrap_or(1000).clamp(50, 4000);
    let text = tokio::time::timeout(Duration::from_secs(150), llm::complete(&s.http, &m.base_url, &m.api_key, &m.model, msgs, most))
        .await
        .map_err(|_| AppError::Upstream("The model took too long.".into()))??;
    Ok(Json(json!({ "text": text })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_right_key_gets_in() {
        let with = |v: &str| {
            let mut h = HeaderMap::new();
            h.insert(header::AUTHORIZATION, v.parse().unwrap());
            h
        };
        let hash = sha256_hex("quill_app_x");
        assert!(right_key(&with("Bearer quill_app_x"), &hash));
        assert!(!right_key(&with("Bearer quill_app_y"), &hash));
        assert!(!right_key(&with("quill_app_x"), &hash));
        assert!(!right_key(&HeaderMap::new(), &hash));
        assert!(!right_key(&with("Bearer "), ""), "no key made yet");
    }
}
