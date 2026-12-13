//! The admin's Updates page. See `crate::updates` for how installing works.

use axum::{
    extract::{Query, State},
    Json,
};
use serde::{Deserialize, Serialize};

use crate::{
    auth::ReadyUser,
    error::{AppError, AppResult},
    state::AppState,
    store,
    updates::{self, Check, HistoryEntry, Install, Version},
};

#[derive(Serialize)]
pub struct UpdateStatus {
    repo: String,
    /// None when this isn't an install.sh install (development).
    current: Option<Version>,
    previous: Option<Version>,
    /// The channel the server follows now.
    channel: String,
    /// What the chosen channel has (the one asked about, or the saved one).
    check: Option<Check>,
    auto_check: bool,
    install: Install,
    history: Vec<HistoryEntry>,
}

#[derive(Deserialize)]
pub struct ChannelQuery {
    channel: Option<String>,
}

fn pick_channel(asked: Option<&str>, saved: &str) -> AppResult<String> {
    match asked {
        None => Ok(saved.to_string()),
        Some(c @ ("main" | "stable")) => Ok(c.to_string()),
        Some(_) => Err(AppError::bad("bad_channel", "The channel is main or stable.")),
    }
}

async fn auto_check(s: &AppState) -> bool {
    store::get_setting(&s.db, "updates_auto").await.ok().flatten().as_deref() != Some("false")
}

async fn build(s: &AppState, channel: &str, check: Option<Check>) -> AppResult<UpdateStatus> {
    let current = updates::running(&s.cfg);
    let check = check.or_else(|| current.as_ref().and_then(|c| s.updates.get(channel, &c.commit)));
    Ok(UpdateStatus {
        repo: s.cfg.repo.clone(),
        previous: updates::previous(&s.cfg),
        channel: updates::saved_channel(&s.cfg),
        check,
        auto_check: auto_check(s).await,
        install: updates::install_state(&s.cfg),
        history: updates::history(&s.cfg),
        current,
    })
}

pub async fn status(State(s): State<AppState>, ReadyUser(who): ReadyUser, Query(q): Query<ChannelQuery>) -> AppResult<Json<UpdateStatus>> {
    who.require_admin()?;
    let channel = pick_channel(q.channel.as_deref(), &updates::saved_channel(&s.cfg))?;
    // First visit for this channel: ask GitHub once instead of showing nothing.
    let mut fresh = None;
    if let Some(cur) = updates::running(&s.cfg) {
        if s.updates.get(&channel, &cur.commit).is_none() {
            fresh = Some(updates::check(&s.http, &s.cfg, &s.updates, &channel, &cur.commit).await);
        }
    }
    Ok(Json(build(&s, &channel, fresh).await?))
}

pub async fn check(State(s): State<AppState>, ReadyUser(who): ReadyUser, Query(q): Query<ChannelQuery>) -> AppResult<Json<UpdateStatus>> {
    who.require_admin()?;
    let channel = pick_channel(q.channel.as_deref(), &updates::saved_channel(&s.cfg))?;
    let Some(cur) = updates::running(&s.cfg) else {
        return Err(AppError::bad("not_installed", "This copy of Quill wasn't installed with install.sh, so there's nothing to compare."));
    };
    let c = updates::check(&s.http, &s.cfg, &s.updates, &channel, &cur.commit).await;
    Ok(Json(build(&s, &channel, Some(c)).await?))
}

#[derive(Deserialize)]
pub struct InstallBody {
    channel: Option<String>,
}

pub async fn install(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<InstallBody>) -> AppResult<Json<UpdateStatus>> {
    who.require_admin()?;
    let saved = updates::saved_channel(&s.cfg);
    let channel = pick_channel(b.channel.as_deref(), &saved)?;
    updates::request(&s.cfg, "update", Some(&channel), &who.user.username).map_err(|m| AppError::bad("update_unavailable", &m))?;
    store::audit(&s.db, Some(&who.user.id), "update.request", None, Some(&channel)).await;
    Ok(Json(build(&s, &channel, None).await?))
}

pub async fn rollback(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<UpdateStatus>> {
    who.require_admin()?;
    if updates::previous(&s.cfg).is_none() {
        return Err(AppError::bad("no_previous", "There's no earlier version on this server to go back to."));
    }
    updates::request(&s.cfg, "rollback", None, &who.user.username).map_err(|m| AppError::bad("update_unavailable", &m))?;
    store::audit(&s.db, Some(&who.user.id), "update.rollback", None, None).await;
    let channel = updates::saved_channel(&s.cfg);
    Ok(Json(build(&s, &channel, None).await?))
}

#[derive(Deserialize)]
pub struct Prefs {
    auto_check: bool,
}

pub async fn save_prefs(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<Prefs>) -> AppResult<Json<UpdateStatus>> {
    who.require_admin()?;
    store::set_setting(&s.db, "updates_auto", if b.auto_check { "true" } else { "false" }).await?;
    let channel = updates::saved_channel(&s.cfg);
    Ok(Json(build(&s, &channel, None).await?))
}

/// Every 6 hours, if the admin left automatic checks on, ask GitHub about the
/// saved channel so the page (and the settings menu dot) knows about updates.
pub async fn auto_loop(s: AppState) {
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        if auto_check(&s).await {
            if let Some(cur) = updates::running(&s.cfg) {
                let channel = updates::saved_channel(&s.cfg);
                let stale = s.updates.get(&channel, &cur.commit).is_none_or(|c| updates::now() - c.checked_at >= updates::AUTO_EVERY.as_secs() as i64);
                if stale {
                    updates::check(&s.http, &s.cfg, &s.updates, &channel, &cur.commit).await;
                }
            }
        }
        tokio::time::sleep(std::time::Duration::from_secs(30 * 60)).await;
    }
}
