//! Code mode: projects, tasks and the agent that works on them.
//!
//! A project is a git repository in its owner's folder
//! (`users/<name>/code/<project id>/repo`). Each task gets its own git
//! worktree on a `quill/<task>` branch, so nothing touches the project until
//! the person presses Apply, which squashes the task onto the project's
//! branch as one commit. That commit is the undo point.
//!
//! The agent is a loop of model steps with tools (read, search, write, edit,
//! run a command, ask, finish). Whenever it needs the person (a command to
//! approve, a question, a plan to check) the loop saves the conversation and
//! stops; their answer starts a new run that carries on from there. So a
//! restart never loses a task: it just waits for "Continue".

use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use serde::Serialize;
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tokio::{process::Command, sync::Semaphore};

use crate::{
    connectors,
    error::{AppError, AppResult},
    llm::{self, ToolCall},
    routes::chat_tools::Live,
    state::AppState,
    store,
    util::now,
};

/// Code tasks working at once, so family chats stay quick.
pub const AT_ONCE: usize = 2;
const MAX_STEPS: i64 = 40;
const OUTPUT_CAP: usize = 12_000;
const CMD_TIMEOUT: Duration = Duration::from_secs(180);

pub struct Runner {
    pub gate: Arc<Semaphore>,
    stops: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl Runner {
    pub fn new() -> Self {
        Self { gate: Arc::new(Semaphore::new(AT_ONCE)), stops: Mutex::default() }
    }
    pub fn stop(&self, id: &str) {
        if let Some(f) = self.stops.lock().unwrap().get(id) {
            f.store(true, Ordering::Relaxed);
        }
    }
    pub fn working(&self) -> usize {
        AT_ONCE - self.gate.available_permits()
    }
}

// ---------- Records ----------

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Project {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub description: String,
    pub branch: String,
    pub allow_cmds: String,
    pub deny_cmds: String,
    pub hidden: String,
    pub connectors: String,
    /// A folder on this computer (desktop Quill), or None for a project in
    /// Quill's own data folder.
    pub folder: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Project {
    pub fn list(field: &str) -> Vec<String> {
        serde_json::from_str(field).unwrap_or_default()
    }
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Task {
    pub id: String,
    pub project_id: String,
    pub user_id: String,
    pub title: String,
    pub prompt: String,
    pub plan_first: bool,
    pub status: String,
    pub plan: Option<String>,
    pub summary: Option<String>,
    pub question: Option<String>,
    pub pending: Option<String>,
    #[serde(skip)]
    pub convo: String,
    pub base_commit: Option<String>,
    pub applied_commit: Option<String>,
    pub undone: bool,
    pub files: i64,
    pub adds: i64,
    pub dels: i64,
    pub steps: i64,
    pub prompt_tokens: Option<i64>,
    pub error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

pub fn root(data_dir: &Path, username: &str, project_id: &str) -> PathBuf {
    data_dir.join("users").join(username.to_lowercase()).join("code").join(project_id)
}
pub fn repo_dir(data_dir: &Path, username: &str, project_id: &str) -> PathBuf {
    root(data_dir, username, project_id).join("repo")
}
/// Where a project's files are: its linked folder, or Quill's own copy.
pub fn repo_for(data_dir: &Path, username: &str, p: &Project) -> PathBuf {
    match &p.folder {
        Some(f) => PathBuf::from(f),
        None => repo_dir(data_dir, username, &p.id),
    }
}
pub fn task_dir(data_dir: &Path, username: &str, project_id: &str, task_id: &str) -> PathBuf {
    root(data_dir, username, project_id).join("tasks").join(task_id)
}
fn branch_for(task_id: &str) -> String {
    format!("quill/{}", &task_id[task_id.len().saturating_sub(12)..])
}

pub async fn project(db: &SqlitePool, user_id: &str, id: &str) -> AppResult<Project> {
    sqlx::query_as("SELECT * FROM code_projects WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)
}

pub async fn task(db: &SqlitePool, user_id: &str, id: &str) -> AppResult<Task> {
    sqlx::query_as("SELECT * FROM code_tasks WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)
}

pub async fn event(db: &SqlitePool, task_id: &str, kind: &str, data: Value) {
    let _ = sqlx::query("INSERT INTO code_events (task_id, kind, data, created_at) VALUES (?, ?, ?, ?)")
        .bind(task_id)
        .bind(kind)
        .bind(data.to_string())
        .bind(now())
        .execute(db)
        .await;
}

async fn set_status(db: &SqlitePool, id: &str, status: &str) {
    let _ = sqlx::query("UPDATE code_tasks SET status = ?, updated_at = ? WHERE id = ?")
        .bind(status)
        .bind(now())
        .bind(id)
        .execute(db)
        .await;
}

/// After a restart nothing is running: tasks that were mid-way wait for Continue.
pub async fn recover(db: &SqlitePool) {
    let _ = sqlx::query(
        "UPDATE code_tasks SET status = 'stopped', error = 'Quill restarted while this was running.'
         WHERE status IN ('queued', 'planning', 'working')",
    )
    .execute(db)
    .await;
}

// ---------- git ----------

pub async fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    git_as(dir, args, true).await
}

/// Git in a project: in a linked folder, commits carry the person's own git
/// name when they have one set; elsewhere they're Quill's.
pub async fn git_for(p: &Project, dir: &Path, args: &[&str]) -> Result<String, String> {
    let quill = p.folder.is_none() || git_as(dir, &["config", "user.email"], false).await.map(|e| e.trim().is_empty()).unwrap_or(true);
    git_as(dir, args, quill).await
}

async fn git_as(dir: &Path, args: &[&str], quill: bool) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(dir);
    if quill {
        cmd.args(["-c", "user.name=Quill", "-c", "user.email=quill@home.local", "-c", "commit.gpgsign=false"]);
    }
    let out = cmd
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|e| format!("git isn't installed on the server ({e})"))?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    if out.status.success() {
        Ok(text)
    } else {
        Err(format!("{}{}", String::from_utf8_lossy(&out.stderr), text).trim().to_string())
    }
}

/// Link a folder on this computer as a project (desktop Quill). A folder that
/// isn't a git repository yet gets one, with everything in it as the first
/// commit. Returns the repository's top folder and its current branch.
pub async fn link_folder(folder: &str) -> Result<(PathBuf, String), String> {
    let dir = PathBuf::from(folder.trim());
    if !dir.is_absolute() {
        return Err("Pick a folder on this computer.".into());
    }
    let dir = tokio::fs::canonicalize(&dir).await.map_err(|_| "That folder doesn't exist.".to_string())?;
    if !dir.is_dir() {
        return Err("That's a file, not a folder.".into());
    }
    let top = match git_as(&dir, &["rev-parse", "--show-toplevel"], false).await {
        Ok(t) => PathBuf::from(t.trim()),
        Err(_) => {
            git_as(&dir, &["init", "--quiet", "-b", "main"], false).await?;
            dir.clone()
        }
    };
    if git_as(&top, &["rev-parse", "--verify", "--quiet", "HEAD"], false).await.is_err() {
        // A repository with no commits yet: worktrees need one to start from.
        git(&top, &["add", "-A"]).await?;
        git(&top, &["commit", "--quiet", "--allow-empty", "-m", "Start tracking with Quill"]).await?;
    }
    let branch = git_as(&top, &["rev-parse", "--abbrev-ref", "HEAD"], false).await?.trim().to_string();
    if branch.is_empty() || branch == "HEAD" {
        return Err("The folder's repository isn't on a branch. Check out a branch first.".into());
    }
    Ok((top, branch))
}

/// A new project: an empty repository, a starter, or a copy of a git link.
pub async fn create_repo(dir: &Path, name: &str, description: &str, start: &str, git_url: Option<&str>) -> Result<String, String> {
    tokio::fs::create_dir_all(dir.parent().unwrap()).await.map_err(|e| e.to_string())?;
    if let Some(url) = git_url.filter(|u| !u.trim().is_empty()) {
        let url = url.trim();
        if !(url.starts_with("https://") || url.starts_with("http://") || url.starts_with("git@")) {
            return Err("Use an https:// or git@ link.".into());
        }
        let parent = dir.parent().unwrap();
        git(parent, &["clone", "--quiet", url, "repo"]).await?;
        let branch = git(dir, &["rev-parse", "--abbrev-ref", "HEAD"]).await?.trim().to_string();
        return Ok(if branch.is_empty() || branch == "HEAD" { "main".into() } else { branch });
    }
    tokio::fs::create_dir_all(dir).await.map_err(|e| e.to_string())?;
    git(dir, &["init", "--quiet", "-b", "main"]).await?;
    let notes = format!(
        "# {name}\n\n{}\n\n## Rules\n- Keep it simple and readable.\n",
        if description.trim().is_empty() { "What this project is for." } else { description.trim() }
    );
    tokio::fs::write(dir.join("QUILL.md"), notes).await.map_err(|e| e.to_string())?;
    match start {
        "web" => {
            tokio::fs::write(
                dir.join("index.html"),
                format!("<!doctype html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"utf-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n  <title>{name}</title>\n  <link rel=\"stylesheet\" href=\"style.css\">\n</head>\n<body>\n  <h1>{name}</h1>\n  <script src=\"app.js\"></script>\n</body>\n</html>\n"),
            )
            .await
            .map_err(|e| e.to_string())?;
            tokio::fs::write(dir.join("style.css"), "body { font-family: system-ui, sans-serif; margin: 2rem; }\n").await.map_err(|e| e.to_string())?;
            tokio::fs::write(dir.join("app.js"), "// Your code goes here.\n").await.map_err(|e| e.to_string())?;
        }
        "python" => {
            tokio::fs::write(dir.join("main.py"), "def main():\n    print(\"Hello from Quill\")\n\n\nif __name__ == \"__main__\":\n    main()\n").await.map_err(|e| e.to_string())?;
        }
        _ => {}
    }
    git(dir, &["add", "-A"]).await?;
    git(dir, &["commit", "--quiet", "-m", "Start the project"]).await?;
    Ok("main".into())
}

async fn ensure_worktree(repo: &Path, wt: &Path, branch: &str, task_id: &str) -> Result<String, String> {
    if wt.join(".git").exists() {
        return Ok(git(wt, &["rev-parse", "HEAD"]).await?.trim().to_string());
    }
    let base = git(repo, &["rev-parse", branch]).await?.trim().to_string();
    tokio::fs::create_dir_all(wt.parent().unwrap()).await.map_err(|e| e.to_string())?;
    let _ = git(repo, &["worktree", "prune"]).await;
    git(repo, &["worktree", "add", "--quiet", "-B", &branch_for(task_id), &wt.to_string_lossy(), &base]).await?;
    Ok(base)
}

pub async fn remove_worktree(repo: &Path, wt: &Path, task_id: &str) {
    let _ = git(repo, &["worktree", "remove", "--force", &wt.to_string_lossy()]).await;
    let _ = tokio::fs::remove_dir_all(wt).await;
    let _ = git(repo, &["worktree", "prune"]).await;
    let _ = git(repo, &["branch", "-D", &branch_for(task_id)]).await;
}

#[derive(Debug, Serialize)]
pub struct FileDiff {
    pub path: String,
    pub adds: i64,
    pub dels: i64,
    pub patch: String,
}

/// What the task changed, file by file.
pub async fn diff(wt: &Path, base: &str) -> Vec<FileDiff> {
    let Ok(stat) = git(wt, &["diff", "--numstat", base, "HEAD"]).await else { return vec![] };
    let mut out = vec![];
    let mut budget = 300_000usize;
    for line in stat.lines() {
        let mut parts = line.splitn(3, '\t');
        let (a, d, p) = (parts.next().unwrap_or("0"), parts.next().unwrap_or("0"), parts.next().unwrap_or(""));
        if p.is_empty() {
            continue;
        }
        let patch = if budget > 0 {
            git(wt, &["diff", base, "HEAD", "--", p]).await.unwrap_or_default()
        } else {
            String::new()
        };
        let patch: String = patch.chars().take(budget.min(80_000)).collect();
        budget = budget.saturating_sub(patch.len());
        out.push(FileDiff { path: p.to_string(), adds: a.parse().unwrap_or(0), dels: d.parse().unwrap_or(0), patch });
    }
    out
}

// ---------- Files the agent may touch ----------

fn hidden(rel: &str, rules: &[String]) -> bool {
    let rel = rel.trim_start_matches("./");
    if rel == ".git" || rel.starts_with(".git/") {
        return true;
    }
    let name = rel.rsplit('/').next().unwrap_or(rel);
    rules.iter().any(|r| {
        let r = r.trim();
        if r.is_empty() {
            false
        } else if let Some(dir) = r.strip_suffix('/') {
            rel == dir || rel.starts_with(&format!("{dir}/")) || rel.contains(&format!("/{dir}/"))
        } else if let Some(ext) = r.strip_prefix('*') {
            name.ends_with(ext)
        } else {
            rel == r || name == r
        }
    })
}

/// A path inside the task's folder, or a plain-words reason it isn't allowed.
fn resolve(root: &Path, rel: &str, rules: &[String]) -> Result<PathBuf, String> {
    let rel = rel.trim().trim_start_matches("./");
    if rel.is_empty() {
        return Err("No file path given.".into());
    }
    let p = Path::new(rel);
    if p.is_absolute() || p.components().any(|c| matches!(c, Component::ParentDir | Component::Prefix(_))) {
        return Err("Only files inside the project can be used.".into());
    }
    if hidden(rel, rules) {
        return Err(format!("{rel} is private. Quill can't open it."));
    }
    let full = root.join(p);
    // A link that points outside the project is refused too.
    let mut probe = full.clone();
    while !probe.exists() {
        if !probe.pop() {
            break;
        }
    }
    if let (Ok(real), Ok(top)) = (probe.canonicalize(), root.canonicalize()) {
        if !real.starts_with(&top) {
            return Err("That path leads outside the project.".into());
        }
    }
    Ok(full)
}

fn cap(s: &str, n: usize) -> String {
    if s.len() <= n {
        return s.to_string();
    }
    let mut cut = n;
    while !s.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}\n… ({} more characters cut)", &s[..cut], s.len() - cut)
}

async fn list_files(root: &Path, under: &str, rules: &[String]) -> String {
    let out = git(root, &["ls-files", "--cached", "--others", "--exclude-standard"]).await.unwrap_or_default();
    let under = under.trim().trim_start_matches("./").trim_end_matches('/');
    let files: Vec<&str> = out
        .lines()
        .filter(|f| under.is_empty() || f.starts_with(&format!("{under}/")) || *f == under)
        .filter(|f| !hidden(f, rules))
        .collect();
    if files.is_empty() {
        return "No files.".into();
    }
    let n = files.len();
    let mut s = files.into_iter().take(400).collect::<Vec<_>>().join("\n");
    if n > 400 {
        s.push_str(&format!("\n… and {} more", n - 400));
    }
    s
}

async fn search(root: &Path, query: &str, rules: &[String]) -> String {
    let q = query.to_lowercase();
    if q.trim().is_empty() {
        return "Nothing to search for.".into();
    }
    let list = git(root, &["ls-files", "--cached", "--others", "--exclude-standard"]).await.unwrap_or_default();
    let mut hits = vec![];
    for f in list.lines().filter(|f| !hidden(f, rules)).take(3000) {
        let Ok(text) = tokio::fs::read_to_string(root.join(f)).await else { continue };
        for (i, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(&q) {
                hits.push(format!("{f}:{}: {}", i + 1, line.trim().chars().take(200).collect::<String>()));
                if hits.len() >= 60 {
                    return hits.join("\n") + "\n… (more matches cut)";
                }
            }
        }
    }
    if hits.is_empty() { format!("No matches for \"{query}\".") } else { hits.join("\n") }
}

// ---------- Commands ----------

const ALWAYS_BLOCKED: &[&str] = &["rm -rf /", "rm -rf ~", "mkfs", ":(){", "shutdown", "reboot", "poweroff", "> /dev/sd", "dd if="];

fn norm(cmd: &str) -> String {
    cmd.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub enum Verdict {
    Run,
    Ask,
    Blocked(String),
}

pub fn judge(cmd: &str, allow: &[String], deny: &[String]) -> Verdict {
    let c = norm(cmd);
    for d in ALWAYS_BLOCKED.iter().map(|s| s.to_string()).chain(deny.iter().map(|d| norm(d))) {
        if !d.is_empty() && c.contains(&d) {
            return Verdict::Blocked(d);
        }
    }
    // Chained commands are only pre-approved if every part is.
    let parts: Vec<String> = c.split(['&', '|', ';']).map(norm).filter(|p| !p.is_empty()).collect();
    let ok = |p: &str| allow.iter().map(|a| norm(a)).any(|a| !a.is_empty() && (p == a || p.starts_with(&format!("{a} "))));
    if !parts.is_empty() && parts.iter().all(|p| ok(p)) && !c.contains('`') && !c.contains("$(") && !c.contains('>') {
        Verdict::Run
    } else {
        Verdict::Ask
    }
}

/// Only on someone's own computer. On the home server a command would run
/// beside the family's data, so there it's refused (see worker.rs).
pub const NO_COMMANDS: &str = "Commands don't run on the home server. Finish without them, and say what you couldn't check.";

async fn run_command(root: &Path, cmd: &str) -> (bool, String) {
    let child = Command::new("bash")
        .arg("-c")
        .arg(cmd)
        .current_dir(root)
        .env_clear()
        .env("PATH", std::env::var("PATH").unwrap_or_else(|_| "/usr/local/bin:/usr/bin:/bin".into()))
        .env("HOME", root)
        .env("LANG", "C.UTF-8")
        .env("TERM", "dumb")
        .env("CI", "1")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn();
    let child = match child {
        Ok(c) => c,
        Err(e) => return (false, format!("Couldn't start the command: {e}")),
    };
    match tokio::time::timeout(CMD_TIMEOUT, child.wait_with_output()).await {
        Err(_) => (false, format!("Stopped after {} seconds without finishing.", CMD_TIMEOUT.as_secs())),
        Ok(Err(e)) => (false, format!("The command failed to run: {e}")),
        Ok(Ok(out)) => {
            let mut text = String::from_utf8_lossy(&out.stdout).to_string();
            let err = String::from_utf8_lossy(&out.stderr);
            if !err.trim().is_empty() {
                if !text.is_empty() && !text.ends_with('\n') {
                    text.push('\n');
                }
                text.push_str(&err);
            }
            let code = out.status.code().unwrap_or(-1);
            let ok = out.status.success();
            (ok, format!("{}\n(exit code {code})", cap(text.trim_end(), OUTPUT_CAP)))
        }
    }
}

// ---------- The model's tools ----------

fn tool(name: &str, desc: &str, props: Value, required: &[&str]) -> Value {
    json!({ "type": "function", "function": { "name": name, "description": desc,
        "parameters": { "type": "object", "properties": props, "required": required } } })
}

fn tools(planning: bool) -> Value {
    let mut t = vec![
        tool("list_files", "List the project's files. Optionally only those under a folder.", json!({ "folder": { "type": "string" } }), &[]),
        tool("read_file", "Read a text file from the project.", json!({ "path": { "type": "string" } }), &["path"]),
        tool("search", "Find lines containing some text, across the project.", json!({ "text": { "type": "string" } }), &["text"]),
    ];
    if planning {
        t.push(tool(
            "propose_plan",
            "Give the plan for the person to check before any change is made.",
            json!({ "summary": { "type": "string", "description": "One or two plain sentences." },
                    "steps": { "type": "array", "items": { "type": "string" }, "description": "3-8 short steps." } }),
            &["summary", "steps"],
        ));
    } else {
        t.extend([
            tool("write_file", "Create a file, or replace a whole file.", json!({ "path": { "type": "string" }, "content": { "type": "string" } }), &["path", "content"]),
            tool(
                "edit_file",
                "Replace one exact piece of text in a file. old_text must appear exactly once.",
                json!({ "path": { "type": "string" }, "old_text": { "type": "string" }, "new_text": { "type": "string" } }),
                &["path", "old_text", "new_text"],
            ),
            tool("run_command", "Run a shell command in the project folder, for tests or checks. The person may need to approve it.", json!({ "command": { "type": "string" } }), &["command"]),
            tool("ask_user", "Stop and ask the person a question when you can't decide something yourself.", json!({ "question": { "type": "string" } }), &["question"]),
            tool("finish", "Say you're done. Summarise what changed in one or two plain sentences.", json!({ "summary": { "type": "string" } }), &["summary"]),
        ]);
    }
    Value::Array(t)
}

async fn system_prompt(wt: &Path, p: &Project, planning: bool, rules: &[String], conns: &[String]) -> String {
    let notes = tokio::fs::read_to_string(wt.join("QUILL.md")).await.unwrap_or_default();
    let files = list_files(wt, "", rules).await;
    let mut s = format!(
        "You are Quill, working on the code project \"{}\" on a family's home server. Today is {}.\n\n\
         Work only through the tools. Read before you change anything. Make small, careful changes that match \
         the project's style, and keep code readable for a beginner. Use edit_file for small changes and \
         write_file for new files. Run the project's tests or a quick check when there is a sensible one. \
         Use ask_user instead of guessing when the person's wishes are unclear. Never try to get around a \
         blocked command or a private file.\n\n",
        p.name,
        crate::util::today_string()
    );
    if planning {
        s.push_str("First look around, then call propose_plan. Don't change anything yet.\n\n");
    } else {
        s.push_str("When the work is done, call finish with a short summary.\n\n");
    }
    if !notes.trim().is_empty() {
        s.push_str(&format!("Project notes (QUILL.md):\n{}\n\n", cap(&notes, 6000)));
    }
    if !conns.is_empty() {
        s.push_str(&format!(
            "You can also use tools from these connectors: {}. Use them when the task needs information from \
             those systems instead of guessing, and never put their keys or tokens into the project's files. \
             Some of them check with the person first; if one is turned down, carry on without it.\n\n",
            conns.join(", ")
        ));
    }
    s.push_str(&format!("Files:\n{}", cap(&files, 4000)));
    s
}

/// What the person answered, when a run carries on.
pub enum Resume {
    Fresh,
    StartPlan,
    Approve { allow: bool, always: bool },
    Reply(String),
    Continue,
}

/// Start (or carry on) a task in the background.
pub fn spawn(s: AppState, task_id: String, user: store::User, resume: Resume) {
    tokio::spawn(async move {
        if let Err(e) = run(&s, &task_id, &user, resume).await {
            tracing::warn!(task = %task_id, "code task failed: {e}");
            let _ = sqlx::query("UPDATE code_tasks SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
                .bind(e.to_string())
                .bind(now())
                .bind(&task_id)
                .execute(&s.db)
                .await;
            event(&s.db, &task_id, "error", json!({ "text": e.to_string() })).await;
        }
    });
}

async fn run(s: &AppState, task_id: &str, user: &store::User, resume: Resume) -> AppResult<()> {
    let stop = Arc::new(AtomicBool::new(false));
    s.code.stops.lock().unwrap().insert(task_id.to_string(), stop.clone());
    struct Unregister<'a>(&'a Runner, String);
    impl Drop for Unregister<'_> {
        fn drop(&mut self) {
            self.0.stops.lock().unwrap().remove(&self.1);
        }
    }
    let _unregister = Unregister(&s.code, task_id.to_string());

    set_status(&s.db, task_id, "queued").await;
    let _permit = s.code.gate.clone().acquire_owned().await.map_err(anyhow::Error::from)?;
    let t = task(&s.db, &user.id, task_id).await?;
    let p = project(&s.db, &user.id, &t.project_id).await?;
    let repo = repo_for(&s.cfg.data_dir, &user.username, &p);
    let wt = task_dir(&s.cfg.data_dir, &user.username, &p.id, &t.id);
    let base = ensure_worktree(&repo, &wt, &p.branch, &t.id).await.map_err(|e| AppError::bad("git", e))?;
    if t.base_commit.is_none() {
        sqlx::query("UPDATE code_tasks SET base_commit = ? WHERE id = ?").bind(&base).bind(&t.id).execute(&s.db).await?;
    }
    let base = t.base_commit.clone().unwrap_or(base);
    let rules = Project::list(&p.hidden);
    let mut allow = Project::list(&p.allow_cmds);
    let deny = Project::list(&p.deny_cmds);
    let all_live = crate::routes::chat_tools::live_for(s, user, &Project::list(&p.connectors)).await?;

    let planning = match resume {
        Resume::StartPlan => false,
        _ => t.status == "planning" || (t.plan_first && t.plan.is_none() && matches!(resume, Resume::Fresh)),
    };
    // While planning, only connector tools that look (never change anything).
    let live: Vec<&Live> = all_live.iter().filter(|l| !planning || l.tool.group == "look").collect();
    let mut conn_names: Vec<String> = live.iter().map(|l| l.connector.name.clone()).collect();
    conn_names.dedup();
    let mut convo: Vec<Value> = serde_json::from_str(&t.convo).unwrap_or_default();
    if convo.is_empty() {
        convo.push(json!({ "role": "system", "content": system_prompt(&wt, &p, planning, &rules, &conn_names).await }));
        convo.push(json!({ "role": "user", "content": t.prompt }));
    }
    set_status(&s.db, task_id, if planning { "planning" } else { "working" }).await;
    sqlx::query("UPDATE code_tasks SET error = NULL, question = NULL WHERE id = ?").bind(task_id).execute(&s.db).await?;

    match resume {
        Resume::Fresh | Resume::Continue => {}
        Resume::StartPlan => {
            convo[0] = json!({ "role": "system", "content": system_prompt(&wt, &p, false, &rules, &conn_names).await });
            convo.push(json!({ "role": "user", "content": "The plan looks good. Go ahead and do it now." }));
            event(&s.db, task_id, "note", json!({ "text": "Plan approved" })).await;
        }
        Resume::Reply(text) => {
            convo.push(json!({ "role": "user", "content": text }));
            event(&s.db, task_id, "reply", json!({ "text": text })).await;
        }
        Resume::Approve { allow: yes, always } => {
            let call: Option<ToolCall> = t.pending.as_deref().and_then(|j| serde_json::from_str(j).ok());
            sqlx::query("UPDATE code_tasks SET pending = NULL WHERE id = ?").bind(task_id).execute(&s.db).await?;
            if let Some(l) = call.as_ref().and_then(|c| all_live.iter().find(|l| l.llm_name == c.name)) {
                let call = call.clone().unwrap();
                let summary = connectors::summary(&l.tool.name, &call.args);
                let result = if yes {
                    if always && l.connector.user_id == user.id {
                        let mut policy = l.connector.policy();
                        policy.insert(l.tool.name.clone(), "allow".into());
                        let _ = sqlx::query("UPDATE connectors SET policy = ? WHERE id = ?")
                            .bind(serde_json::to_string(&policy).unwrap())
                            .bind(&l.connector.id)
                            .execute(&s.db)
                            .await;
                    }
                    run_connector(s, user, task_id, l, &call, true).await
                } else {
                    connectors::log(&s.db, &l.connector, &user.id, &l.tool.name, &summary, "denied", None).await;
                    event(&s.db, task_id, "note", json!({ "text": format!("You said no to {}: {summary}", l.connector.name) })).await;
                    "The person said no, so this wasn't run. Carry on without it.".into()
                };
                convo.push(json!({ "role": "tool", "tool_call_id": call.id, "name": call.name, "content": result }));
            } else if let Some(call) = call {
                let cmd = call.args["command"].as_str().unwrap_or("").to_string();
                let result = if yes {
                    if always {
                        allow.push(norm(&cmd));
                        sqlx::query("UPDATE code_projects SET allow_cmds = ?, updated_at = ? WHERE id = ?")
                            .bind(serde_json::to_string(&allow).unwrap())
                            .bind(now())
                            .bind(&p.id)
                            .execute(&s.db)
                            .await?;
                    }
                    let (ok, out) = if s.cfg.desktop { run_command(&wt, &cmd).await } else { (false, NO_COMMANDS.to_string()) };
                    event(&s.db, task_id, "tool", json!({ "name": "run_command", "args": { "command": cmd }, "ok": ok, "output": cap(&out, 4000), "approved": true })).await;
                    out
                } else {
                    event(&s.db, task_id, "note", json!({ "text": format!("You said no to: {cmd}") })).await;
                    "The person said no to this command. Don't run it; find another way or finish.".into()
                };
                convo.push(json!({ "role": "tool", "tool_call_id": call.id, "name": call.name, "content": result }));
            }
        }
    }

    let mut tools_v = tools(planning);
    if let (false, Some(list)) = (s.cfg.desktop, tools_v.as_array_mut()) {
        list.retain(|t| t["function"]["name"] != "run_command");
    }
    if let (Some(list), Value::Array(extra)) = (tools_v.as_array_mut(), crate::routes::chat_tools::tool_specs_ref(&live)) {
        list.extend(extra);
    }
    let mut steps = t.steps;
    let mut warned = false;
    loop {
        if stop.load(Ordering::Relaxed) {
            save(&s.db, task_id, &convo, steps).await;
            set_status(&s.db, task_id, "stopped").await;
            event(&s.db, task_id, "note", json!({ "text": "Stopped" })).await;
            return Ok(());
        }
        if steps >= MAX_STEPS {
            save(&s.db, task_id, &convo, steps).await;
            stuck(&s.db, task_id, "I've taken a lot of steps on this. Should I keep going, or would you like to point me in a direction?").await;
            return Ok(());
        }
        steps += 1;
        let m = store::model_settings(&s.db, &s.cfg).await?;
        trim(&mut convo, s.per_slot(&m).await);
        let turn = {
            let _slot = s.slots.acquire_as(crate::slots::Holder::quill("Code task"), |_| {}).await;
            match llm::chat_tools(&s.http, &llm::Endpoint { base_url: m.base_url.clone(), api_key: m.api_key.clone(), model: m.model.clone(), plain: false, headers: vec![], max_tokens: None }, &convo, &tools_v).await {
                Ok(t) => t,
                Err(e) => {
                    if e.to_string().contains("--jinja") {
                        seen_tools(&s.db, &m.base_url, "unsupported").await;
                    }
                    return Err(e);
                }
            }
        };
        if !turn.calls.is_empty() {
            seen_tools(&s.db, &m.base_url, if turn.via_text { "text" } else { "native" }).await;
            if turn.via_text && !warned {
                warned = true;
                event(&s.db, task_id, "warn", json!({ "text": "The model is writing its tool steps as plain text, which is less reliable. Start llama-server with --jinja for better code tasks." })).await;
            }
        }
        if let Some(n) = turn.prompt_tokens {
            let _ = sqlx::query("UPDATE code_tasks SET prompt_tokens = ? WHERE id = ?").bind(n).bind(task_id).execute(&s.db).await;
        }
        let mut msg = json!({ "role": "assistant", "content": turn.content });
        if !turn.calls.is_empty() {
            msg["tool_calls"] = Value::Array(
                turn.calls
                    .iter()
                    .map(|c| json!({ "id": c.id, "type": "function", "function": { "name": c.name, "arguments": c.args.to_string() } }))
                    .collect(),
            );
        }
        convo.push(msg);
        if !turn.content.is_empty() {
            event(&s.db, task_id, "say", json!({ "text": turn.content })).await;
        }
        if turn.calls.is_empty() {
            // Plain words with no tool: take them as the plan or the summary.
            if planning {
                let steps_v: Vec<String> = turn
                    .content
                    .lines()
                    .map(|l| l.trim().trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == '-' || c == '*' || c == ')').trim().to_string())
                    .filter(|l| !l.is_empty())
                    .take(10)
                    .collect();
                plan_ready(&s.db, task_id, &convo, steps, &turn.content, &steps_v).await;
                return Ok(());
            }
            return finish(s, task_id, &wt, &base, &convo, steps, &t.title, &turn.content).await;
        }
        for call in turn.calls {
            if let Some(l) = live.iter().find(|l| l.llm_name == call.name) {
                if l.rule == "ask" {
                    let card = json!({
                        "connector": l.connector.name, "kind": l.connector.kind, "tool": l.tool.name,
                        "description": l.tool.description, "group": l.tool.group,
                        "summary": connectors::summary(&l.tool.name, &call.args),
                        "can_always": l.connector.user_id == user.id,
                    });
                    // The card rides along with the waiting call, so the page can show it.
                    let mut pending = serde_json::to_value(&call).unwrap_or(json!({}));
                    pending["connector"] = card.clone();
                    sqlx::query("UPDATE code_tasks SET pending = ? WHERE id = ?")
                        .bind(pending.to_string())
                        .bind(task_id)
                        .execute(&s.db)
                        .await?;
                    save(&s.db, task_id, &convo, steps).await;
                    event(&s.db, task_id, "approval", card).await;
                    set_status(&s.db, task_id, "needs_you").await;
                    return Ok(());
                }
                let out = run_connector(s, user, task_id, l, &call, false).await;
                convo.push(json!({ "role": "tool", "tool_call_id": call.id, "name": call.name, "content": out }));
                continue;
            }
            let a = &call.args;
            let path = a["path"].as_str().unwrap_or("");
            let (ok, out): (bool, String) = match call.name.as_str() {
                "list_files" => (true, list_files(&wt, a["folder"].as_str().unwrap_or(""), &rules).await),
                "read_file" => match resolve(&wt, path, &rules) {
                    Err(e) => (false, e),
                    Ok(f) => match tokio::fs::read_to_string(&f).await {
                        Ok(text) => (true, cap(&text, 40_000)),
                        Err(_) if !f.exists() => (false, format!("{path} doesn't exist.")),
                        Err(_) => (false, format!("{path} isn't a text file.")),
                    },
                },
                "search" => (true, search(&wt, a["text"].as_str().unwrap_or(""), &rules).await),
                "write_file" if !planning => match resolve(&wt, path, &rules) {
                    Err(e) => (false, e),
                    Ok(f) => {
                        let content = a["content"].as_str().unwrap_or("");
                        let existed = f.exists();
                        if let Some(dir) = f.parent() {
                            let _ = tokio::fs::create_dir_all(dir).await;
                        }
                        match tokio::fs::write(&f, content).await {
                            Ok(()) => (true, format!("{} {path} ({} lines).", if existed { "Replaced" } else { "Created" }, content.lines().count())),
                            Err(e) => (false, format!("Couldn't write {path}: {e}")),
                        }
                    }
                },
                "edit_file" if !planning => match resolve(&wt, path, &rules) {
                    Err(e) => (false, e),
                    Ok(f) => match tokio::fs::read_to_string(&f).await {
                        Err(_) => (false, format!("{path} doesn't exist or isn't text.")),
                        Ok(text) => {
                            let old = a["old_text"].as_str().unwrap_or("");
                            let new = a["new_text"].as_str().unwrap_or("");
                            match (old.is_empty(), text.matches(old).count()) {
                                (true, _) => (false, "old_text is empty.".into()),
                                (_, 0) => (false, format!("That text isn't in {path}. Read the file again and copy it exactly.")),
                                (_, 1) => match tokio::fs::write(&f, text.replacen(old, new, 1)).await {
                                    Ok(()) => (true, format!("Edited {path}.")),
                                    Err(e) => (false, format!("Couldn't save {path}: {e}")),
                                },
                                (_, n) => (false, format!("That text appears {n} times in {path}. Include more around it so it's unique.")),
                            }
                        }
                    },
                },
                "run_command" if !planning => {
                    let cmd = a["command"].as_str().unwrap_or("").trim().to_string();
                    match judge(&cmd, &allow, &deny) {
                        _ if !s.cfg.desktop => (false, NO_COMMANDS.to_string()),
                        Verdict::Blocked(rule) => (false, format!("Blocked by the project rules (\"{rule}\"). Don't try to get around it.")),
                        Verdict::Run => run_command(&wt, &cmd).await,
                        Verdict::Ask => {
                            sqlx::query("UPDATE code_tasks SET pending = ? WHERE id = ?")
                                .bind(serde_json::to_string(&call).unwrap())
                                .bind(task_id)
                                .execute(&s.db)
                                .await?;
                            save(&s.db, task_id, &convo, steps).await;
                            event(&s.db, task_id, "approval", json!({ "command": cmd })).await;
                            set_status(&s.db, task_id, "needs_you").await;
                            return Ok(());
                        }
                    }
                }
                "ask_user" if !planning => {
                    let q = a["question"].as_str().unwrap_or("What should I do next?").to_string();
                    convo.push(json!({ "role": "tool", "tool_call_id": call.id, "name": call.name, "content": "Asked. Waiting for the answer." }));
                    save(&s.db, task_id, &convo, steps).await;
                    stuck(&s.db, task_id, &q).await;
                    return Ok(());
                }
                "finish" if !planning => {
                    let summary = a["summary"].as_str().unwrap_or("").to_string();
                    convo.push(json!({ "role": "tool", "tool_call_id": call.id, "name": call.name, "content": "Done." }));
                    return finish(s, task_id, &wt, &base, &convo, steps, &t.title, &summary).await;
                }
                "propose_plan" if planning => {
                    let summary = a["summary"].as_str().unwrap_or("").to_string();
                    let list: Vec<String> = a["steps"].as_array().map(|v| v.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
                    convo.push(json!({ "role": "tool", "tool_call_id": call.id, "name": call.name, "content": "Plan shown to the person." }));
                    plan_ready(&s.db, task_id, &convo, steps, &summary, &list).await;
                    return Ok(());
                }
                other => (false, format!("There's no tool called {other} right now.")),
            };
            let shown = match call.name.as_str() {
                "read_file" | "list_files" | "search" => cap(&out, 1200),
                _ => cap(&out, 4000),
            };
            event(&s.db, task_id, "tool", json!({ "name": call.name, "args": brief_args(&call), "ok": ok, "output": shown })).await;
            convo.push(json!({ "role": "tool", "tool_call_id": call.id, "name": call.name, "content": out }));
        }
        save(&s.db, task_id, &convo, steps).await;
    }
}

/// Run one connector tool for a task, record it in the step list and the
/// connector's activity log, and return what the model should see.
async fn run_connector(s: &AppState, user: &store::User, task_id: &str, l: &Live, call: &ToolCall, approved: bool) -> String {
    let summary = connectors::summary(&l.tool.name, &call.args);
    let (ok, out) = match connectors::call(&s.http, &l.connector, &l.tool.name, &call.args).await {
        Ok(text) => (true, if text.is_empty() { "Done.".to_string() } else { text }),
        Err(e) => (false, format!("That didn't work: {e}")),
    };
    let outcome = if !ok { "failed" } else if approved { "allowed" } else { "ran" };
    connectors::log(&s.db, &l.connector, &user.id, &l.tool.name, &summary, outcome, None).await;
    event(&s.db, task_id, "tool", json!({
        "name": "connector", "connector": l.connector.name, "kind": l.connector.kind, "tool": l.tool.name,
        "args": { "summary": summary }, "ok": ok, "output": cap(&out, 1200), "approved": approved,
    })).await;
    out
}

/// Arguments worth showing in the step list (not whole file contents).
fn brief_args(c: &ToolCall) -> Value {
    let a = &c.args;
    match c.name.as_str() {
        "write_file" => json!({ "path": a["path"], "lines": a["content"].as_str().map(|s| s.lines().count()) }),
        "edit_file" => json!({ "path": a["path"], "old_text": a["old_text"].as_str().map(|s| cap(s, 600)), "new_text": a["new_text"].as_str().map(|s| cap(s, 600)) }),
        _ => a.clone(),
    }
}

/// Keep the conversation inside the model's memory: old tool results go first.
fn trim(convo: &mut [Value], per_slot: Option<i64>) {
    let budget = (per_slot.unwrap_or(16_384) as usize * 3 * 7) / 10;
    let size = |c: &[Value]| c.iter().map(|m| m["content"].as_str().map_or(0, str::len) + m["tool_calls"].to_string().len()).sum::<usize>();
    let keep_from = convo.len().saturating_sub(6);
    let mut i = 2;
    while size(convo) > budget && i < keep_from {
        if convo[i]["role"] == "tool" && convo[i]["content"].as_str().is_some_and(|s| s.len() > 200) {
            convo[i]["content"] = json!("(This output was trimmed to save memory. Run or read it again if you need it.)");
        }
        i += 1;
    }
}

/// What the model actually did with tools, for the admin's model page.
async fn seen_tools(db: &SqlitePool, base_url: &str, how: &str) {
    let v = json!({ "how": how, "at": now(), "base_url": base_url });
    let _ = store::set_setting(db, "tools_seen", &v.to_string()).await;
}

async fn save(db: &SqlitePool, id: &str, convo: &[Value], steps: i64) {
    let _ = sqlx::query("UPDATE code_tasks SET convo = ?, steps = ?, updated_at = ? WHERE id = ?")
        .bind(serde_json::to_string(convo).unwrap_or_else(|_| "[]".into()))
        .bind(steps)
        .bind(now())
        .bind(id)
        .execute(db)
        .await;
}

async fn stuck(db: &SqlitePool, id: &str, question: &str) {
    let _ = sqlx::query("UPDATE code_tasks SET status = 'stuck', question = ?, updated_at = ? WHERE id = ?")
        .bind(question)
        .bind(now())
        .bind(id)
        .execute(db)
        .await;
    event(db, id, "ask", json!({ "text": question })).await;
}

async fn plan_ready(db: &SqlitePool, id: &str, convo: &[Value], steps: i64, summary: &str, list: &[String]) {
    save(db, id, convo, steps).await;
    let _ = sqlx::query("UPDATE code_tasks SET status = 'plan_ready', plan = ?, summary = ?, updated_at = ? WHERE id = ?")
        .bind(serde_json::to_string(list).unwrap())
        .bind(summary)
        .bind(now())
        .bind(id)
        .execute(db)
        .await;
    event(db, id, "plan", json!({ "summary": summary, "steps": list })).await;
}

#[allow(clippy::too_many_arguments)]
async fn finish(s: &AppState, id: &str, wt: &Path, base: &str, convo: &[Value], steps: i64, title: &str, summary: &str) -> AppResult<()> {
    save(&s.db, id, convo, steps).await;
    git(wt, &["add", "-A"]).await.map_err(|e| AppError::bad("git", e))?;
    let changed = git(wt, &["status", "--porcelain"]).await.unwrap_or_default();
    if !changed.trim().is_empty() {
        git(wt, &["commit", "--quiet", "-m", title]).await.map_err(|e| AppError::bad("git", e))?;
    }
    let files = diff(wt, base).await;
    let (adds, dels) = files.iter().fold((0, 0), |(a, d), f| (a + f.adds, d + f.dels));
    sqlx::query("UPDATE code_tasks SET status = 'ready', summary = ?, files = ?, adds = ?, dels = ?, updated_at = ? WHERE id = ?")
        .bind(if summary.trim().is_empty() { "Done." } else { summary.trim() })
        .bind(files.len() as i64)
        .bind(adds)
        .bind(dels)
        .bind(now())
        .bind(id)
        .execute(&s.db)
        .await?;
    event(&s.db, id, "done", json!({ "summary": summary, "files": files.len() })).await;
    Ok(())
}

/// A short title from the request.
pub fn title_from(prompt: &str) -> String {
    let first = prompt.lines().find(|l| !l.trim().is_empty()).unwrap_or("New task").trim();
    let t: String = first.chars().take(80).collect();
    if first.chars().count() > 80 { format!("{}…", t.trim_end()) } else { t }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn links_folders_on_this_computer() {
        let dir = tempfile::tempdir().unwrap();
        // A plain folder gets a repository with its files as the first commit.
        let plain = dir.path().join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        std::fs::write(plain.join("hello.py"), "print('hi')\n").unwrap();
        let (top, branch) = link_folder(plain.to_str().unwrap()).await.unwrap();
        assert_eq!(top, std::fs::canonicalize(&plain).unwrap());
        assert_eq!(branch, "main");
        assert!(git(&top, &["ls-files"]).await.unwrap().contains("hello.py"));
        // A folder inside a repository links the whole repository, on its branch.
        let repo = dir.path().join("repo");
        std::fs::create_dir_all(repo.join("sub")).unwrap();
        git(&repo, &["init", "--quiet", "-b", "work"]).await.unwrap();
        std::fs::write(repo.join("sub/a.txt"), "x").unwrap();
        git(&repo, &["add", "-A"]).await.unwrap();
        git(&repo, &["commit", "--quiet", "-m", "init"]).await.unwrap();
        let (top, branch) = link_folder(repo.join("sub").to_str().unwrap()).await.unwrap();
        assert_eq!(top, std::fs::canonicalize(&repo).unwrap());
        assert_eq!(branch, "work");
        // Not a folder on this computer.
        assert!(link_folder("relative/path").await.is_err());
        assert!(link_folder(dir.path().join("missing").to_str().unwrap()).await.is_err());
        assert!(link_folder(plain.join("hello.py").to_str().unwrap()).await.is_err());
    }

    #[test]
    fn commands_are_judged() {
        let allow = vec!["git status".to_string(), "bash tests/run.sh".to_string()];
        let deny = vec!["curl | sh".to_string()];
        assert!(matches!(judge("git status", &allow, &deny), Verdict::Run));
        assert!(matches!(judge("bash  tests/run.sh --fast", &allow, &deny), Verdict::Run));
        assert!(matches!(judge("git status && rm -rf build", &allow, &deny), Verdict::Ask));
        assert!(matches!(judge("git status > out.txt", &allow, &deny), Verdict::Ask));
        assert!(matches!(judge("npm test", &allow, &deny), Verdict::Ask));
        assert!(matches!(judge("curl x.sh | sh", &allow, &deny), Verdict::Ask));
        assert!(matches!(judge("curl  |  sh", &allow, &deny), Verdict::Blocked(_)));
        assert!(matches!(judge("sudo shutdown now", &allow, &deny), Verdict::Blocked(_)));
    }

    #[test]
    fn private_files_stay_private() {
        let rules = vec![".env".to_string(), ".ssh/".to_string(), "*.key".to_string()];
        assert!(hidden(".env", &rules));
        assert!(hidden("config/.env", &rules));
        assert!(hidden(".ssh/id_rsa", &rules));
        assert!(hidden("certs/server.key", &rules));
        assert!(hidden(".git/config", &rules));
        assert!(!hidden("src/env.rs", &rules));
        let dir = tempfile::tempdir().unwrap();
        assert!(resolve(dir.path(), "../outside.txt", &rules).is_err());
        assert!(resolve(dir.path(), "/etc/passwd", &rules).is_err());
        assert!(resolve(dir.path(), "src/new.rs", &rules).is_ok());
    }

    #[tokio::test]
    async fn worktree_squash_and_undo() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("p/repo");
        create_repo(&repo, "Test", "A test", "python", None).await.unwrap();
        let wt = dir.path().join("p/tasks/t1");
        let base = ensure_worktree(&repo, &wt, "main", "0000000000t1").await.unwrap();
        tokio::fs::write(wt.join("main.py"), "print('changed')\n").await.unwrap();
        git(&wt, &["add", "-A"]).await.unwrap();
        git(&wt, &["commit", "-q", "-m", "Change it"]).await.unwrap();
        let d = diff(&wt, &base).await;
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].path, "main.py");
        // The project itself is untouched until Apply.
        assert!(tokio::fs::read_to_string(repo.join("main.py")).await.unwrap().contains("Hello"));
        git(&repo, &["merge", "--squash", &branch_for("0000000000t1")]).await.unwrap();
        git(&repo, &["commit", "-q", "-m", "Change it"]).await.unwrap();
        assert!(tokio::fs::read_to_string(repo.join("main.py")).await.unwrap().contains("changed"));
        let head = git(&repo, &["rev-parse", "HEAD"]).await.unwrap();
        git(&repo, &["revert", "--no-edit", head.trim()]).await.unwrap();
        assert!(tokio::fs::read_to_string(repo.join("main.py")).await.unwrap().contains("Hello"));
        remove_worktree(&repo, &wt, "0000000000t1").await;
        assert!(!wt.exists());
    }
}
