//! Lets one app on the home network, such as Command Centre, ask a model
//! about a few pictures. It has its own key, which can do nothing else: it
//! can't read chats or use connectors. The app picks the model, but cloud
//! models are only offered once an admin allows them here.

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
    providers,
    slots::Holder,
    state::AppState,
    store,
    util::{now, random_token, sha256_hex},
};

const SETTING: &str = "app_key";
const MAX_PICTURES: usize = 4;
const MAX_WORDS: usize = 8000;
/// Under the 90 seconds many reverse proxies wait, so the app gets the reason.
const LONGEST: Duration = Duration::from_secs(80);
const HOME: &str = "home";
/// Stands in for a chat id, which APIs such as OpenCode want.
const SESSION: &str = "command-centre";
/// Tokens four pictures and a question can take, at most.
const ROOM: i64 = 12_000;
/// Room for four pictures of a few megabytes each, as base64.
pub const MAX_BODY: usize = 24 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct Saved {
    /// Only a scrambled copy of the key is kept.
    hash: String,
    made: i64,
    /// Cloud models may be asked too.
    #[serde(default)]
    cloud: bool,
    /// Who allowed that: what the app uses counts as theirs.
    #[serde(default)]
    by: String,
}

async fn keep(s: &AppState, k: &Saved) -> AppResult<()> {
    store::set_setting(&s.db, SETTING, &serde_json::to_string(k).map_err(anyhow::Error::from)?).await?;
    Ok(())
}

async fn saved(s: &AppState) -> AppResult<Option<Saved>> {
    Ok(store::get_setting(&s.db, SETTING).await?.and_then(|j| serde_json::from_str(&j).ok()))
}

pub async fn key(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_admin()?;
    let k = saved(&s).await?;
    Ok(Json(json!({ "made": k.as_ref().map(|k| k.made), "cloud": k.is_some_and(|k| k.cloud) })))
}

/// Makes a new key, which replaces the old one. It's only shown this once.
pub async fn make_key(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_admin()?;
    let key = format!("quill_app_{}", random_token());
    let old = saved(&s).await?;
    let k = Saved { hash: sha256_hex(&key), made: now(), cloud: old.as_ref().is_some_and(|o| o.cloud), by: old.map(|o| o.by).unwrap_or_default() };
    keep(&s, &k).await?;
    store::audit(&s.db, Some(&who.user.id), "app_key.make", None, None).await;
    Ok(Json(json!({ "key": key, "made": k.made })))
}

pub async fn drop_key(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_admin()?;
    store::set_setting(&s.db, SETTING, "").await?;
    store::audit(&s.db, Some(&who.user.id), "app_key.drop", None, None).await;
    Ok(Json(json!({ "made": null })))
}

#[derive(Deserialize)]
pub struct Change {
    cloud: bool,
}

pub async fn change_key(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<Change>) -> AppResult<Json<Value>> {
    who.require_admin()?;
    let Some(mut k) = saved(&s).await? else {
        return Err(AppError::bad("no_key", "Make a key first."));
    };
    (k.cloud, k.by) = (b.cloud, who.user.id.clone());
    keep(&s, &k).await?;
    store::audit(&s.db, Some(&who.user.id), if b.cloud { "app_key.cloud_on" } else { "app_key.cloud_off" }, None, None).await;
    Ok(Json(json!({ "made": k.made, "cloud": k.cloud })))
}

async fn allowed(s: &AppState, headers: &HeaderMap) -> AppResult<Saved> {
    saved(s).await?.filter(|k| right_key(headers, &k.hash)).ok_or(AppError::Unauthorized)
}

/// The models the app may choose from: the home one, and any from other
/// APIs that can see pictures, or might (`sees` is null when the API doesn't say). Cloud ones are left out until they're allowed.
pub async fn models(State(s): State<AppState>, headers: HeaderMap) -> AppResult<Json<Value>> {
    let k = allowed(&s, &headers).await?;
    let m = store::model_settings(&s.db, &s.cfg).await?;
    let mut list = vec![];
    if providers::is_local(&m.base_url) {
        let up = llm::probe(&s.http, &m.base_url, &m.api_key).await.reachable;
        list.push(json!({ "id": HOME, "name": "Home model", "from": null, "cloud": false, "ready": up }));
    }
    for p in providers::list(&s.db).await? {
        let v = p.view();
        if !v.local && !k.cloud {
            continue;
        }
        for id in &v.models {
            let i = v.model_info.get(id).cloned().unwrap_or_default();
            if i.vision != Some(false) {
                list.push(json!({ "id": format!("{}:{id}", v.id), "name": i.name.unwrap_or_else(|| id.clone()), "from": v.name, "cloud": !v.local, "ready": true, "sees": i.vision,
                    "private": i.zdr == Some(true) && i.training == Some(false) }));
            }
        }
    }
    Ok(Json(json!({ "models": list, "cloud": k.cloud })))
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
    /// One of the ids from `models`; the home model when left out.
    #[serde(default)]
    model: Option<String>,
}

pub async fn ask(State(s): State<AppState>, headers: HeaderMap, Json(b): Json<Ask>) -> AppResult<Json<Value>> {
    let k = allowed(&s, &headers).await?;
    if b.prompt.trim().is_empty() || b.prompt.len() + b.system.len() > MAX_WORDS || b.pictures.len() > MAX_PICTURES {
        return Err(AppError::bad("bad_ask", "Send a short question and at most four pictures."));
    }
    let other = match b.model.as_deref().filter(|m| *m != HOME) {
        None => None,
        Some(r) => {
            let t = providers::resolve(&s.db, &s.http, r, SESSION).await.ok_or_else(|| AppError::bad("no_model", "Quill doesn't have that model any more. Choose another."))?;
            if !t.local && !k.cloud {
                return Err(AppError::bad("cloud_off", "Cloud models are turned off for Command Centre in Quill's settings."));
            }
            if !b.pictures.is_empty() && t.info.vision == Some(false) {
                return Err(AppError::bad("no_vision", "That model can't see pictures. Choose another."));
            }
            Some(t)
        }
    };
    let (ep, _slot, name) = match &other {
        Some(t) => (llm::Endpoint { max_tokens: t.max_tokens(ROOM), ..t.endpoint.clone() }, None, t.info.name.clone().unwrap_or_else(|| t.endpoint.model.clone())),
        None => {
            let m = store::model_settings(&s.db, &s.cfg).await?;
            if !providers::is_local(&m.base_url) {
                return Err(AppError::bad("not_home", "Quill's own model isn't on the home network, so it wasn't asked."));
            }
            // Family chats come first: an app is told to try later rather than queue.
            let Some(slot) = s.slots.try_acquire_as(Holder::quill("A question from Command Centre")) else {
                return Err(AppError::Conflict("busy", "Quill is busy with other chats.".into()));
            };
            // A chat waits for the model to wake up. An app is told straight away instead.
            let up = llm::probe(&s.http, &m.base_url, &m.api_key).await;
            if !up.reachable {
                return Err(AppError::Upstream("The home model isn't answering. Turn on the computer it runs on, or choose another model.".into()));
            }
            if !b.pictures.is_empty() && llm::sees_pictures(&s.http, &m.base_url, &m.api_key, &m.model).await == Some(false) {
                return Err(AppError::bad("no_vision", "Quill's model can't see pictures. Load it with its --mmproj file."));
            }
            let name = if m.model.is_empty() { up.models.first().cloned().unwrap_or_default() } else { m.model.clone() };
            (llm::Endpoint { base_url: m.base_url.clone(), api_key: m.api_key.clone(), model: m.model.clone(), ..Default::default() }, Some(slot), short(&name))
        }
    };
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
    let (text, spend) = tokio::time::timeout(LONGEST, llm::complete_at(&s.http, ep, msgs, most))
        .await
        .map_err(|_| AppError::Upstream("The model took too long to answer.".into()))??;
    if let (Some(t), Some(sp)) = (&other, &spend) {
        providers::record(&s.db, t, &k.by, SESSION, sp).await;
    }
    // Which model it was and how much it wrote, so an app can show what it's running on and how fast that is.
    Ok(Json(json!({ "text": text, "model": name, "tokens": spend.map(|s| s.completion) })))
}

/// llama-server often names a model by the whole path of its file.
fn short(name: &str) -> String {
    let n = name.rsplit(['/', '\\']).next().unwrap_or(name);
    n.strip_suffix(".gguf").unwrap_or(n).to_string()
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
