//! Admins: see, switch off, add and try out artifact skills.

use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::{Deserialize, Serialize};

use crate::{
    auth::ReadyUser,
    error::{AppError, AppResult},
    skills::{self, Skill},
    state::AppState,
    store,
};

#[derive(Serialize)]
pub struct SkillView {
    #[serde(flatten)]
    skill: Skill,
    on: bool,
    /// Added every time an artifact is made, whatever it is.
    base: bool,
}

#[derive(Serialize)]
pub struct List {
    skills: Vec<SkillView>,
}

pub async fn list(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<List>> {
    who.require_admin()?;
    let off = skills::off(&s.db).await;
    let all = skills::builtin().iter().cloned().chain(skills::custom(&s.db).await);
    Ok(Json(List {
        skills: all
            .map(|k| SkillView { on: !off.contains(&k.id), base: k.keywords.is_empty(), skill: k })
            .collect(),
    }))
}

#[derive(Deserialize)]
pub struct Toggle {
    on: bool,
}

pub async fn toggle(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<Toggle>) -> AppResult<Json<serde_json::Value>> {
    who.require_admin()?;
    let known = skills::builtin().iter().any(|k| k.id == id) || skills::custom(&s.db).await.iter().any(|k| k.id == id);
    if !known {
        return Err(AppError::NotFound);
    }
    let mut off = skills::off(&s.db).await;
    off.retain(|x| x != &id);
    if !b.on {
        off.push(id.clone());
    }
    skills::save_off(&s.db, &off).await?;
    store::audit(&s.db, Some(&who.user.id), if b.on { "skill.on" } else { "skill.off" }, None, Some(&id)).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct SaveSkill {
    title: String,
    #[serde(default)]
    summary: String,
    keywords: String,
    body: String,
}

fn clean(b: SaveSkill, id: String) -> AppResult<Skill> {
    let title = b.title.trim().to_string();
    let body = b.body.trim().to_string();
    if title.is_empty() || title.len() > 60 {
        return Err(AppError::bad("bad_title", "Give the skill a short name."));
    }
    if body.len() < 20 {
        return Err(AppError::bad("bad_body", "Write the rules Quill should follow."));
    }
    if body.len() > 4000 {
        return Err(AppError::bad("bad_body", "Keep the rules under 4,000 characters, so they fit beside the chat."));
    }
    let keywords: Vec<String> = b.keywords.split(',').map(|k| k.trim().to_lowercase()).filter(|k| !k.is_empty()).take(30).collect();
    if keywords.is_empty() {
        return Err(AppError::bad("bad_keywords", "Add a few words that should bring this skill in, separated by commas."));
    }
    Ok(Skill { id, title, summary: b.summary.trim().chars().take(140).collect(), keywords, body, builtin: false })
}

pub async fn create(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<SaveSkill>) -> AppResult<Json<Skill>> {
    who.require_admin()?;
    let skill = clean(b, format!("custom-{}", crate::util::new_id()))?;
    let mut list = skills::custom(&s.db).await;
    if list.len() >= 30 {
        return Err(AppError::bad("too_many", "That's the most skills Quill keeps. Remove one first."));
    }
    list.push(skill.clone());
    skills::save_custom(&s.db, &list).await?;
    store::audit(&s.db, Some(&who.user.id), "skill.add", None, Some(&skill.title)).await;
    Ok(Json(skill))
}

pub async fn update(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<SaveSkill>) -> AppResult<Json<Skill>> {
    who.require_admin()?;
    let mut list = skills::custom(&s.db).await;
    let Some(slot) = list.iter_mut().find(|k| k.id == id) else {
        return Err(AppError::NotFound);
    };
    *slot = clean(b, id)?;
    let saved = slot.clone();
    skills::save_custom(&s.db, &list).await?;
    Ok(Json(saved))
}

pub async fn remove(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<serde_json::Value>> {
    who.require_admin()?;
    let mut list = skills::custom(&s.db).await;
    let before = list.len();
    list.retain(|k| k.id != id);
    if list.len() == before {
        return Err(AppError::NotFound);
    }
    skills::save_custom(&s.db, &list).await?;
    store::audit(&s.db, Some(&who.user.id), "skill.remove", None, Some(&id)).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct TryQ {
    text: String,
    #[serde(default)]
    kid: bool,
}

#[derive(Serialize)]
pub struct TryResult {
    artifact: bool,
    skills: Vec<String>,
    tokens: usize,
}

/// Which skills a message would bring in.
pub async fn try_it(State(s): State<AppState>, ReadyUser(who): ReadyUser, Query(q): Query<TryQ>) -> AppResult<Json<TryResult>> {
    who.require_admin()?;
    let artifact = skills::wants_artifact(&q.text, false);
    if !artifact {
        return Ok(Json(TryResult { artifact, skills: vec![], tokens: 0 }));
    }
    let chosen = skills::choose(&skills::active(&s.db).await, &q.text, "", q.kid);
    let tokens = skills::prompt_block(&chosen).len().div_ceil(3);
    Ok(Json(TryResult { artifact, skills: chosen.into_iter().map(|k| k.id).collect(), tokens }))
}
