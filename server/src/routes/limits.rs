use axum::{
    extract::{Path, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    auth::{AuthUser, ReadyUser},
    error::{AppError, AppResult},
    limits::{self, Limits, Status},
    state::AppState,
    store::{self, Role},
    util::now,
};

async fn kid_you_manage(s: &AppState, who: &AuthUser, id: &str) -> AppResult<store::User> {
    let kid = store::user_by_id(&s.db, id).await?;
    if kid.role != Role::Kid {
        return Err(AppError::bad("not_a_kid", "Time limits are only for kids' accounts."));
    }
    if !who.can_manage(&kid) {
        return Err(AppError::forbidden("Only a parent can change that."));
    }
    Ok(kid)
}

#[derive(Serialize)]
pub struct KidLimits {
    limits: Limits,
    status: Status,
    time_zone: String,
}

pub async fn get(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<KidLimits>> {
    let kid = kid_you_manage(&s, &who, &id).await?;
    let tz = limits::time_zone(&s.db).await;
    Ok(Json(KidLimits {
        limits: limits::get(&s.db, &kid.id).await,
        status: limits::status(&s.db, &kid.id).await,
        time_zone: tz.iana_name().unwrap_or("UTC").to_string(),
    }))
}

#[derive(Deserialize)]
pub struct PutLimits {
    limits: Limits,
    /// The parent's browser time zone; saved if the household has none yet.
    time_zone: Option<String>,
}

pub async fn put(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<PutLimits>) -> AppResult<Json<KidLimits>> {
    let kid = kid_you_manage(&s, &who, &id).await?;
    b.limits.validate().map_err(|m| AppError::bad("bad_limits", m))?;
    if let Some(tz) = b.time_zone.filter(|t| limits::valid_time_zone(t)) {
        if store::get_setting(&s.db, "timezone").await?.is_none() {
            store::set_setting(&s.db, "timezone", &tz).await?;
        }
    }
    limits::set(&s.db, &kid.id, &b.limits).await?;
    store::audit(&s.db, Some(&who.user.id), "limits.update", Some(&kid.username), None).await;
    get(State(s), ReadyUser(who), Path(id)).await
}

#[derive(Deserialize)]
pub struct Extra {
    minutes: i64,
}

/// A parent gives more time today (and answers the kid's request).
pub async fn extra(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<Extra>) -> AppResult<Json<Value>> {
    let kid = kid_you_manage(&s, &who, &id).await?;
    if !(1..=240).contains(&b.minutes) {
        return Err(AppError::bad("bad_minutes", "Give between 1 minute and 4 hours."));
    }
    limits::add_extra(&s.db, &kid.id, b.minutes).await?;
    store::set_setting(&s.db, &format!("time_request:{}", kid.id), "").await?;
    store::audit(&s.db, Some(&who.user.id), "limits.extra", Some(&kid.username), Some(&b.minutes.to_string())).await;
    Ok(Json(json!({ "ok": true })))
}

/// A parent says no to a time request.
pub async fn dismiss(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let kid = kid_you_manage(&s, &who, &id).await?;
    store::set_setting(&s.db, &format!("time_request:{}", kid.id), "").await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Serialize)]
pub struct Mine {
    #[serde(flatten)]
    status: Status,
    /// Set when the kid has asked for more time and nobody has answered.
    asked_at: Option<i64>,
}

/// A kid's own status: can they chat now, and how long is left.
pub async fn mine(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Mine>> {
    let status = if who.user.role == Role::Kid {
        limits::status(&s.db, &who.user.id).await
    } else {
        Status { open: true, back: None, minutes_left: None, minutes_used: 0 }
    };
    let asked_at = store::get_setting(&s.db, &format!("time_request:{}", who.user.id)).await?.and_then(|v| v.parse().ok());
    Ok(Json(Mine { status, asked_at }))
}

/// "Ask Mom or Dad for 15 more minutes".
pub async fn ask(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    if who.user.role != Role::Kid {
        return Err(AppError::bad("not_a_kid", "Only kids ask for more time."));
    }
    store::set_setting(&s.db, &format!("time_request:{}", who.user.id), &now().to_string()).await?;
    store::audit(&s.db, Some(&who.user.id), "limits.asked", None, None).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Serialize)]
pub struct Request {
    user_id: String,
    display_name: String,
    asked_at: i64,
}

/// Open time requests from the kids a parent looks after.
pub async fn requests(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Vec<Request>>> {
    let mut out = vec![];
    if who.user.role == Role::Kid {
        return Ok(Json(out));
    }
    for u in store::list_users(&s.db).await?.into_iter().filter(|u| u.role == Role::Kid) {
        if let Some(at) = store::get_setting(&s.db, &format!("time_request:{}", u.id)).await?.and_then(|v| v.parse::<i64>().ok()) {
            // Requests expire at the end of the day they were made.
            if now() - at < 12 * 3600 {
                out.push(Request { user_id: u.id, display_name: u.display_name, asked_at: at });
            }
        }
    }
    Ok(Json(out))
}
