use axum::{
    extract::{Path, State},
    Json,
};
use serde::{Deserialize, Serialize};

use crate::{
    auth::{self, ReadyUser},
    error::{AppError, AppResult},
    state::AppState,
    store::{self, HomeworkStyle, NewUser, Role, User},
    util::{temp_password, valid_username},
};

/// Admins and parents see the family list. Kids don't need it.
pub async fn list(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Vec<User>>> {
    who.require_grown_up()?;
    Ok(Json(store::list_users(&s.db).await?))
}

#[derive(Deserialize)]
pub struct CreateUser {
    display_name: String,
    username: String,
    role: Role,
    age: Option<i64>,
    homework_style: Option<HomeworkStyle>,
    color: Option<String>,
}

#[derive(Serialize)]
pub struct WithTempPassword {
    user: User,
    /// Shown once to the grown-up who made the account. They pick their own at first sign-in.
    temp_password: String,
}

pub async fn create(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<CreateUser>) -> AppResult<Json<WithTempPassword>> {
    match (who.user.role, b.role) {
        (Role::Admin, _) | (Role::Parent, Role::Kid) => {}
        (Role::Parent, _) => return Err(AppError::forbidden("Parents can add kids. Ask the admin to add a grown-up.")),
        (Role::Kid, _) => return Err(AppError::forbidden("Ask a parent to do that.")),
    }
    let username = b.username.trim().to_lowercase();
    if !valid_username(&username) {
        return Err(AppError::bad("bad_username", "Usernames use letters, numbers, dots or dashes (2 to 32)."));
    }
    if store::user_by_username(&s.db, &username).await?.is_some() {
        return Err(AppError::Conflict("username_taken", "Someone already has that username.".into()));
    }
    let existing = store::count_users(&s.db).await?;
    let display_name = b.display_name.trim();
    if display_name.is_empty() {
        return Err(AppError::bad("bad_name", "Add a name."));
    }
    let homework_style = match b.role {
        Role::Kid => Some(b.homework_style.unwrap_or(match b.age {
            Some(a) if a < 8 => HomeworkStyle::Guided,
            _ => HomeworkStyle::Hints,
        })),
        _ => None,
    };
    let temp = temp_password();
    let hash = auth::hash_password(temp.clone()).await?;
    let user = store::create_user(&s.db, &s.cfg.data_dir, NewUser {
        username: &username,
        display_name,
        role: b.role,
        password_hash: &hash,
        must_change_password: true,
        age: if b.role == Role::Kid { b.age } else { None },
        homework_style,
        color: b.color.as_deref().unwrap_or(next_color(existing)),
    })
    .await?;
    store::audit(&s.db, Some(&who.user.id), "users.create", Some(&user.username), Some(role_name(b.role))).await;
    Ok(Json(WithTempPassword { user, temp_password: temp }))
}

/// Avatar colours from the design canvas, handed out in turn so each
/// person in the family looks different.
pub const PALETTE: [&str; 6] = ["#2b59ff", "#c2337a", "#f0a020", "#27a35a", "#0f7a6b", "#e2552d"];

fn next_color(existing: i64) -> &'static str {
    PALETTE[(existing.max(0) as usize) % PALETTE.len()]
}

fn role_name(r: Role) -> &'static str {
    match r {
        Role::Admin => "admin",
        Role::Parent => "parent",
        Role::Kid => "kid",
    }
}

#[derive(Deserialize)]
pub struct UpdateUser {
    display_name: Option<String>,
    role: Option<Role>,
    age: Option<i64>,
    homework_style: Option<HomeworkStyle>,
    color: Option<String>,
    /// "reads", "early", or "auto" to decide from age.
    reading: Option<String>,
}

pub async fn update(
    State(s): State<AppState>,
    ReadyUser(who): ReadyUser,
    Path(id): Path<String>,
    Json(b): Json<UpdateUser>,
) -> AppResult<Json<User>> {
    let target = store::user_by_id(&s.db, &id).await?;
    let editing_self = target.id == who.user.id;
    if !editing_self && !who.can_manage(&target) {
        return Err(AppError::forbidden("You can't change that account."));
    }
    if let Some(role) = b.role {
        if role != target.role {
            who.require_admin()?;
            if target.role == Role::Admin && store::count_admins(&s.db).await? <= 1 {
                return Err(AppError::Conflict("last_admin", "Quill needs at least one admin.".into()));
            }
        }
    }
    // Kids can rename themselves and pick a colour; nothing else.
    if editing_self && who.user.role == Role::Kid && (b.role.is_some() || b.age.is_some() || b.homework_style.is_some() || b.reading.is_some()) {
        return Err(AppError::forbidden("Ask a parent to change that."));
    }
    let role = b.role.unwrap_or(target.role);
    sqlx::query(
        "UPDATE users SET display_name = COALESCE(?, display_name), role = ?, age = ?,
                homework_style = ?, color = COALESCE(?, color) WHERE id = ?",
    )
    .bind(b.display_name.as_deref().map(str::trim).filter(|n| !n.is_empty()))
    .bind(role)
    .bind(if role == Role::Kid { b.age.or(target.age) } else { None })
    .bind(if role == Role::Kid { b.homework_style.or(target.homework_style).or(Some(HomeworkStyle::Hints)) } else { None })
    .bind(b.color)
    .bind(&id)
    .execute(&s.db)
    .await?;
    if let Some(r) = b.reading.as_deref() {
        let r = match r {
            "reads" | "early" => Some(r),
            "auto" => None,
            _ => return Err(AppError::bad("reading", "Pick reads, early or auto.")),
        };
        sqlx::query("UPDATE users SET reading = ? WHERE id = ?")
            .bind(if role == Role::Kid { r } else { None })
            .bind(&id)
            .execute(&s.db)
            .await?;
    }
    store::audit(&s.db, Some(&who.user.id), "users.update", Some(&target.username), None).await;
    Ok(Json(store::user_by_id(&s.db, &id).await?))
}

pub async fn reset_password(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<WithTempPassword>> {
    let target = store::user_by_id(&s.db, &id).await?;
    if target.id == who.user.id || !who.can_manage(&target) {
        return Err(AppError::forbidden("You can't reset that password."));
    }
    let temp = temp_password();
    let hash = auth::hash_password(temp.clone()).await?;
    store::set_password(&s.db, &target.id, &hash, true).await?;
    store::delete_other_sessions(&s.db, &target.id, None).await?;
    store::audit(&s.db, Some(&who.user.id), "users.reset_password", Some(&target.username), None).await;
    let user = store::user_by_id(&s.db, &id).await?;
    Ok(Json(WithTempPassword { user, temp_password: temp }))
}
