//! Build: making websites and apps by chatting.
//!
//! A **site** is a small website anyone in the family can make. Its files are
//! a git repository in the owner's folder (`users/<name>/builds/<id>/site`).
//! Quill edits them with the same file tools folder chats use, but never runs
//! commands, so nothing a model writes runs on the server: it only runs in
//! the locked-down preview frame. Each reply that changes something is one
//! commit, which is what Undo steps back through, and (when GitHub is
//! connected) is saved to the site's own private repository.
//!
//! An **app** is an existing GitHub repository an admin works on, Quill
//! itself included. Its files and commands live only in the separate coding
//! container (see `worker.rs`). Its work leaves as a pull request.

use std::{
    collections::HashSet,
    path::{Component, Path, PathBuf},
    sync::{LazyLock, Mutex},
};

use serde::Serialize;
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};

use crate::{
    code::git,
    connectors::{Connector, ToolDef},
    error::{AppError, AppResult},
    files,
    routes::chat_tools::Live,
    state::AppState,
    store::{self, Role, User},
    util::{new_id, now, random_token, title_from},
    worker::{self, Op},
};

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Build {
    pub id: String,
    #[serde(skip)]
    pub user_id: String,
    pub name: String,
    /// site | app
    pub kind: String,
    pub preview_key: String,
    pub repo: Option<String>,
    pub branch: String,
    pub work_branch: Option<String>,
    pub pr_number: Option<i64>,
    pub share_state: Option<String>,
    pub shared_at: Option<i64>,
    pub saved_at: Option<i64>,
    pub save_error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Build {
    pub fn is_app(&self) -> bool {
        self.kind == "app"
    }
}

pub fn root(data_dir: &Path, username: &str, id: &str) -> PathBuf {
    data_dir.join("users").join(username.to_lowercase()).join("builds").join(id)
}

pub fn site_dir(data_dir: &Path, username: &str, id: &str) -> PathBuf {
    root(data_dir, username, id).join("site")
}

pub async fn own(db: &SqlitePool, user_id: &str, id: &str) -> AppResult<Build> {
    Ok(sqlx::query_as("SELECT * FROM builds WHERE id = ? AND user_id = ?").bind(id).bind(user_id).fetch_one(db).await?)
}

pub async fn any(db: &SqlitePool, id: &str) -> AppResult<Build> {
    Ok(sqlx::query_as("SELECT * FROM builds WHERE id = ?").bind(id).fetch_one(db).await?)
}

/// The project a chat builds, if it's a build chat.
pub async fn of_chat(db: &SqlitePool, chat_id: &str) -> AppResult<Option<Build>> {
    Ok(sqlx::query_as("SELECT b.* FROM builds b JOIN chats c ON c.build_id = b.id AND c.user_id = b.user_id WHERE c.id = ?")
        .bind(chat_id)
        .fetch_optional(db)
        .await?)
}

/// Who may build what: apps are for admins; a kid needs "making things" on.
pub async fn check_allowed(s: &AppState, user: &User, kind: &str) -> AppResult<()> {
    if kind == "app" && user.role != Role::Admin {
        return Err(AppError::forbidden("Only an admin can work on apps."));
    }
    if user.role == Role::Kid && !crate::care::get(&s.db, &user.id).await.artifacts {
        return Err(AppError::forbidden("Making things is turned off for you. Ask a parent."));
    }
    Ok(())
}

// ---------- One thing at a time ----------

static BUSY: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// Held while something changes a project's files.
pub struct Busy(String);

impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.lock().unwrap().remove(&self.0);
    }
}

pub fn begin(id: &str) -> AppResult<Busy> {
    if BUSY.lock().unwrap().insert(id.to_string()) {
        Ok(Busy(id.to_string()))
    } else {
        Err(AppError::conflict("busy", "Quill is still working on this. Wait for it to finish."))
    }
}

// ---------- Making one ----------

pub fn clean_name(text: &str) -> String {
    let title = title_from(text);
    // "Make me a page for the bake sale." is called "Page for the bake sale".
    let mut name = title.trim_end_matches(['.', '!', '?', ' ']);
    for lead in ["please ", "can you ", "make ", "build ", "create ", "me ", "a ", "an ", "the "] {
        if name.get(..lead.len()).is_some_and(|s| s.eq_ignore_ascii_case(lead)) {
            name = &name[lead.len()..];
        }
    }
    let mut letters = name.chars();
    match letters.next() {
        Some(first) if title != "New chat" => first.to_uppercase().chain(letters).take(60).collect(),
        _ => "My project".into(),
    }
}

pub async fn create_site(s: &AppState, user: &User, name: &str) -> AppResult<Build> {
    let id = new_id();
    let dir = site_dir(&s.cfg.data_dir, &user.username, &id);
    tokio::fs::create_dir_all(&dir).await.map_err(anyhow::Error::from)?;
    let made = async {
        git(&dir, &["init", "--quiet", "-b", "main"]).await?;
        git(&dir, &["commit", "--quiet", "--allow-empty", "-m", "Start"]).await
    }
    .await;
    if let Err(e) = made {
        let _ = tokio::fs::remove_dir_all(root(&s.cfg.data_dir, &user.username, &id)).await;
        return Err(anyhow::anyhow!("starting a site: {e}").into());
    }
    insert(&s.db, &id, &user.id, name, "site", None, "main", None).await
}

#[allow(clippy::too_many_arguments)]
pub async fn insert(db: &SqlitePool, id: &str, user_id: &str, name: &str, kind: &str, repo: Option<&str>, branch: &str, work: Option<&str>) -> AppResult<Build> {
    let t = now();
    sqlx::query("INSERT INTO builds (id, user_id, name, kind, preview_key, repo, branch, work_branch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id)
        .bind(user_id)
        .bind(name)
        .bind(kind)
        .bind(random_token())
        .bind(repo)
        .bind(branch)
        .bind(work)
        .bind(t)
        .bind(t)
        .execute(db)
        .await?;
    any(db, id).await
}

/// The project's newest chat, or a new one if it has none (say it was deleted).
pub async fn chat_for(db: &SqlitePool, b: &Build) -> AppResult<String> {
    let found: Option<String> = sqlx::query_scalar("SELECT id FROM chats WHERE build_id = ? ORDER BY created_at DESC, id DESC LIMIT 1")
        .bind(&b.id)
        .fetch_optional(db)
        .await?;
    if let Some(id) = found {
        return Ok(id);
    }
    let chat = store::create_chat(db, &b.user_id, &b.name).await?;
    sqlx::query("UPDATE chats SET build_id = ? WHERE id = ?").bind(&b.id).bind(&chat.id).execute(db).await?;
    Ok(chat.id)
}

// ---------- Saving and undo (used here for sites, in the container for apps) ----------

/// Keep everything changed since the last save, as one step. False if nothing changed.
pub async fn commit(dir: &Path, message: &str) -> Result<bool, String> {
    git(dir, &["add", "-A"]).await?;
    if git(dir, &["status", "--porcelain"]).await?.trim().is_empty() {
        return Ok(false);
    }
    // One line, so a message can't carry the "Restores" note Undo looks for.
    git(dir, &["commit", "--quiet", "-m", &title_from(message)]).await?;
    Ok(true)
}

/// The step the files are at now: the newest one or, after an undo, the one
/// it went back to (which may itself have been an undo).
async fn at(dir: &Path) -> Result<String, String> {
    let mut at = git(dir, &["rev-parse", "HEAD"]).await?.trim().to_string();
    // Each hop goes to an ancestor, so this ends.
    loop {
        let to = git(dir, &["log", "-1", "--format=%(trailers:key=Restores,valueonly)", &at]).await?.trim().to_string();
        let real = to.len() == 40 && to != at && to.chars().all(|c| c.is_ascii_hexdigit()) && git(dir, &["merge-base", "--is-ancestor", &to, &at]).await.is_ok();
        if !real {
            return Ok(at);
        }
        at = to;
    }
}

/// The step Undo would go back to, if there is one. `floor` is where the
/// work started (an app's main branch); a site's is its first commit.
pub async fn undo_target(dir: &Path, floor: Option<&str>) -> Option<String> {
    let at = at(dir).await.ok()?;
    if let Some(f) = floor {
        let base = git(dir, &["merge-base", "HEAD", f]).await.ok()?;
        if base.trim() == at {
            return None;
        }
    }
    git(dir, &["rev-parse", "--verify", "--quiet", &format!("{at}^")]).await.ok().map(|t| t.trim().to_string())
}

/// Go back one step. It's a new commit, so nothing is lost and nothing is
/// ever force-pushed.
pub async fn undo(dir: &Path, floor: Option<&str>) -> Result<(), String> {
    commit(dir, "Changes").await?;
    let to = undo_target(dir, floor).await.ok_or("There's nothing to undo.")?;
    git(dir, &["read-tree", "-u", "--reset", &to]).await?;
    git(dir, &["commit", "--quiet", "--allow-empty", "-m", &format!("Undo\n\nRestores: {to}")]).await?;
    Ok(())
}

// ---------- The tools a reply gets ----------

fn site_tools() -> Vec<ToolDef> {
    let mut t: Vec<ToolDef> = crate::folders::tools().into_iter().filter(|t| t.name != "run_command").collect();
    t.push(ToolDef {
        name: "delete_file".into(),
        description: "Delete one file from the website.".into(),
        group: "change".into(),
        schema: json!({ "type": "object", "properties": { "path": { "type": "string" } }, "required": ["path"] }),
    });
    t.push(ToolDef {
        name: "use_picture".into(),
        description: "Put a picture the person sent in this chat into the website, so a page can show it.".into(),
        group: "change".into(),
        schema: json!({ "type": "object", "properties": {
            "name": { "type": "string", "description": "The picture's name, as it was sent." },
            "path": { "type": "string", "description": "Where to save it, like images/cake.jpg" } }, "required": ["name", "path"] }),
    });
    t
}

fn connector(b: &Build, hint: String) -> Connector {
    Connector {
        id: format!("build:{}", b.id),
        user_id: b.user_id.clone(),
        kind: "build".into(),
        name: b.name.clone(),
        config: json!({ "hint": hint }).to_string(),
        secret: None,
        tools: "[]".into(),
        policy: "{}".into(),
        shared: "[]".into(),
        auto_on: "[]".into(),
        status: "ok".into(),
        error: None,
        last_used: None,
        created_at: 0,
        updated_at: 0,
    }
}

pub async fn live(s: &AppState, user: &User, b: &Build) -> AppResult<Vec<Live>> {
    let (tools, hint) = if b.is_app() {
        let notes = worker::ask(b, Op::Look).await.map_err(|e| AppError::bad("worker", e))?;
        (crate::folders::tools(), app_hint(b, notes.as_str().unwrap_or("")))
    } else {
        let dir = site_dir(&s.cfg.data_dir, &user.username, &b.id);
        let files = git(&dir, &["ls-files"]).await.unwrap_or_default();
        let mut pictures: Vec<String> = sqlx::query_scalar("SELECT f.name FROM files f JOIN chats c ON c.id = f.chat_id WHERE c.build_id = ? AND f.mime LIKE 'image/%'")
            .bind(&b.id)
            .fetch_all(&s.db)
            .await?;
        pictures.dedup();
        (site_tools(), site_hint(user, b, files.trim(), &pictures))
    };
    let c = connector(b, hint);
    // Nothing asks first. A site's tools only touch its own files, and an
    // app's run in a container of their own; work only leaves when the person
    // presses the button.
    Ok(tools.into_iter().map(|tool| Live { llm_name: tool.name.clone(), connector: c.clone(), tool, rule: "allow" }).collect())
}

fn site_hint(user: &User, b: &Build, files: &str, pictures: &[String]) -> String {
    let who = match (user.role == Role::Kid, user.age) {
        (true, Some(age)) => format!("{}, who is {age}", user.display_name),
        (true, None) => format!("{}, a child", user.display_name),
        _ => user.display_name.clone(),
    };
    let mut h = format!(
        "You're building a website or web app called \"{}\" with {who}. A preview beside this chat shows it as you change it.\n\
         - Make changes with the file tools straight away. Never paste code into the chat, and don't make artifacts here.\n\
         - Use plain HTML, CSS and JavaScript files. index.html is the home page. Give each page its own .html file, \
         and share one style.css. Link files with relative paths (style.css, not /style.css).\n\
         - There's no build step, server or internet: no npm, frameworks, CDNs, web fonts, or links to outside pictures. Draw with CSS, SVG or emoji, or use pictures they sent.\n\
         - Read a file before you change it. Use edit_file for small changes and write_file for new files.\n\
         - Make it look good: a clear idea, readable text, good spacing, strong contrast, and it must work on a phone.\n\
         - Build a good first version instead of asking lots of questions. Never invent real facts such as prices, phone numbers or reviews: \
         use an obvious placeholder and say so.\n\
         - Buttons and forms can't send anything anywhere. Say so if they ask for that.\n\
         - Finish with one or two friendly sentences saying what changed, in everyday words, with no code or file names, and one idea for what to do next.",
        b.name
    );
    if user.role == Role::Kid {
        h.push_str("\n- Use short words and sentences. Never put a full name, address, school, phone number or photo of a person on a page.");
    }
    h.push_str(&if files.is_empty() { "\n\nThere are no files yet.".to_string() } else { format!("\n\nFiles so far:\n{}", files.lines().take(200).collect::<Vec<_>>().join("\n")) });
    if !pictures.is_empty() {
        h.push_str(&format!("\n\nPictures they've sent: {}", pictures.join(", ")));
    }
    h
}

fn app_hint(b: &Build, notes: &str) -> String {
    format!(
        "You're working on the code of {}, on a branch of its own. It's checked out in a separate container where you can run \
         anything the project needs: installs, builds and tests. Commands stop after 15 minutes.\n\
         - Look before you change anything. Make small, exact edits that match the project's style.\n\
         - Run the project's own checks and tests for what you changed, and fix what fails.\n\
         - Don't use git to commit, switch branches or push: Quill saves each reply itself, and the person sends the work for review with a button.\n\
         - Don't change files under .github/workflows. GitHub will refuse the work.\n\
         - Finish with a short, plain summary: what changed, what you checked, and anything you couldn't.\n\n{notes}",
        b.repo.as_deref().unwrap_or(&b.name)
    )
}

/// What a step is called beside the chat.
pub fn label(tool: &str, args: &Value) -> String {
    let short = |k: &str| -> String { args[k].as_str().unwrap_or("").chars().take(120).collect() };
    match tool {
        "list_files" => "Looked at the files".into(),
        "read_file" => format!("Read {}", short("path")),
        "search" => "Searched the files".into(),
        "write_file" => format!("Wrote {}", short("path")),
        "edit_file" => format!("Changed {}", short("path")),
        "delete_file" => format!("Deleted {}", short("path")),
        "use_picture" => format!("Added the picture {}", short("name")),
        "run_command" => short("command"),
        _ => tool.into(),
    }
}

const CAP: usize = 16_000;

pub async fn call(s: &AppState, user: &User, chat_id: &str, tool: &str, args: &Value) -> Result<String, String> {
    let b = of_chat(&s.db, chat_id).await.ok().flatten().ok_or("This project is gone.")?;
    let out = if b.is_app() {
        store::audit(&s.db, Some(&user.id), "build.tool", b.repo.as_deref(), Some(&crate::connectors::summary(tool, args))).await;
        let v = worker::ask(&b, Op::Tool { tool: tool.into(), args: args.clone() }).await?;
        v.as_str().unwrap_or_default().to_string()
    } else {
        let dir = site_dir(&s.cfg.data_dir, &user.username, &b.id);
        match tool {
            "use_picture" => use_picture(s, user, &b, &dir, args).await?,
            "delete_file" => {
                let p = inside(&dir, args["path"].as_str().unwrap_or("")).ok_or("There's no file with that name.")?;
                if !p.is_file() {
                    return Err("There's no file with that name.".into());
                }
                tokio::fs::remove_file(&p).await.map_err(|e| e.to_string())?;
                "Deleted.".into()
            }
            // Sites never run commands, whatever the model asks for.
            "list_files" | "read_file" | "search" | "edit_file" | "write_file" => {
                let real = dir.canonicalize().map_err(|_| "This project's files are missing.")?;
                crate::folders::call(&json!({ "folders": [real] }), tool, args).await?
            }
            _ => return Err("There's no tool with that name.".into()),
        }
    };
    if out.len() <= CAP {
        return Ok(out);
    }
    let mut cut = CAP;
    while !out.is_char_boundary(cut) {
        cut -= 1;
    }
    Ok(format!("{}\n… (cut short; read on with start_line)", &out[..cut]))
}

async fn use_picture(s: &AppState, user: &User, b: &Build, dir: &Path, args: &Value) -> Result<String, String> {
    let name = args["name"].as_str().unwrap_or("").trim();
    let path = args["path"].as_str().unwrap_or("").trim().trim_start_matches("./");
    if !clean_rel(path) {
        return Err("Save it somewhere like images/photo.jpg.".into());
    }
    let found: Option<(String, String)> = sqlx::query_as(
        "SELECT f.id, f.mime FROM files f JOIN chats c ON c.id = f.chat_id
         WHERE c.build_id = ? AND f.user_id = ? AND f.mime LIKE 'image/%' AND f.name = ? ORDER BY f.created_at DESC LIMIT 1",
    )
    .bind(&b.id)
    .bind(&user.id)
    .bind(name)
    .fetch_optional(&s.db)
    .await
    .map_err(|e| e.to_string())?;
    let (id, mime) = found.ok_or("They haven't sent a picture with that name.")?;
    // The name has to match what the picture is, or browsers won't show it.
    let ext = mime.strip_prefix("image/").unwrap_or("jpeg").replace("jpeg", "jpg");
    let path = Path::new(path).with_extension(&ext);
    let to = dir.join(&path);
    if let Some(p) = to.parent() {
        tokio::fs::create_dir_all(p).await.map_err(|e| e.to_string())?;
    }
    tokio::fs::copy(files::path(&s.cfg.data_dir, &user.username, &id), &to).await.map_err(|_| "That picture couldn't be read.")?;
    Ok(format!("Saved as {}.", path.display()))
}

/// A plain relative path: no "..", nothing hidden (which covers .git).
fn clean_rel(rel: &str) -> bool {
    !rel.is_empty() && !rel.contains('\\') && Path::new(rel).components().all(|c| matches!(c, Component::Normal(n) if !n.to_string_lossy().starts_with('.')))
}

/// A real path inside a site, or None. Links that lead out don't count.
pub fn inside(dir: &Path, rel: &str) -> Option<PathBuf> {
    if !clean_rel(rel) {
        return None;
    }
    let real = dir.join(rel).canonicalize().ok()?;
    real.starts_with(dir.canonicalize().ok()?).then_some(real)
}

/// Keep a long run of steps inside the model's memory: the contents of files
/// read and written a while ago go first.
pub fn trim(convo: &mut [Value], ctx: usize) {
    let budget = ctx * 3 * 7 / 10;
    let size = |c: &[Value]| c.iter().map(|m| m["content"].as_str().map_or(0, str::len) + if m["tool_calls"].is_null() { 0 } else { m["tool_calls"].to_string().len() }).sum::<usize>();
    let keep_from = convo.len().saturating_sub(5);
    for i in 1..keep_from {
        if size(convo) <= budget {
            return;
        }
        let m = &mut convo[i];
        if m["role"] == "tool" && m["content"].as_str().is_some_and(|t| t.len() > 200) {
            m["content"] = json!("(Left out to save room. Read it again if you need it.)");
        }
        for call in m["tool_calls"].as_array_mut().into_iter().flatten() {
            let Some(mut args) = call["function"]["arguments"].as_str().and_then(|a| serde_json::from_str::<Value>(a).ok()) else { continue };
            for k in ["content", "old_text", "new_text"] {
                if args[k].as_str().is_some_and(|t| t.len() > 200) {
                    args[k] = json!("(left out to save room)");
                }
            }
            call["function"]["arguments"] = json!(args.to_string());
        }
    }
}

/// After a reply: keep what changed as one step, then save it to GitHub.
pub async fn after_reply(s: &AppState, user: &User, b: &Build, asked: &str) {
    let r = if b.is_app() {
        worker::ask(b, Op::Commit { message: asked.into() }).await.map(|v| v == json!(true))
    } else {
        // A kid's words stay at home: saves to GitHub don't quote them.
        let message = if user.role == Role::Kid { "Update" } else { asked };
        commit(&site_dir(&s.cfg.data_dir, &user.username, &b.id), message).await
    };
    match r {
        Ok(true) => {
            let _ = sqlx::query("UPDATE builds SET updated_at = ? WHERE id = ?").bind(now()).bind(&b.id).execute(&s.db).await;
            if !b.is_app() {
                tokio::spawn(crate::github_app::save_site(s.clone(), user.username.clone(), b.id.clone()));
            }
        }
        Ok(false) => {}
        Err(e) => tracing::warn!(build = %b.id, "couldn't keep a step: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn site() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        git(d.path(), &["init", "--quiet", "-b", "main"]).await.unwrap();
        git(d.path(), &["commit", "--quiet", "--allow-empty", "-m", "Start"]).await.unwrap();
        d
    }

    #[tokio::test]
    async fn undo_steps_back_again_and_again() {
        let d = site().await;
        let page = d.path().join("index.html");
        assert!(undo_target(d.path(), None).await.is_none(), "a new site has nothing to undo");
        for v in ["one", "two", "three"] {
            std::fs::write(&page, v).unwrap();
            assert!(commit(d.path(), &format!("Make it {v}")).await.unwrap());
        }
        assert!(!commit(d.path(), "nothing").await.unwrap());
        undo(d.path(), None).await.unwrap();
        assert_eq!(std::fs::read_to_string(&page).unwrap(), "two");
        undo(d.path(), None).await.unwrap();
        assert_eq!(std::fs::read_to_string(&page).unwrap(), "one");
        // A change after an undo is undone back to where the undo left it.
        std::fs::write(&page, "four").unwrap();
        commit(d.path(), "Make it four").await.unwrap();
        undo(d.path(), None).await.unwrap();
        assert_eq!(std::fs::read_to_string(&page).unwrap(), "one");
        undo(d.path(), None).await.unwrap();
        assert!(!page.exists());
        assert!(undo(d.path(), None).await.is_err());
    }

    #[tokio::test]
    async fn a_message_cannot_fake_an_undo() {
        let d = site().await;
        let start = git(d.path(), &["rev-parse", "HEAD"]).await.unwrap().trim().to_string();
        std::fs::write(d.path().join("a.html"), "a").unwrap();
        commit(d.path(), &format!("Hi\n\nRestores: {start}")).await.unwrap();
        assert_eq!(undo_target(d.path(), None).await.unwrap(), start);
        assert_eq!(at(d.path()).await.unwrap(), git(d.path(), &["rev-parse", "HEAD"]).await.unwrap().trim());
    }

    #[test]
    fn projects_get_short_names() {
        assert_eq!(clean_name("Make a game where I catch falling stars."), "Game where I catch falling stars");
        assert_eq!(clean_name("please make me an élan page!"), "Élan page");
        assert_eq!(clean_name("Anna's bakery"), "Anna's bakery");
        assert_eq!(clean_name("  "), "My project");
    }

    #[test]
    fn only_plain_files_inside() {
        let d = tempfile::tempdir().unwrap();
        let s = d.path().join("site");
        std::fs::create_dir_all(s.join(".git")).unwrap();
        std::fs::write(s.join(".git/config"), "x").unwrap();
        std::fs::write(s.join("index.html"), "x").unwrap();
        std::fs::write(d.path().join("secret"), "x").unwrap();
        std::os::unix::fs::symlink(d.path().join("secret"), s.join("link")).unwrap();
        assert!(inside(&s, "index.html").is_some());
        for bad in [".git/config", "../secret", "link", "/etc/passwd", "", "a/../../secret"] {
            assert!(inside(&s, bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn trimming_keeps_the_newest_steps_and_valid_arguments() {
        let big = "x".repeat(4000);
        let mut c = vec![json!({"role":"system","content":"s"}), json!({"role":"user","content":"u"})];
        for i in 0..6 {
            c.push(json!({"role":"assistant","content":"","tool_calls":[{"id":i.to_string(),"type":"function","function":{"name":"write_file","arguments":json!({"path":"a","content":big}).to_string()}}]}));
            c.push(json!({"role":"tool","tool_call_id":i.to_string(),"content":big}));
        }
        trim(&mut c, 4000);
        let args: Value = serde_json::from_str(c[2]["tool_calls"][0]["function"]["arguments"].as_str().unwrap()).unwrap();
        assert_eq!(args["path"], "a");
        assert!(args["content"].as_str().unwrap().len() < 100);
        assert_eq!(c.last().unwrap()["content"].as_str().unwrap().len(), 4000);
    }
}
