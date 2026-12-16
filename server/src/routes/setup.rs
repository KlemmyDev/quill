use axum::{extract::State, Json};
use axum_extra::extract::CookieJar;
use serde::{Deserialize, Serialize};

use crate::{
    auth::{self, AuthUser},
    error::{AppError, AppResult},
    routes::auth::start_session,
    state::AppState,
    store::{self, NewUser, Role, User},
    util::valid_username,
};

#[derive(Serialize)]
pub struct SetupStatus {
    /// Always "quill": lets the desktop app recognise a Quill on the network.
    app: &'static str,
    /// No accounts yet: the app should show the setup wizard.
    needs_admin: bool,
    /// Admin exists but hasn't finished the wizard.
    complete: bool,
    default_model_url: String,
    /// Running as the desktop app on someone's own computer.
    desktop: bool,
}

pub async fn status(State(s): State<AppState>) -> AppResult<Json<SetupStatus>> {
    Ok(Json(SetupStatus {
        app: "quill",
        needs_admin: store::count_users(&s.db).await? == 0,
        complete: store::setup_complete(&s.db).await?,
        default_model_url: s.cfg.default_model_url.clone(),
        desktop: s.cfg.desktop,
    }))
}

#[derive(Deserialize)]
pub struct CreateAdmin {
    display_name: String,
    username: String,
    password: String,
    #[serde(default = "yes")]
    remember: bool,
}

fn yes() -> bool {
    true
}

/// Step 1 of setup. Only works while there are no accounts at all.
pub async fn create_admin(
    State(s): State<AppState>,
    jar: CookieJar,
    Json(b): Json<CreateAdmin>,
) -> AppResult<(CookieJar, Json<User>)> {
    if store::count_users(&s.db).await? > 0 {
        return Err(AppError::Conflict("already_set_up", "Quill already has an admin.".into()));
    }
    let username = b.username.trim().to_lowercase();
    if !valid_username(&username) {
        return Err(AppError::bad("bad_username", "Usernames use letters, numbers, dots or dashes (2 to 32)."));
    }
    let display_name = b.display_name.trim();
    if display_name.is_empty() {
        return Err(AppError::bad("bad_name", "Add a name."));
    }
    auth::check_password_rules(&b.password, Role::Admin)?;
    let hash = auth::hash_password(b.password).await?;
    let user = store::create_user(&s.db, &s.cfg.data_dir, NewUser {
        username: &username,
        display_name,
        role: Role::Admin,
        password_hash: &hash,
        must_change_password: false,
        age: None,
        homework_style: None,
        color: super::users::PALETTE[0],
    })
    .await
    .map_err(AppError::from)?;
    store::audit(&s.db, Some(&user.id), "setup.admin_created", Some(&user.username), None).await;
    let jar = start_session(&s, jar, &user, b.remember).await?;
    Ok((jar, Json(user)))
}

#[derive(Deserialize, Default)]
pub struct Complete {
    /// The browser's time zone, for kids' hours ("Australia/Brisbane").
    time_zone: Option<String>,
}

pub async fn complete(State(s): State<AppState>, who: AuthUser, body: Option<Json<Complete>>) -> AppResult<Json<serde_json::Value>> {
    who.require_admin()?;
    if let Some(tz) = body.and_then(|b| b.0.time_zone).filter(|t| crate::limits::valid_time_zone(t)) {
        store::set_setting(&s.db, "timezone", &tz).await?;
    }
    store::set_setting(&s.db, "setup_complete", "true").await?;
    store::audit(&s.db, Some(&who.user.id), "setup.complete", None, None).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}
