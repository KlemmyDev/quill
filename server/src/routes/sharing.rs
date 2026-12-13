//! The Family shelf: sharing artifacts with chosen family members.
//!
//! Grown-ups' shares go up straight away. A kid's share waits ("pending")
//! until a parent or admin says yes, so nothing a child makes reaches the
//! rest of the family without a grown-up seeing it first.

use std::collections::HashMap;

use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    artifacts::{self, Artifact},
    auth::ReadyUser,
    error::{AppError, AppResult},
    state::AppState,
    store::{self, Role, User},
    util::{new_id, now},
};

#[derive(Serialize)]
pub struct Person {
    id: String,
    display_name: String,
    color: String,
    role: Role,
}

impl From<&User> for Person {
    fn from(u: &User) -> Self {
        Person { id: u.id.clone(), display_name: u.display_name.clone(), color: u.color.clone(), role: u.role }
    }
}

/// Everyone in the family, for the share dialog and shelf filters. Names and
/// colours only.
pub async fn family(State(s): State<AppState>, ReadyUser(_who): ReadyUser) -> AppResult<Json<Vec<Person>>> {
    let users = store::list_users(&s.db).await?;
    Ok(Json(users.iter().map(Person::from).collect()))
}

#[derive(Deserialize)]
pub struct ShareBody {
    with: Vec<String>,
    #[serde(default = "yes")]
    allow_copy: bool,
    #[serde(default = "yes")]
    follow: bool,
}
fn yes() -> bool {
    true
}

/// Put one of your artifacts on the shelf (or change who sees it).
pub async fn share(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<ShareBody>) -> AppResult<Json<Value>> {
    let a = artifacts::own(&s.db, &who.user.id, &id).await?.ok_or(AppError::NotFound)?;
    let family: HashMap<String, User> = store::list_users(&s.db).await?.into_iter().map(|u| (u.id.clone(), u)).collect();
    let mut with: Vec<String> = b.with.into_iter().filter(|u| *u != who.user.id && family.contains_key(u)).collect();
    with.sort();
    with.dedup();
    if with.is_empty() {
        return Err(AppError::bad("nobody", "Pick at least one person to share with."));
    }
    let kid = who.user.role == Role::Kid;
    if kid && crate::care::get(&s.db, &who.user.id).await.share == "off" {
        return Err(AppError::forbidden("Sharing is turned off for you. Ask Mom or Dad."));
    }
    let before = artifacts::shared_with(&s.db, &a.id).await?;
    // A kid's share waits for a parent. Once approved it stays up, unless
    // they add someone new: that needs a yes again.
    let adds_people = with.iter().any(|u| !before.contains(u));
    let state = if kid && (a.share_state.as_deref() != Some("shared") || adds_people) { "pending" } else { "shared" };
    let mut tx = s.db.begin().await?;
    sqlx::query("UPDATE artifacts SET share_state = ?, share_allow_copy = ?, share_follow = ?, share_version = ?, shared_at = COALESCE(shared_at, ?) WHERE id = ?")
        .bind(state)
        .bind(b.allow_copy)
        .bind(b.follow)
        .bind(a.versions)
        .bind(now())
        .bind(&a.id)
        .execute(&mut *tx)
        .await?;
    for u in before.iter().filter(|u| !with.contains(u)) {
        sqlx::query("DELETE FROM artifact_shares WHERE artifact_id = ? AND user_id = ?").bind(&a.id).bind(u).execute(&mut *tx).await?;
    }
    for u in with.iter().filter(|u| !before.contains(u)) {
        sqlx::query("INSERT INTO artifact_shares (artifact_id, user_id) VALUES (?, ?)").bind(&a.id).bind(u).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({ "state": state })))
}

/// Take something off the shelf: its owner, or any grown-up ("Take it off
/// the shelf" / "Not now" on a kid's request).
pub async fn unshare(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let a = artifacts::any(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    let mine = a.user_id == who.user.id;
    if !mine {
        // Only grown-ups can take others' things down, and only ones they can see.
        who.require_grown_up()?;
        if a.share_state.is_none() {
            return Err(AppError::NotFound);
        }
    }
    sqlx::query("UPDATE artifacts SET share_state = NULL, shared_at = NULL WHERE id = ?").bind(&a.id).execute(&s.db).await?;
    sqlx::query("DELETE FROM artifact_shares WHERE artifact_id = ?").bind(&a.id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

/// A parent says yes to a kid's share.
pub async fn approve(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    who.require_grown_up()?;
    let a = artifacts::any(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    if a.share_state.as_deref() != Some("pending") {
        return Err(AppError::bad("not_pending", "That isn't waiting for a yes any more."));
    }
    sqlx::query("UPDATE artifacts SET share_state = 'shared', shared_at = ? WHERE id = ?").bind(now()).bind(&a.id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Serialize)]
pub struct ShelfItem {
    #[serde(flatten)]
    artifact: Artifact,
    owner: Person,
    mine: bool,
    /// Shared with me and not opened yet.
    new: bool,
    /// The version the family sees.
    shelf_version: i64,
    /// Names of who it's shared with (only for my own, and for grown-ups).
    shared_with_names: Vec<String>,
    /// Shared with me (or mine). False when a grown-up sees it as a parent.
    for_me: bool,
}

fn can_see(a: &Artifact, viewer: &User, shared_with: &[String]) -> bool {
    a.user_id == viewer.id
        || (a.share_state.as_deref() == Some("shared") && shared_with.contains(&viewer.id))
        // Parents and admins see everything on the shelf, and kids' pending
        // requests so they can decide.
        || (a.share_state.is_some() && viewer.role.is_grown_up())
}

/// What's on my shelf: things shared with me, things I've shared, and, for
/// grown-ups, kids' shares waiting for a yes.
pub async fn shelf(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    let rows: Vec<Artifact> = sqlx::query_as(
        "SELECT a.*, (SELECT COUNT(*) FROM artifact_versions v WHERE v.artifact_id = a.id) AS versions
         FROM artifacts a WHERE a.share_state IS NOT NULL ORDER BY COALESCE(a.shared_at, a.updated_at) DESC",
    )
    .fetch_all(&s.db)
    .await?;
    let users: HashMap<String, User> = store::list_users(&s.db).await?.into_iter().map(|u| (u.id.clone(), u)).collect();
    let seen: HashMap<String, Option<i64>> =
        sqlx::query_as::<_, (String, Option<i64>)>("SELECT artifact_id, seen_at FROM artifact_shares WHERE user_id = ?")
            .bind(&who.user.id)
            .fetch_all(&s.db)
            .await?
            .into_iter()
            .collect();
    let mut items = vec![];
    let mut requests = vec![];
    for mut a in rows {
        let with = artifacts::shared_with(&s.db, &a.id).await?;
        if !can_see(&a, &who.user, &with) {
            continue;
        }
        let Some(owner) = users.get(&a.user_id) else { continue };
        let mine = a.user_id == who.user.id;
        let names = if mine || who.user.role.is_grown_up() {
            with.iter().filter_map(|u| users.get(u).map(|u| u.display_name.clone())).collect()
        } else {
            vec![]
        };
        let new = !mine && matches!(seen.get(&a.id), Some(None));
        let for_me = mine || with.contains(&who.user.id);
        let pending = a.share_state.as_deref() == Some("pending");
        a.shared_with = if mine { with } else { vec![] };
        let item = ShelfItem { shelf_version: a.shelf_version(), owner: Person::from(owner), mine, new, shared_with_names: names, for_me, artifact: a };
        if pending && !mine {
            requests.push(item);
        } else {
            items.push(item);
        }
    }
    Ok(Json(json!({ "items": items, "requests": requests })))
}

#[derive(Serialize)]
pub struct ShelfDetail {
    #[serde(flatten)]
    item: ShelfItem,
    content: String,
    version_at: i64,
    /// A grown-up looking at someone else's: may take it down.
    can_manage: bool,
}

/// Open something from the shelf: the version the family sees.
#[derive(Deserialize, Default)]
pub struct Peek {
    /// For thumbnails: don't count it as opened.
    #[serde(default)]
    peek: bool,
}

pub async fn shelf_get(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Query(q): Query<Peek>) -> AppResult<Json<ShelfDetail>> {
    let mut a = artifacts::any(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    let with = artifacts::shared_with(&s.db, &a.id).await?;
    if !can_see(&a, &who.user, &with) {
        return Err(AppError::NotFound);
    }
    let owner = store::user_by_id(&s.db, &a.user_id).await?;
    let mine = a.user_id == who.user.id;
    let v = artifacts::version(&s.db, &a.id, a.shelf_version()).await?.ok_or(AppError::NotFound)?;
    if !mine && !q.peek {
        sqlx::query("UPDATE artifact_shares SET seen_at = ? WHERE artifact_id = ? AND user_id = ? AND seen_at IS NULL")
            .bind(now())
            .bind(&a.id)
            .bind(&who.user.id)
            .execute(&s.db)
            .await?;
    }
    let names = if mine || who.user.role.is_grown_up() {
        let users = store::list_users(&s.db).await?;
        with.iter().filter_map(|u| users.iter().find(|x| &x.id == u).map(|x| x.display_name.clone())).collect()
    } else {
        vec![]
    };
    let for_me = mine || with.contains(&who.user.id);
    a.shared_with = if mine { with } else { vec![] };
    Ok(Json(ShelfDetail {
        can_manage: !mine && who.user.role.is_grown_up(),
        content: v.content,
        version_at: v.created_at,
        item: ShelfItem { shelf_version: a.shelf_version(), owner: Person::from(&owner), mine, new: false, shared_with_names: names, for_me, artifact: a },
    }))
}

/// "Make my own copy": a private artifact of yours to change freely.
pub async fn copy(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let a = artifacts::any(&s.db, &id).await?.ok_or(AppError::NotFound)?;
    let with = artifacts::shared_with(&s.db, &a.id).await?;
    let mine = a.user_id == who.user.id;
    let on_shelf = a.share_state.as_deref() == Some("shared");
    if !mine && !(on_shelf && (with.contains(&who.user.id) || who.user.role.is_grown_up())) {
        return Err(AppError::NotFound);
    }
    if !mine && !a.share_allow_copy {
        return Err(AppError::forbidden("Only the person who made this can change it."));
    }
    let v = artifacts::version(&s.db, &a.id, if mine { a.versions } else { a.shelf_version() }).await?.ok_or(AppError::NotFound)?;
    let new = new_id();
    let t = now();
    let title: String = format!("{} (my copy)", a.title).chars().take(120).collect();
    let mut tx = s.db.begin().await?;
    sqlx::query("INSERT INTO artifacts (id, user_id, chat_id, title, kind, created_at, updated_at, copied_from) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)")
        .bind(&new)
        .bind(&who.user.id)
        .bind(&title)
        .bind(&a.kind)
        .bind(t)
        .bind(t)
        .bind(&a.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO artifact_versions (artifact_id, version, content, message_id, created_at) VALUES (?, 1, ?, NULL, ?)")
        .bind(&new)
        .bind(&v.content)
        .bind(t)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "id": new })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn art(owner: &str, state: Option<&str>) -> Artifact {
        Artifact {
            id: "a".into(),
            user_id: owner.into(),
            chat_id: None,
            title: "t".into(),
            kind: "html".into(),
            created_at: 0,
            updated_at: 0,
            versions: 3,
            share_state: state.map(Into::into),
            share_allow_copy: true,
            share_follow: false,
            share_version: Some(2),
            shared_at: None,
            copied_from: None,
            shared_with: vec![],
        }
    }

    fn user(id: &str, role: Role) -> User {
        User {
            id: id.into(),
            username: id.into(),
            display_name: id.into(),
            role,
            password_hash: String::new(),
            must_change_password: false,
            age: None,
            homework_style: None,
            color: String::new(),
            created_at: 0,
            last_seen_at: None,
            reading: None,
        }
    }

    #[test]
    fn who_can_see_what() {
        let shared = art("emma", Some("shared"));
        let pending = art("emma", Some("pending"));
        let with = vec!["leo".to_string()];
        assert!(can_see(&shared, &user("leo", Role::Kid), &with));
        assert!(can_see(&shared, &user("mom", Role::Parent), &with), "parents see the whole shelf");
        assert!(!can_see(&shared, &user("kit", Role::Kid), &with), "not shared with kit");
        assert!(!can_see(&art("emma", None), &user("mom", Role::Parent), &[]), "private stays private");
        assert!(!can_see(&pending, &user("leo", Role::Kid), &with), "waiting for a parent");
        assert!(can_see(&pending, &user("mom", Role::Parent), &with), "parents decide");
        assert!(can_see(&art("emma", None), &user("emma", Role::Kid), &[]));
    }

    #[test]
    fn shelf_shows_the_pinned_version_unless_following() {
        let mut a = art("x", Some("shared"));
        assert_eq!(a.shelf_version(), 2);
        a.share_follow = true;
        assert_eq!(a.shelf_version(), 3);
    }
}
