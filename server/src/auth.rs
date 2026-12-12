use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use axum::{extract::FromRequestParts, http::request::Parts};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};

use crate::{
    error::{AppError, AppResult},
    state::AppState,
    store::{self, Role, User},
    util::sha256_hex,
};

pub const COOKIE: &str = "quill_session";
/// "Keep me signed in on this device".
pub const LONG_TTL: i64 = 30 * 24 * 3600;
/// Otherwise a browser-session cookie, and the server forgets it after 12 hours.
pub const SHORT_TTL: i64 = 12 * 3600;

/// Hashing is deliberately slow, so it runs off the async threads.
pub async fn hash_password(pw: String) -> AppResult<String> {
    tokio::task::spawn_blocking(move || {
        let salt = SaltString::generate(&mut OsRng);
        Argon2::default()
            .hash_password(pw.as_bytes(), &salt)
            .map(|h| h.to_string())
            .map_err(|e| anyhow::anyhow!("hashing failed: {e}"))
    })
    .await
    .map_err(anyhow::Error::from)?
    .map_err(AppError::from)
}

pub async fn verify_password(pw: String, hash: String) -> bool {
    tokio::task::spawn_blocking(move || {
        PasswordHash::new(&hash)
            .map(|parsed| Argon2::default().verify_password(pw.as_bytes(), &parsed).is_ok())
            .unwrap_or(false)
    })
    .await
    .unwrap_or(false)
}

pub fn check_password_rules(pw: &str, role: Role) -> AppResult<()> {
    let min = if role == Role::Kid { 6 } else { 8 };
    if pw.chars().count() < min {
        return Err(AppError::bad("weak_password", format!("Use at least {min} characters.")));
    }
    if pw.len() > 256 {
        return Err(AppError::bad("weak_password", "That password is too long."));
    }
    Ok(())
}

pub fn session_cookie(token: String, remember: bool, secure: bool) -> Cookie<'static> {
    let mut c = Cookie::build((COOKIE, token))
        .path("/")
        .http_only(true)
        .same_site(SameSite::Lax)
        .secure(secure);
    if remember {
        c = c.max_age(time_from_secs(LONG_TTL));
    }
    c.build()
}

pub fn clear_cookie() -> Cookie<'static> {
    Cookie::build((COOKIE, "")).path("/").max_age(time_from_secs(0)).build()
}

fn time_from_secs(s: i64) -> time::Duration {
    time::Duration::seconds(s)
}

/// The signed-in person. Add it to a handler's arguments to require sign-in.
#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user: User,
    pub token_hash: String,
}

impl AuthUser {
    pub fn require_admin(&self) -> AppResult<()> {
        if self.user.role == Role::Admin {
            Ok(())
        } else {
            Err(AppError::forbidden("Only an admin can do that."))
        }
    }

    pub fn require_grown_up(&self) -> AppResult<()> {
        if self.user.role.is_grown_up() {
            Ok(())
        } else {
            Err(AppError::forbidden("Ask a parent to do that."))
        }
    }

    /// Admins manage anyone; parents manage kids only.
    pub fn can_manage(&self, target: &User) -> bool {
        match self.user.role {
            Role::Admin => true,
            Role::Parent => target.role == Role::Kid,
            Role::Kid => false,
        }
    }
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let jar = CookieJar::from_headers(&parts.headers);
        let token = jar.get(COOKIE).map(|c| c.value().to_string()).ok_or(AppError::Unauthorized)?;
        let token_hash = sha256_hex(&token);
        let user = store::session_user(&state.db, &token_hash)
            .await?
            .ok_or(AppError::Unauthorized)?;
        Ok(AuthUser { user, token_hash })
    }
}

/// Like [`AuthUser`] but also refuses people who still have to pick a password.
pub struct ReadyUser(pub AuthUser);

impl FromRequestParts<AppState> for ReadyUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let a = AuthUser::from_request_parts(parts, state).await?;
        if a.user.must_change_password {
            return Err(AppError::forbidden("Pick a new password first."));
        }
        Ok(ReadyUser(a))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn hash_round_trip() {
        let h = hash_password("correct horse".into()).await.unwrap();
        assert!(verify_password("correct horse".into(), h.clone()).await);
        assert!(!verify_password("wrong".into(), h).await);
    }

    #[test]
    fn kids_get_shorter_minimum() {
        assert!(check_password_rules("abcdef", Role::Kid).is_ok());
        assert!(check_password_rules("abcdef", Role::Parent).is_err());
    }
}
