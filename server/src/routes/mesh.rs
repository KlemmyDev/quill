//! Settings for MeshChats: your own radios, a parent's controls for each kid,
//! and the admin's page (radio status, limits, every link).

use axum::{
    extract::{Path, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    auth::{AuthUser, ReadyUser},
    error::{AppError, AppResult},
    mesh::{
        service::CODE_LIFETIME,
        settings::{MeshSettings, MAX_DAILY_PARTS},
    },
    state::AppState,
    store::{self, Role, User},
};

#[derive(Serialize, sqlx::FromRow)]
struct LinkRow {
    /// First 12 hex characters of the radio's public key.
    key: String,
    linked_at: i64,
    last_heard: Option<i64>,
}

async fn links_of(s: &AppState, user_id: &str) -> AppResult<Vec<LinkRow>> {
    Ok(sqlx::query_as("SELECT key_prefix AS key, linked_at, last_heard FROM mesh_links WHERE user_id = ? ORDER BY linked_at")
        .bind(user_id)
        .fetch_all(&s.db)
        .await?)
}

/// A radio is set up and the admin hasn't switched MeshChats off.
async fn usable(s: &AppState) -> AppResult<bool> {
    Ok(s.mesh_on && MeshSettings::load(&s.db).await?.enabled)
}

async fn new_code(s: &AppState, user_id: &str) -> AppResult<Json<Value>> {
    if !usable(s).await? {
        return Err(AppError::bad("mesh_off", "MeshChats isn't set up on this server."));
    }
    let code = s.mesh_codes.issue(user_id);
    Ok(Json(json!({ "code": code, "expires_in": CODE_LIFETIME.as_secs() })))
}

async fn unlink_for(s: &AppState, user_id: &str, key: &str) -> AppResult<()> {
    let done = sqlx::query("DELETE FROM mesh_links WHERE key_prefix = ? AND user_id = ?")
        .bind(key.to_ascii_lowercase())
        .bind(user_id)
        .execute(&s.db)
        .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

// ---------- Your own radios ----------

/// Whether MeshChats can be used here, and your linked radios.
pub async fn get(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_grown_up()?;
    Ok(Json(json!({ "enabled": usable(&s).await?, "links": links_of(&s, &who.user.id).await? })))
}

/// A code to DM to the Quill node, which links the sending radio to you.
pub async fn code(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_grown_up()?;
    new_code(&s, &who.user.id).await
}

pub async fn unlink(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(key): Path<String>) -> AppResult<Json<Value>> {
    who.require_grown_up()?;
    unlink_for(&s, &who.user.id, &key).await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------- A kid's radios, for their parent ----------

async fn kid_you_look_after(s: &AppState, who: &AuthUser, id: &str) -> AppResult<User> {
    let kid = store::user_by_id(&s.db, id).await.map_err(|_| AppError::NotFound)?;
    if kid.role != Role::Kid || !who.can_manage(&kid) {
        return Err(AppError::forbidden("Only a parent can change that."));
    }
    Ok(kid)
}

async fn kid_state(s: &AppState, kid: &User) -> AppResult<Json<Value>> {
    let allowed: bool = sqlx::query_scalar("SELECT mesh_allowed FROM users WHERE id = ?").bind(&kid.id).fetch_one(&s.db).await?;
    let daily = MeshSettings::load(&s.db).await?.kid_daily_parts;
    Ok(Json(json!({ "enabled": usable(s).await?, "allowed": allowed, "daily_parts": daily, "links": links_of(s, &kid.id).await? })))
}

/// GET /kids/{id}/mesh: whether this kid may use the mesh, and their radios.
pub async fn kid_get(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let kid = kid_you_look_after(&s, &who, &id).await?;
    kid_state(&s, &kid).await
}

#[derive(Deserialize)]
pub struct KidMesh {
    allowed: bool,
}

/// PUT /kids/{id}/mesh: turn mesh on or off for this kid.
pub async fn kid_put(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<KidMesh>) -> AppResult<Json<Value>> {
    let kid = kid_you_look_after(&s, &who, &id).await?;
    sqlx::query("UPDATE users SET mesh_allowed = ? WHERE id = ?").bind(b.allowed).bind(&kid.id).execute(&s.db).await?;
    let action = if b.allowed { "mesh.kid_on" } else { "mesh.kid_off" };
    store::audit(&s.db, Some(&who.user.id), action, Some(&kid.username), None).await;
    kid_state(&s, &kid).await
}

/// POST /kids/{id}/mesh/code: a code that links the radio it's sent from to this kid.
pub async fn kid_code(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let kid = kid_you_look_after(&s, &who, &id).await?;
    new_code(&s, &kid.id).await
}

pub async fn kid_unlink(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path((id, key)): Path<(String, String)>) -> AppResult<Json<Value>> {
    let kid = kid_you_look_after(&s, &who, &id).await?;
    unlink_for(&s, &kid.id, &key).await?;
    store::audit(&s.db, Some(&who.user.id), "mesh.unlink", Some(&kid.username), Some(&key)).await;
    Ok(Json(json!({ "ok": true })))
}

// ---------- The admin's page ----------

#[derive(Serialize, sqlx::FromRow)]
struct AnyLink {
    key: String,
    user_id: String,
    display_name: String,
    role: String,
    linked_at: i64,
    last_heard: Option<i64>,
}

async fn admin_state(s: &AppState) -> AppResult<Json<Value>> {
    let links: Vec<AnyLink> = sqlx::query_as(
        "SELECT l.key_prefix AS key, l.user_id, u.display_name, u.role, l.linked_at, l.last_heard
         FROM mesh_links l JOIN users u ON u.id = l.user_id ORDER BY u.display_name, l.linked_at",
    )
    .fetch_all(&s.db)
    .await?;
    let device = s.cfg.mesh_device.as_ref().map(|p| p.to_string_lossy().into_owned());
    let radio = s.mesh_status.lock().unwrap().clone();
    Ok(Json(json!({
        "device": device,
        "radio": radio,
        "settings": MeshSettings::load(&s.db).await?,
        "max_daily_parts": MAX_DAILY_PARTS,
        "links": links,
        "strangers": s.mesh_codes.strangers(),
    })))
}

/// GET /mesh/admin: the radio, the limits, every link, and unlinked radios that tried.
pub async fn admin_get(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_admin()?;
    admin_state(&s).await
}

/// PUT /mesh/admin: switch MeshChats on or off and set the daily limits.
pub async fn admin_put(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<MeshSettings>) -> AppResult<Json<Value>> {
    who.require_admin()?;
    for n in [b.daily_parts, b.kid_daily_parts] {
        if !(1..=MAX_DAILY_PARTS).contains(&n) {
            return Err(AppError::bad("bad_limit", format!("Daily parts must be between 1 and {MAX_DAILY_PARTS}.")));
        }
    }
    b.save(&s.db).await?;
    store::audit(&s.db, Some(&who.user.id), "mesh.settings", None, Some(&serde_json::to_string(&b).unwrap_or_default())).await;
    admin_state(&s).await
}

/// DELETE /mesh/admin/links/{key}: unlink anyone's radio.
pub async fn admin_unlink(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(key): Path<String>) -> AppResult<Json<Value>> {
    who.require_admin()?;
    let done = sqlx::query("DELETE FROM mesh_links WHERE key_prefix = ?").bind(key.to_ascii_lowercase()).execute(&s.db).await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    store::audit(&s.db, Some(&who.user.id), "mesh.unlink", None, Some(&key)).await;
    admin_state(&s).await
}
