//! Talking to Quill: turning a recording into text.
//!
//! Three modes, set by an admin: "server" sends the recording to a
//! whisper.cpp server on the home network, "device" leaves it to the
//! iPad's or browser's own dictation, "off" hides the talk buttons.

use axum::{body::Bytes, extract::State, Json};
use serde::{Deserialize, Serialize};

use crate::{
    auth::ReadyUser,
    error::{AppError, AppResult},
    state::AppState,
    store,
};

#[derive(Serialize, Deserialize, Clone)]
pub struct Voice {
    pub mode: String,
    #[serde(default)]
    pub url: String,
}

impl Default for Voice {
    fn default() -> Self {
        Voice { mode: "device".into(), url: String::new() }
    }
}

pub async fn load(db: &sqlx::SqlitePool) -> Voice {
    store::get_setting(db, "voice")
        .await
        .ok()
        .flatten()
        .and_then(|j| serde_json::from_str(&j).ok())
        .unwrap_or_default()
}

/// Everyone: which way talking works (the address stays with admins).
pub async fn get(State(s): State<AppState>, ReadyUser(_): ReadyUser) -> AppResult<Json<serde_json::Value>> {
    let v = load(&s.db).await;
    Ok(Json(serde_json::json!({ "mode": v.mode })))
}

pub async fn admin_get(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Voice>> {
    who.require_admin()?;
    Ok(Json(load(&s.db).await))
}

pub async fn admin_save(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<Voice>) -> AppResult<Json<Voice>> {
    who.require_admin()?;
    let mode = match b.mode.as_str() {
        "server" | "device" | "off" => b.mode.clone(),
        _ => return Err(AppError::bad("mode", "Pick server, device or off.")),
    };
    let url = b.url.trim().trim_end_matches('/').to_string();
    if mode == "server" && !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(AppError::bad("url", "Give the whisper.cpp server's address, like http://192.168.0.180:8178"));
    }
    let v = Voice { mode, url };
    store::set_setting(&s.db, "voice", &serde_json::to_string(&v).unwrap_or_default()).await?;
    store::audit(&s.db, Some(&who.user.id), "voice.update", Some(&v.mode), None).await;
    Ok(Json(v))
}

/// A 16 kHz mono WAV recording in, its words out.
pub async fn transcribe(State(s): State<AppState>, ReadyUser(_): ReadyUser, body: Bytes) -> AppResult<Json<serde_json::Value>> {
    let v = load(&s.db).await;
    if v.mode != "server" || v.url.is_empty() {
        return Err(AppError::bad("voice_off", "Talking through the home server isn't set up."));
    }
    if body.is_empty() || body.len() > 20 * 1024 * 1024 {
        return Err(AppError::bad("audio", "That recording didn't come through."));
    }
    let text = whisper(&s.http, &v.url, body.to_vec()).await.map_err(|e| {
        tracing::warn!("speech to text failed: {e:#}");
        AppError::Upstream("Quill couldn't hear that just now. Try again, or type it.".into())
    })?;
    Ok(Json(serde_json::json!({ "text": text })))
}

async fn whisper(http: &reqwest::Client, base: &str, wav: Vec<u8>) -> anyhow::Result<String> {
    let part = reqwest::multipart::Part::bytes(wav).file_name("talk.wav").mime_str("audio/wav")?;
    let form = reqwest::multipart::Form::new()
        .part("file", part)
        .text("response_format", "json")
        .text("temperature", "0.0");
    let r = http
        .post(format!("{base}/inference"))
        .multipart(form)
        .timeout(std::time::Duration::from_secs(60))
        .send()
        .await?
        .error_for_status()?;
    let j: serde_json::Value = r.json().await?;
    Ok(clean(j["text"].as_str().unwrap_or_default()))
}

/// whisper.cpp marks silence and noise like "[BLANK_AUDIO]" or "(music)".
fn clean(t: &str) -> String {
    let mut out = String::new();
    let mut depth = 0;
    for c in t.chars() {
        match c {
            '[' | '(' => depth += 1,
            ']' | ')' if depth > 0 => depth -= 1,
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    #[test]
    fn drops_noise_markers() {
        assert_eq!(super::clean(" [BLANK_AUDIO]"), "");
        assert_eq!(super::clean(" I want a  dinosaur (laughs) game"), "I want a dinosaur game");
    }
}
