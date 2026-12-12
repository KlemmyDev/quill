use axum::{extract::State, Json};
use axum_extra::extract::CookieJar;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    auth::{self, AuthUser, COOKIE, LONG_TTL, SHORT_TTL},
    error::{AppError, AppResult},
    state::AppState,
    store::{self, User},
    util::{random_token, sha256_hex},
};

pub async fn start_session(s: &AppState, jar: CookieJar, user: &User, remember: bool) -> AppResult<CookieJar> {
    let token = random_token();
    let ttl = if remember { LONG_TTL } else { SHORT_TTL };
    store::create_session(&s.db, &sha256_hex(&token), &user.id, ttl).await?;
    store::touch_user(&s.db, &user.id).await?;
    Ok(jar.add(auth::session_cookie(token, remember, s.cfg.cookie_secure)))
}

#[derive(Deserialize)]
pub struct Login {
    username: String,
    password: String,
    #[serde(default)]
    remember: bool,
}

pub async fn login(State(s): State<AppState>, jar: CookieJar, Json(b): Json<Login>) -> AppResult<(CookieJar, Json<User>)> {
    let username = b.username.trim().to_lowercase();
    if s.login_limiter.is_locked(&username) {
        return Err(AppError::TooManyRequests);
    }
    let user = store::user_by_username(&s.db, &username).await?;
    // Verify against a dummy hash when the name is unknown, so timing doesn't reveal it.
    let hash = user.as_ref().map(|u| u.password_hash.clone()).unwrap_or_else(|| DUMMY_HASH.to_string());
    let ok = auth::verify_password(b.password, hash).await;
    let user = match (ok, user) {
        (true, Some(u)) => u,
        _ => {
            s.login_limiter.failed(&username);
            return Err(AppError::bad("wrong_password", "That username and password don't match."));
        }
    };
    s.login_limiter.succeeded(&username);
    let jar = start_session(&s, jar, &user, b.remember).await?;
    store::audit(&s.db, Some(&user.id), "auth.login", None, None).await;
    Ok((jar, Json(user)))
}

/// Argon2 hash of a random string, used only to keep failed logins evenly slow.
const DUMMY_HASH: &str =
    "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$Hk5vTSqPjqIrcVt5HUo5Q8bPZdLuGq/oZpiBwQcs2nE";

pub async fn logout(State(s): State<AppState>, jar: CookieJar) -> AppResult<(CookieJar, Json<Value>)> {
    if let Some(c) = jar.get(COOKIE) {
        store::delete_session(&s.db, &sha256_hex(c.value())).await?;
    }
    Ok((jar.add(auth::clear_cookie()), Json(json!({ "ok": true }))))
}

#[derive(Serialize)]
pub struct Me {
    user: User,
    setup_complete: bool,
}

pub async fn me(State(s): State<AppState>, who: AuthUser) -> AppResult<Json<Me>> {
    store::touch_user(&s.db, &who.user.id).await?;
    Ok(Json(Me { setup_complete: store::setup_complete(&s.db).await?, user: who.user }))
}

#[derive(Deserialize)]
pub struct ChangePassword {
    current: Option<String>,
    new: String,
}

/// Change your own password. Right after signing in with a one-time password,
/// the current password isn't asked for again.
pub async fn change_password(State(s): State<AppState>, who: AuthUser, Json(b): Json<ChangePassword>) -> AppResult<Json<User>> {
    if !who.user.must_change_password {
        let current = b.current.unwrap_or_default();
        if !auth::verify_password(current, who.user.password_hash.clone()).await {
            return Err(AppError::bad("wrong_password", "Your current password isn't right."));
        }
    }
    auth::check_password_rules(&b.new, who.user.role)?;
    let hash = auth::hash_password(b.new).await?;
    store::set_password(&s.db, &who.user.id, &hash, false).await?;
    store::delete_other_sessions(&s.db, &who.user.id, Some(&who.token_hash)).await?;
    store::audit(&s.db, Some(&who.user.id), "auth.password_changed", None, None).await;
    Ok(Json(store::user_by_id(&s.db, &who.user.id).await?))
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn dummy_hash_parses() {
        // If this hash were malformed, unknown usernames would fail fast and leak timing.
        assert!(argon2::PasswordHash::new(super::DUMMY_HASH).is_ok());
    }
}

#[derive(Serialize, Deserialize)]
pub struct About {
    about: String,
}

/// "What Quill should know about you". Private to the person: stored under
/// their own key and never shown in anyone else's account list.
pub async fn get_about(State(s): State<AppState>, who: AuthUser) -> AppResult<Json<About>> {
    let about = store::get_setting(&s.db, &format!("about:{}", who.user.id)).await?.unwrap_or_default();
    Ok(Json(About { about }))
}

pub async fn put_about(State(s): State<AppState>, who: AuthUser, Json(b): Json<About>) -> AppResult<Json<About>> {
    if b.about.chars().count() > 2000 {
        return Err(AppError::bad("too_long", "Keep it under 2,000 characters."));
    }
    store::set_setting(&s.db, &format!("about:{}", who.user.id), b.about.trim()).await?;
    Ok(Json(About { about: b.about.trim().to_string() }))
}
