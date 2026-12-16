//! Code mode API. Grown-ups only; everyone sees just their own projects.

use axum::{
    extract::{Path, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::ReadyUser,
    code::{self, Project, Resume, Task},
    error::{AppError, AppResult},
    state::AppState,
    util::{new_id, now},
};

fn grown_up(who: &crate::auth::AuthUser) -> AppResult<()> {
    who.require_grown_up()
}

#[derive(sqlx::FromRow, serde::Serialize)]
struct ProjectRow {
    #[sqlx(flatten)]
    #[serde(flatten)]
    p: Project,
    open: i64,
    needs_you: i64,
}

pub async fn projects(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    grown_up(&who)?;
    let rows: Vec<ProjectRow> = sqlx::query_as(
        "SELECT p.*,
           (SELECT COUNT(*) FROM code_tasks t WHERE t.project_id = p.id AND t.status NOT IN ('applied','discarded')) AS open,
           (SELECT COUNT(*) FROM code_tasks t WHERE t.project_id = p.id AND t.status IN ('needs_you','stuck','plan_ready','ready')) AS needs_you
         FROM code_projects p WHERE p.user_id = ? ORDER BY p.updated_at DESC",
    )
    .bind(&who.user.id)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(json!({ "projects": rows, "working": s.code.working(), "at_once": code::AT_ONCE })))
}

#[derive(Deserialize)]
pub struct NewProject {
    name: String,
    #[serde(default)]
    description: String,
    /// empty | web | python | git | folder (desktop Quill)
    #[serde(default)]
    start: String,
    git_url: Option<String>,
    /// For "folder": a folder on this computer.
    folder: Option<String>,
}

pub async fn create_project(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<NewProject>) -> AppResult<Json<Value>> {
    grown_up(&who)?;
    let name = b.name.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return Err(AppError::bad("name", "Give the project a name (up to 60 letters)."));
    }
    let id = new_id();
    if b.start == "folder" {
        // Only the desktop app, where "this computer" is the person's own.
        if !s.cfg.desktop {
            return Err(AppError::bad("folder", "Linking a folder works in the Quill desktop app."));
        }
        let (top, branch) = code::link_folder(b.folder.as_deref().unwrap_or(""))
            .await
            .map_err(|e| AppError::bad("folder", e))?;
        let top = top.to_string_lossy().to_string();
        let taken: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM code_projects WHERE user_id = ? AND folder = ?")
            .bind(&who.user.id)
            .bind(&top)
            .fetch_one(&s.db)
            .await?;
        if taken > 0 {
            return Err(AppError::bad("folder", "That folder is already a project."));
        }
        let t = now();
        sqlx::query("INSERT INTO code_projects (id, user_id, name, description, branch, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(&id)
            .bind(&who.user.id)
            .bind(name)
            .bind(b.description.trim())
            .bind(&branch)
            .bind(&top)
            .bind(t)
            .bind(t)
            .execute(&s.db)
            .await?;
        return Ok(Json(json!({ "id": id })));
    }
    let dir = code::repo_dir(&s.cfg.data_dir, &who.user.username, &id);
    let url = if b.start == "git" { b.git_url.as_deref() } else { None };
    if b.start == "git" && url.is_none_or(|u| u.trim().is_empty()) {
        return Err(AppError::bad("git_url", "Paste the git link to copy."));
    }
    let branch = match code::create_repo(&dir, name, &b.description, &b.start, url).await {
        Ok(b) => b,
        Err(e) => {
            let _ = tokio::fs::remove_dir_all(code::root(&s.cfg.data_dir, &who.user.username, &id)).await;
            return Err(AppError::bad("create", format!("Couldn't set up the project: {e}")));
        }
    };
    let t = now();
    sqlx::query("INSERT INTO code_projects (id, user_id, name, description, branch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(&id)
        .bind(&who.user.id)
        .bind(name)
        .bind(b.description.trim())
        .bind(&branch)
        .bind(t)
        .bind(t)
        .execute(&s.db)
        .await?;
    Ok(Json(json!({ "id": id })))
}

pub async fn get_project(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    grown_up(&who)?;
    let p = code::project(&s.db, &who.user.id, &id).await?;
    let repo = code::repo_for(&s.cfg.data_dir, &who.user.username, &p);
    let files = code::git(&repo, &["ls-files"]).await.unwrap_or_default();
    let hidden = Project::list(&p.hidden);
    let files: Vec<&str> = files.lines().take(500).collect();
    let notes = tokio::fs::read_to_string(repo.join("QUILL.md")).await.unwrap_or_default();
    let tasks: Vec<Task> = sqlx::query_as("SELECT * FROM code_tasks WHERE project_id = ? ORDER BY created_at DESC LIMIT 100")
        .bind(&p.id)
        .fetch_all(&s.db)
        .await?;
    let head = code::git(&repo, &["log", "-1", "--format=%h %s"]).await.unwrap_or_default();
    Ok(Json(json!({
        "project": p,
        "allow": Project::list(&p.allow_cmds),
        "deny": Project::list(&p.deny_cmds),
        "hidden": hidden,
        "connectors": Project::list(&p.connectors),
        "notes": notes,
        "files": files,
        "head": head.trim(),
        "tasks": tasks,
        "folder": repo.display().to_string(),
    })))
}

#[derive(Deserialize)]
pub struct EditProject {
    name: Option<String>,
    description: Option<String>,
    notes: Option<String>,
    allow: Option<Vec<String>>,
    deny: Option<Vec<String>>,
    hidden: Option<Vec<String>>,
    connectors: Option<Vec<String>>,
}

fn clean(v: Vec<String>) -> String {
    let list: Vec<String> = v.into_iter().map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).take(100).collect();
    serde_json::to_string(&list).unwrap()
}

pub async fn edit_project(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<EditProject>) -> AppResult<Json<Value>> {
    grown_up(&who)?;
    let p = code::project(&s.db, &who.user.id, &id).await?;
    let name = b.name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).unwrap_or(p.name.clone());
    // Only connectors this person may actually use.
    let connectors = match b.connectors {
        Some(want) => {
            let usable: Vec<String> = crate::connectors::usable(&s.db, &who.user).await?.into_iter().map(|c| c.id).collect();
            clean(want.into_iter().filter(|id| usable.contains(id)).collect())
        }
        None => p.connectors.clone(),
    };
    sqlx::query("UPDATE code_projects SET name = ?, description = ?, allow_cmds = ?, deny_cmds = ?, hidden = ?, connectors = ?, updated_at = ? WHERE id = ?")
        .bind(name.chars().take(60).collect::<String>())
        .bind(b.description.map(|d| d.trim().to_string()).unwrap_or(p.description.clone()))
        .bind(b.allow.map(clean).unwrap_or(p.allow_cmds.clone()))
        .bind(b.deny.map(clean).unwrap_or(p.deny_cmds.clone()))
        .bind(b.hidden.map(clean).unwrap_or(p.hidden.clone()))
        .bind(&connectors)
        .bind(now())
        .bind(&p.id)
        .execute(&s.db)
        .await?;
    if let Some(notes) = b.notes {
        // The notes live in the project as QUILL.md, saved as their own commit.
        let repo = code::repo_for(&s.cfg.data_dir, &who.user.username, &p);
        let old = tokio::fs::read_to_string(repo.join("QUILL.md")).await.unwrap_or_default();
        if old != notes {
            tokio::fs::write(repo.join("QUILL.md"), &notes).await.map_err(anyhow::Error::from)?;
            code::git(&repo, &["add", "QUILL.md"]).await.map_err(|e| AppError::bad("git", e))?;
            // Only the notes: never anything else someone had staged.
            code::git_for(&p, &repo, &["commit", "--quiet", "-m", "Update the project notes", "--", "QUILL.md"])
                .await
                .map_err(|e| AppError::bad("git", e))?;
        }
    }
    Ok(Json(json!({ "ok": true })))
}

pub async fn delete_project(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    grown_up(&who)?;
    let p = code::project(&s.db, &who.user.id, &id).await?;
    let busy: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM code_tasks WHERE project_id = ? AND status IN ('queued','planning','working')")
        .bind(&p.id)
        .fetch_one(&s.db)
        .await?;
    if busy > 0 {
        return Err(AppError::conflict("busy", "A task is still working on this project. Stop it first."));
    }
    sqlx::query("DELETE FROM code_projects WHERE id = ?").bind(&p.id).execute(&s.db).await?;
    // Quill's own folder for the project (its copy, or for a linked folder
    // only the task worktrees). A linked folder itself is never deleted.
    let _ = tokio::fs::remove_dir_all(code::root(&s.cfg.data_dir, &who.user.username, &p.id)).await;
    if let Some(f) = &p.folder {
        let _ = code::git(std::path::Path::new(f), &["worktree", "prune"]).await;
    }
    Ok(Json(json!({ "ok": true })))
}

#[derive(sqlx::FromRow, serde::Serialize)]
struct TaskRow {
    #[sqlx(flatten)]
    #[serde(flatten)]
    t: Task,
    project_name: String,
}

pub async fn tasks(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    grown_up(&who)?;
    let rows: Vec<TaskRow> = sqlx::query_as(
        "SELECT t.*, p.name AS project_name FROM code_tasks t JOIN code_projects p ON p.id = t.project_id
         WHERE t.user_id = ? ORDER BY t.updated_at DESC LIMIT 200",
    )
    .bind(&who.user.id)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(json!({ "tasks": rows, "working": s.code.working(), "at_once": code::AT_ONCE })))
}

#[derive(Deserialize)]
pub struct NewTask {
    prompt: String,
    #[serde(default)]
    plan_first: bool,
}

pub async fn create_task(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<NewTask>) -> AppResult<Json<Value>> {
    grown_up(&who)?;
    let p = code::project(&s.db, &who.user.id, &id).await?;
    let prompt = b.prompt.trim();
    if prompt.is_empty() {
        return Err(AppError::bad("prompt", "Describe what to do."));
    }
    let tid = new_id();
    let t = now();
    sqlx::query(
        "INSERT INTO code_tasks (id, project_id, user_id, title, prompt, plan_first, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)",
    )
    .bind(&tid)
    .bind(&p.id)
    .bind(&who.user.id)
    .bind(code::title_from(prompt))
    .bind(prompt)
    .bind(b.plan_first)
    .bind(t)
    .bind(t)
    .execute(&s.db)
    .await?;
    sqlx::query("UPDATE code_projects SET updated_at = ? WHERE id = ?").bind(t).bind(&p.id).execute(&s.db).await?;
    code::spawn(s.clone(), tid.clone(), who.user.clone(), Resume::Fresh);
    Ok(Json(json!({ "id": tid })))
}

pub async fn get_task(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    grown_up(&who)?;
    let t = code::task(&s.db, &who.user.id, &id).await?;
    let p = code::project(&s.db, &who.user.id, &t.project_id).await?;
    let events: Vec<(i64, String, String, i64)> = sqlx::query_as("SELECT id, kind, data, created_at FROM code_events WHERE task_id = ? ORDER BY id")
        .bind(&t.id)
        .fetch_all(&s.db)
        .await?;
    let events: Vec<Value> = events
        .into_iter()
        .map(|(id, kind, data, at)| json!({ "id": id, "kind": kind, "data": serde_json::from_str::<Value>(&data).unwrap_or(Value::Null), "at": at }))
        .collect();
    let wt = code::task_dir(&s.cfg.data_dir, &who.user.username, &p.id, &t.id);
    let diff = match (&t.base_commit, t.status.as_str()) {
        (Some(base), "ready") => code::diff(&wt, base).await,
        _ => vec![],
    };
    let pending: Option<Value> = t.pending.as_deref().and_then(|j| serde_json::from_str(j).ok());
    let m = crate::store::model_settings(&s.db, &s.cfg).await?;
    Ok(Json(json!({
        "task": t,
        "project": { "id": p.id, "name": p.name, "branch": p.branch },
        "events": events,
        "diff": diff,
        "pending": pending,
        "context_size": s.per_slot(&m).await,
    })))
}

async fn resume(s: &AppState, who: &crate::auth::AuthUser, id: &str, from: &[&str], r: Resume) -> AppResult<Json<Value>> {
    grown_up(who)?;
    let t = code::task(&s.db, &who.user.id, id).await?;
    if !from.contains(&t.status.as_str()) {
        return Err(AppError::conflict("state", "That task has moved on. Refresh to see where it is."));
    }
    // Claim it so a double tap can't start two runs.
    let claimed = sqlx::query("UPDATE code_tasks SET status = 'queued', updated_at = ? WHERE id = ? AND status = ?")
        .bind(now())
        .bind(&t.id)
        .bind(&t.status)
        .execute(&s.db)
        .await?
        .rows_affected();
    if claimed == 0 {
        return Err(AppError::conflict("state", "That task has moved on. Refresh to see where it is."));
    }
    let r = match (r, t.status.as_str()) {
        // "Continue" on a stopped planning task carries on planning.
        (Resume::Continue, "stopped") if t.plan_first && t.plan.is_none() => Resume::Continue,
        (r, _) => r,
    };
    code::spawn(s.clone(), t.id.clone(), who.user.clone(), r);
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct Approve {
    allow: bool,
    #[serde(default)]
    always: bool,
}

pub async fn approve(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<Approve>) -> AppResult<Json<Value>> {
    resume(&s, &who, &id, &["needs_you"], Resume::Approve { allow: b.allow, always: b.always }).await
}

#[derive(Deserialize)]
pub struct Reply {
    text: String,
}

pub async fn reply(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<Reply>) -> AppResult<Json<Value>> {
    let text = b.text.trim().to_string();
    if text.is_empty() {
        return Err(AppError::bad("text", "Write a reply first."));
    }
    // A reply to a plan means "change it": plan again with that in mind.
    let t = code::task(&s.db, &who.user.id, &id).await?;
    if t.status == "plan_ready" {
        sqlx::query("UPDATE code_tasks SET status = 'planning', plan = NULL WHERE id = ? AND status = 'plan_ready'").bind(&t.id).execute(&s.db).await?;
        return resume(&s, &who, &id, &["planning"], Resume::Reply(format!("Change the plan: {text}"))).await;
    }
    // On a finished task, a reply asks for more changes before applying.
    resume(&s, &who, &id, &["stuck", "stopped", "failed", "ready"], Resume::Reply(text)).await
}

pub async fn start(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    resume(&s, &who, &id, &["plan_ready"], Resume::StartPlan).await
}

pub async fn carry_on(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    resume(&s, &who, &id, &["stopped", "failed"], Resume::Continue).await
}

pub async fn stop(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    grown_up(&who)?;
    let t = code::task(&s.db, &who.user.id, &id).await?;
    s.code.stop(&t.id);
    if t.status == "queued" {
        // Not started yet: nothing to interrupt.
        sqlx::query("UPDATE code_tasks SET status = 'stopped' WHERE id = ? AND status = 'queued'").bind(&t.id).execute(&s.db).await?;
    }
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize, Default)]
pub struct ApplyBody {
    message: Option<String>,
}

pub async fn apply(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, body: Option<Json<ApplyBody>>) -> AppResult<Json<Value>> {
    grown_up(&who)?;
    let t = code::task(&s.db, &who.user.id, &id).await?;
    if t.status != "ready" {
        return Err(AppError::conflict("state", "Only a finished task can be applied."));
    }
    let p = code::project(&s.db, &who.user.id, &t.project_id).await?;
    let repo = code::repo_for(&s.cfg.data_dir, &who.user.username, &p);
    let wt = code::task_dir(&s.cfg.data_dir, &who.user.username, &p.id, &t.id);
    let message = body.and_then(|b| b.0.message).map(|m| m.trim().to_string()).filter(|m| !m.is_empty()).unwrap_or(t.title.clone());
    let mut commit = None;
    if t.files > 0 {
        let git = |args: Vec<String>| {
            let repo = repo.clone();
            let p = &p;
            async move { code::git_for(p, &repo, &args.iter().map(String::as_str).collect::<Vec<_>>()).await }
        };
        let dirty = git(vec!["status".into(), "--porcelain".into(), "--untracked-files=no".into()]).await.unwrap_or_default();
        if !dirty.trim().is_empty() {
            return Err(AppError::conflict(
                "dirty",
                if p.folder.is_some() {
                    "The folder has changes Quill didn't make. Commit or stash them, then apply."
                } else {
                    "The project has changes Quill didn't make. Save or undo them on the server first."
                },
            ));
        }
        if p.folder.is_some() {
            // Someone's own folder: never switch their branch for them.
            let on = git(vec!["rev-parse".into(), "--abbrev-ref".into(), "HEAD".into()]).await.unwrap_or_default();
            if on.trim() != p.branch {
                return Err(AppError::conflict(
                    "branch",
                    format!("The folder is on {}, but this project applies to {}. Switch back to {} and apply again.", on.trim(), p.branch, p.branch),
                ));
            }
        } else {
            let _ = git(vec!["checkout".into(), "--quiet".into(), p.branch.clone()]).await;
        }
        let branch = code::git(&wt, &["rev-parse", "--abbrev-ref", "HEAD"]).await.unwrap_or_default();
        if let Err(e) = git(vec!["merge".into(), "--squash".into(), branch.trim().to_string()]).await {
            let _ = git(vec!["reset".into(), "--hard".into(), "--quiet".into(), "HEAD".into()]).await;
            tracing::warn!("apply conflict: {e}");
            return Err(AppError::conflict(
                "conflict",
                "The project changed since this task started, and the changes overlap. Discard this task and ask again.",
            ));
        }
        git(vec!["commit".into(), "--quiet".into(), "-m".into(), message.clone()]).await.map_err(|e| AppError::bad("git", e))?;
        commit = Some(git(vec!["rev-parse".into(), "HEAD".into()]).await.map_err(|e| AppError::bad("git", e))?.trim().to_string());
    }
    code::remove_worktree(&repo, &wt, &t.id).await;
    sqlx::query("UPDATE code_tasks SET status = 'applied', applied_commit = ?, convo = '[]', updated_at = ? WHERE id = ?")
        .bind(&commit)
        .bind(now())
        .bind(&t.id)
        .execute(&s.db)
        .await?;
    code::event(&s.db, &t.id, "note", json!({ "text": if commit.is_some() { "Applied, with an undo point" } else { "Closed with no changes" } })).await;
    Ok(Json(json!({ "ok": true, "commit": commit })))
}

pub async fn discard(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    grown_up(&who)?;
    let t = code::task(&s.db, &who.user.id, &id).await?;
    if matches!(t.status.as_str(), "queued" | "planning" | "working" | "applied") {
        return Err(AppError::conflict("state", "Stop the task before discarding it."));
    }
    let p = code::project(&s.db, &who.user.id, &t.project_id).await?;
    let repo = code::repo_for(&s.cfg.data_dir, &who.user.username, &p);
    code::remove_worktree(&repo, &code::task_dir(&s.cfg.data_dir, &who.user.username, &p.id, &t.id), &t.id).await;
    sqlx::query("UPDATE code_tasks SET status = 'discarded', pending = NULL, convo = '[]', updated_at = ? WHERE id = ?")
        .bind(now())
        .bind(&t.id)
        .execute(&s.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn undo(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    grown_up(&who)?;
    let t = code::task(&s.db, &who.user.id, &id).await?;
    let Some(commit) = t.applied_commit.clone().filter(|_| t.status == "applied" && !t.undone) else {
        return Err(AppError::conflict("state", "There's nothing to undo for this task."));
    };
    let p = code::project(&s.db, &who.user.id, &t.project_id).await?;
    let repo = code::repo_for(&s.cfg.data_dir, &who.user.username, &p);
    if let Err(e) = code::git_for(&p, &repo, &["revert", "--no-edit", &commit]).await {
        let _ = code::git(&repo, &["revert", "--abort"]).await;
        tracing::warn!("undo conflict: {e}");
        return Err(AppError::conflict("conflict", "Later changes touch the same lines, so this can't be undone on its own."));
    }
    sqlx::query("UPDATE code_tasks SET undone = 1, updated_at = ? WHERE id = ?").bind(now()).bind(&t.id).execute(&s.db).await?;
    code::event(&s.db, &t.id, "note", json!({ "text": "Undone" })).await;
    Ok(Json(json!({ "ok": true })))
}
