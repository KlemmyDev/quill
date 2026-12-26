//! Folders on a chat (desktop app only). When someone adds folders on their
//! computer to a chat, Quill gets built-in tools to look around them, read,
//! search, edit and write files, and run commands there, like a coding
//! assistant in a terminal. Looking runs straight away; changing a file or
//! running a command shows the person a card to approve first. Every path is
//! checked to stay inside the chosen folders, symlinks included.
//!
//! The work runs where the folders are: in the desktop app's own Quill, here;
//! for a home Quill, on the person's computer through the Mac helper
//! (`helper.rs`), which runs `run` below.

use std::{
    path::{Component, Path, PathBuf},
    time::Duration,
};

use serde_json::{json, Value};

use crate::connectors::{Connector, ToolDef};

const SKIP_DIRS: &[&str] = &[".git", "node_modules", "target", "dist", "build", ".venv", "venv", "__pycache__", ".next", ".turbo", ".cache"];
const MAX_READ_LINES: usize = 400;
const MAX_FILE: u64 = 2 * 1024 * 1024;
const COMMAND_TIME: Duration = Duration::from_secs(120);
pub const MAX_FOLDERS: usize = 5;

/// The folders a chat may use, as stored on the chat (a JSON list).
pub fn parse(stored: &str) -> Vec<PathBuf> {
    serde_json::from_str::<Vec<String>>(stored).unwrap_or_default().into_iter().map(PathBuf::from).collect()
}

/// Check folders someone wants on a chat: absolute, existing directories,
/// stored in their real (canonical) form, without repeats.
pub fn clean(asked: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = vec![];
    for a in asked {
        let p = Path::new(a.trim());
        if !p.is_absolute() {
            return Err("Use a full folder path.".into());
        }
        let real = p.canonicalize().map_err(|_| format!("Can't find the folder {}.", p.display()))?;
        if !real.is_dir() {
            return Err(format!("{} isn't a folder.", real.display()));
        }
        if real.parent().is_none() {
            return Err("Pick a folder, not the whole disk.".into());
        }
        let s = real.to_string_lossy().to_string();
        if !out.contains(&s) {
            out.push(s);
        }
    }
    if out.len() > MAX_FOLDERS {
        return Err(format!("A chat can use up to {MAX_FOLDERS} folders."));
    }
    Ok(out)
}

fn t(name: &str, description: &str, group: &str, props: Value, required: &[&str]) -> ToolDef {
    ToolDef { name: name.into(), description: description.into(), schema: json!({ "type": "object", "properties": props, "required": required }), group: group.into() }
}

pub fn tools() -> Vec<ToolDef> {
    let path = json!({ "type": "string", "description": "A path relative to the first folder, or a full path inside one of the folders." });
    vec![
        t("list_files", "List files and folders (two levels deep by default). Skips .git, node_modules and build output.", "look",
            json!({ "path": path, "depth": { "type": "integer", "description": "How many levels deep, 1 to 4." } }), &[]),
        t("read_file", "Read a text file, with line numbers. Long files come in parts: pass start_line to read on.", "look",
            json!({ "path": path, "start_line": { "type": "integer" }, "max_lines": { "type": "integer" } }), &["path"]),
        t("search", "Search file contents with a regular expression. Returns file:line: text for each match.", "look",
            json!({ "pattern": { "type": "string" }, "path": path, "glob": { "type": "string", "description": "Only files whose name matches, like *.rs or *.ts" } }), &["pattern"]),
        t("edit_file", "Replace one exact piece of text in a file. old_text must appear exactly once; include enough lines around it to be unique.", "change",
            json!({ "path": path, "old_text": { "type": "string" }, "new_text": { "type": "string" } }), &["path", "old_text", "new_text"]),
        t("write_file", "Create a file, or replace a whole file's contents. Prefer edit_file for changes to an existing file.", "change",
            json!({ "path": path, "content": { "type": "string" } }), &["path", "content"]),
        t("run_command", "Run a shell command in the first folder (or `cwd`), like running tests or a build. Stops after 2 minutes.", "danger",
            json!({ "command": { "type": "string" }, "cwd": path }), &["command"]),
    ]
}

/// The stand-in connector the chat tool loop runs folder tools through.
/// `remote`: the folders are on the person's computer, through the helper.
pub fn connector(folders: &[PathBuf], user_id: &str, remote: bool, notes: &[(String, String)]) -> Connector {
    Connector {
        id: "folders".into(),
        user_id: user_id.into(),
        kind: "folders".into(),
        name: "Folders".into(),
        config: json!({ "folders": folders, "user": user_id, "remote": remote, "notes": notes }).to_string(),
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

/// Look runs straight away; changes and commands ask first.
pub fn rule(group: &str) -> &'static str {
    if group == "look" { "allow" } else { "ask" }
}

/// The chat's approval mode, like a coding assistant's permission modes:
/// "ask" (each change and command shows a card), "edits" (edits and new
/// files go ahead; commands still ask) or "all" (nothing asks).
pub fn mode_rule(mode: &str, group: &str) -> &'static str {
    match (mode, group) {
        ("all", _) | ("edits", "change") => "allow",
        _ => rule(group),
    }
}

pub const MODES: &[&str] = &["ask", "edits", "all"];

fn roots(config: &Value) -> Vec<PathBuf> {
    config["folders"].as_array().into_iter().flatten().filter_map(|v| v.as_str()).map(PathBuf::from).collect()
}

/// Where a path really points, refusing anything outside the folders.
fn resolve(roots: &[PathBuf], asked: &str, must_exist: bool) -> Result<PathBuf, String> {
    let first = roots.first().ok_or("This chat has no folders.")?;
    let asked = asked.trim();
    let raw = Path::new(if asked.is_empty() { "." } else { asked });
    let candidate = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        roots.iter().map(|r| r.join(raw)).find(|p| p.exists()).unwrap_or_else(|| first.join(raw))
    };
    let real = if must_exist || candidate.exists() {
        candidate.canonicalize().map_err(|_| format!("There's no {asked}."))?
    } else {
        // A new file: the nearest folder that exists must be inside, and the
        // rest of the path can't climb out with "..".
        let mut base = candidate.clone();
        let mut rest: Vec<std::ffi::OsString> = vec![];
        while !base.exists() {
            let name = base.file_name().ok_or("That path doesn't work.")?.to_os_string();
            rest.push(name);
            base = base.parent().ok_or("That path doesn't work.")?.to_path_buf();
        }
        if Path::new(asked).components().any(|c| matches!(c, Component::ParentDir)) && !rest.is_empty() {
            return Err("Use a path without \"..\" for new files.".into());
        }
        let mut p = base.canonicalize().map_err(|e| e.to_string())?;
        for n in rest.into_iter().rev() {
            p.push(n);
        }
        p
    };
    if !roots.iter().any(|r| real.starts_with(r)) {
        return Err("That's outside the folders this chat can use.".into());
    }
    Ok(real)
}

/// A path as the model should see it: relative to its folder when there's one folder.
fn show(roots: &[PathBuf], p: &Path) -> String {
    for r in roots {
        if let Ok(rel) = p.strip_prefix(r) {
            let rel = rel.to_string_lossy();
            return if roots.len() == 1 {
                if rel.is_empty() { ".".into() } else { rel.into_owned() }
            } else {
                p.to_string_lossy().into_owned()
            };
        }
    }
    p.to_string_lossy().into_owned()
}

fn read_text(p: &Path) -> Result<String, String> {
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    if meta.len() > MAX_FILE {
        return Err("That file is too big to read here.".into());
    }
    let bytes = std::fs::read(p).map_err(|e| e.to_string())?;
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return Err("That's not a text file.".into());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn glob_match(glob: &str, name: &str) -> bool {
    let g = glob.trim();
    if g.is_empty() || g == "*" {
        return true;
    }
    match g.split_once('*') {
        Some((pre, post)) => name.len() >= pre.len() + post.len() && name.starts_with(pre) && name.ends_with(post),
        None => name == g,
    }
}

fn walk(dir: &Path, depth: usize, max_depth: usize, out: &mut Vec<(PathBuf, bool)>, cap: usize) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut items: Vec<_> = rd.flatten().collect();
    items.sort_by_key(|e| e.file_name());
    for e in items {
        if out.len() >= cap {
            return;
        }
        let name = e.file_name().to_string_lossy().to_string();
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_symlink() {
            continue;
        }
        if ft.is_dir() {
            if SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            out.push((e.path(), true));
            if depth + 1 < max_depth {
                walk(&e.path(), depth + 1, max_depth, out, cap);
            }
        } else {
            out.push((e.path(), false));
        }
    }
}

fn list_files(roots: &[PathBuf], args: &Value) -> Result<String, String> {
    let base = resolve(roots, args["path"].as_str().unwrap_or("."), true)?;
    let depth = args["depth"].as_u64().unwrap_or(2).clamp(1, 4) as usize;
    let mut found = vec![];
    walk(&base, 0, depth, &mut found, 500);
    if found.is_empty() {
        return Ok(format!("{} is empty.", show(roots, &base)));
    }
    let mut lines: Vec<String> = found.iter().map(|(p, dir)| format!("{}{}", show(roots, p), if *dir { "/" } else { "" })).collect();
    if found.len() >= 500 {
        lines.push("… (more not shown; list a subfolder)".into());
    }
    Ok(lines.join("\n"))
}

fn read_file(roots: &[PathBuf], args: &Value) -> Result<String, String> {
    let p = resolve(roots, args["path"].as_str().unwrap_or(""), true)?;
    if p.is_dir() {
        return Err("That's a folder; use list_files.".into());
    }
    let text = read_text(&p)?;
    let start = args["start_line"].as_u64().unwrap_or(1).max(1) as usize;
    let max = args["max_lines"].as_u64().unwrap_or(MAX_READ_LINES as u64).clamp(1, MAX_READ_LINES as u64) as usize;
    let lines: Vec<&str> = text.lines().collect();
    if lines.is_empty() {
        return Ok("(empty file)".into());
    }
    let end = (start - 1 + max).min(lines.len());
    let mut out: Vec<String> = lines.get(start - 1..end).unwrap_or(&[]).iter().enumerate().map(|(i, l)| format!("{:>5}  {l}", start + i)).collect();
    if end < lines.len() {
        out.push(format!("… {} more lines. Read on with start_line {}.", lines.len() - end, end + 1));
    }
    Ok(out.join("\n"))
}

fn search(roots: &[PathBuf], args: &Value) -> Result<String, String> {
    let pattern = args["pattern"].as_str().unwrap_or("");
    let re = regex::RegexBuilder::new(pattern).size_limit(1 << 20).build().map_err(|e| format!("That pattern doesn't work: {e}"))?;
    let base = resolve(roots, args["path"].as_str().unwrap_or("."), true)?;
    let glob = args["glob"].as_str().unwrap_or("");
    let mut files = vec![];
    if base.is_file() {
        files.push((base.clone(), false));
    } else {
        walk(&base, 0, 25, &mut files, 20_000);
    }
    let mut hits: Vec<String> = vec![];
    for (p, dir) in files {
        if dir || !glob_match(glob, &p.file_name().unwrap_or_default().to_string_lossy()) {
            continue;
        }
        let Ok(text) = read_text(&p) else { continue };
        for (i, line) in text.lines().enumerate() {
            if re.is_match(line) {
                let l: String = line.trim().chars().take(200).collect();
                hits.push(format!("{}:{}: {l}", show(roots, &p), i + 1));
                if hits.len() >= 100 {
                    hits.push("… (more matches; narrow the search)".into());
                    return Ok(hits.join("\n"));
                }
            }
        }
    }
    Ok(if hits.is_empty() { "No matches.".into() } else { hits.join("\n") })
}

fn refuse_git(p: &Path) -> Result<(), String> {
    if p.components().any(|c| c.as_os_str().eq_ignore_ascii_case(".git")) {
        return Err("Quill doesn't change files inside .git.".into());
    }
    Ok(())
}

fn edit_file(roots: &[PathBuf], args: &Value) -> Result<String, String> {
    let p = resolve(roots, args["path"].as_str().unwrap_or(""), true)?;
    refuse_git(&p)?;
    let old = args["old_text"].as_str().unwrap_or("");
    let new = args["new_text"].as_str().unwrap_or("");
    if old.is_empty() {
        return Err("old_text is empty.".into());
    }
    let text = read_text(&p)?;
    match text.matches(old).count() {
        0 => Err("old_text isn't in the file. Read the file again and copy the text exactly.".into()),
        1 => {
            std::fs::write(&p, text.replacen(old, new, 1)).map_err(|e| e.to_string())?;
            Ok(format!("Edited {}.", show(roots, &p)))
        }
        n => Err(format!("old_text appears {n} times. Include more of the lines around it.")),
    }
}

fn write_file(roots: &[PathBuf], args: &Value) -> Result<String, String> {
    let p = resolve(roots, args["path"].as_str().unwrap_or(""), false)?;
    refuse_git(&p)?;
    if p.is_dir() {
        return Err("That's a folder.".into());
    }
    let existed = p.exists();
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let content = args["content"].as_str().unwrap_or("");
    std::fs::write(&p, content).map_err(|e| e.to_string())?;
    Ok(format!("{} {} ({} lines).", if existed { "Replaced" } else { "Created" }, show(roots, &p), content.lines().count()))
}

async fn run_command(roots: &[PathBuf], args: &Value) -> Result<String, String> {
    let command = args["command"].as_str().unwrap_or("").trim();
    if command.is_empty() {
        return Err("The command is empty.".into());
    }
    let cwd = resolve(roots, args["cwd"].as_str().unwrap_or("."), true)?;
    if !cwd.is_dir() {
        return Err("cwd must be a folder.".into());
    }
    #[cfg(windows)]
    let mut cmd = {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/C", command]);
        c
    };
    // The coding container (worker.rs) gives commands longer, and has them run
    // under `timeout` so everything a command started stops with it.
    let longer: Option<u64> = std::env::var("QUILL_COMMAND_SECS").ok().and_then(|v| v.parse().ok());
    let time = longer.map_or(COMMAND_TIME, |n| Duration::from_secs(n + 15));
    #[cfg(not(windows))]
    let mut cmd = match longer {
        Some(n) => {
            let mut c = tokio::process::Command::new("timeout");
            c.args(["-k", "5", &n.to_string(), "/bin/sh", "-c", command]);
            c
        }
        None => {
            let mut c = tokio::process::Command::new("/bin/sh");
            c.args(["-c", command]);
            c
        }
    };
    cmd.current_dir(&cwd).stdin(std::process::Stdio::null()).kill_on_drop(true);
    let out = tokio::time::timeout(time, cmd.output()).await.map_err(|_| format!("It ran for {} minutes without finishing, so Quill stopped it.", time.as_secs() / 60))?.map_err(|e| e.to_string())?;
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    let err = String::from_utf8_lossy(&out.stderr);
    if !err.trim().is_empty() {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&err);
    }
    // Keep the end, where errors and test summaries are.
    const KEEP: usize = 7000;
    if text.len() > KEEP {
        let mut cut = text.len() - KEEP;
        while !text.is_char_boundary(cut) {
            cut += 1;
        }
        text = format!("…{}", &text[cut..]);
    }
    let code = out.status.code().map(|c| c.to_string()).unwrap_or_else(|| "stopped".into());
    Ok(format!("exit code {code}\n{}", text.trim_end()))
}

/// Run one folder tool where the folders are.
pub async fn call_any(config: &Value, tool: &str, args: &Value) -> Result<String, String> {
    if config["remote"].as_bool() != Some(true) {
        return call(config, tool, args).await;
    }
    let folders: Vec<String> = config["folders"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(String::from)).collect();
    let user = config["user"].as_str().unwrap_or_default();
    let op = crate::helper::Op::Call { folders, tool: tool.into(), args: args.clone() };
    let v = crate::helper::dispatch(user, op).await?;
    Ok(v.as_str().unwrap_or_default().to_string())
}

/// Whether folders work for this person right now: the desktop app's own
/// Quill, or a home Quill with their computer's helper connected.
pub fn ready(desktop: bool, user_id: &str) -> bool {
    desktop || crate::helper::online(user_id)
}

/// Do folder work where the folders are.
pub async fn exec(desktop: bool, user_id: &str, op: crate::helper::Op) -> Result<Value, String> {
    if desktop { run(op).await } else { crate::helper::dispatch(user_id, op).await }
}

fn paths(f: &[String]) -> Vec<PathBuf> {
    f.iter().map(PathBuf::from).collect()
}

/// Do folder work on this computer (the desktop app's Quill, or the helper).
pub async fn run(op: crate::helper::Op) -> Result<Value, String> {
    use crate::helper::Op;
    if let Some(bad) = outside_allowed(&op) {
        return Err(format!("{bad} isn't a folder you've picked in the Quill app on this computer. Add it from the folder button there."));
    }
    let blocking = |f: Box<dyn FnOnce() -> Result<Value, String> + Send>| async move { tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())? };
    match op {
        Op::Clean { folders } => clean(&folders).map(|v| json!(v)),
        Op::Call { folders, tool, args } => call(&json!({ "folders": folders }), &tool, &args).await.map(Value::String),
        Op::Notes { folders } => blocking(Box::new(move || Ok(json!(notes(&paths(&folders)))))).await,
        Op::Commands { folders } => blocking(Box::new(move || Ok(json!(commands(&paths(&folders)))))).await,
        Op::Changes { folders } => blocking(Box::new(move || Ok(json!(changes(&paths(&folders)))))).await,
        Op::Commit { folder, message } => blocking(Box::new(move || commit(Path::new(&folder), &message).map(Value::String))).await,
        Op::Undo { folder, path } => blocking(Box::new(move || undo_file(Path::new(&folder), &path).map(|_| Value::Null))).await,
    }
}

/// On the helper, the app lists the folders picked in it (QUILL_HELPER_ALLOW
/// names that file): a home Quill can only reach those, and folders inside.
fn outside_allowed(op: &crate::helper::Op) -> Option<String> {
    use crate::helper::Op;
    let file = std::env::var("QUILL_HELPER_ALLOW").ok()?;
    let allowed: Vec<PathBuf> = std::fs::read_to_string(file)
        .ok()
        .and_then(|t| serde_json::from_str::<Vec<String>>(&t).ok())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|a| Path::new(&a).canonicalize().ok())
        .collect();
    let asked: Vec<&String> = match op {
        Op::Clean { folders } | Op::Call { folders, .. } | Op::Notes { folders } | Op::Commands { folders } | Op::Changes { folders } => folders.iter().collect(),
        Op::Commit { folder, .. } | Op::Undo { folder, .. } => vec![folder],
    };
    asked.into_iter().find(|a| {
        let real = Path::new(a.as_str()).canonicalize().unwrap_or_else(|_| PathBuf::from(a.as_str()));
        !allowed.iter().any(|root| real.starts_with(root))
    }).cloned()
}

pub async fn call(config: &Value, tool: &str, args: &Value) -> Result<String, String> {
    let roots = roots(config);
    if tool == "run_command" {
        return run_command(&roots, args).await;
    }
    let (tool, args) = (tool.to_string(), args.clone());
    tokio::task::spawn_blocking(move || match tool.as_str() {
        "list_files" => list_files(&roots, &args),
        "read_file" => read_file(&roots, &args),
        "search" => search(&roots, &args),
        "edit_file" => edit_file(&roots, &args),
        "write_file" => write_file(&roots, &args),
        _ => Err("There's no tool with that name.".into()),
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Project notes in each folder (QUILL.md, else CLAUDE.md or AGENTS.md),
/// read at the start of each reply like a coding assistant does.
pub fn notes(folders: &[PathBuf]) -> Vec<(String, String)> {
    let mut out = vec![];
    let mut budget = 12_000usize;
    for f in folders {
        for name in ["QUILL.md", "CLAUDE.md", "AGENTS.md"] {
            let p = f.join(name);
            let Ok(text) = read_text(&p) else { continue };
            let text: String = text.chars().take(budget.min(6000)).collect();
            budget = budget.saturating_sub(text.len());
            out.push((p.display().to_string(), text));
            break;
        }
        if budget == 0 {
            break;
        }
    }
    out
}

#[derive(serde::Serialize, Debug)]
pub struct Command {
    pub name: String,
    pub description: String,
    pub prompt: String,
    /// "Quill", or the folder it came from.
    pub from: String,
}

const BUILT_IN: &[(&str, &str, &str)] = &[
    ("test", "Run the tests and fix what fails", "Find how this project runs its tests, run them, and fix any failures. Re-run until they pass, then tell me what you changed. $ARGUMENTS"),
    ("review", "Review the code for bugs", "Review the code in this folder for bugs, risky changes and anything unclear. If it's a git repository, focus on uncommitted changes (run `git diff`). List what you find, most serious first, with file and line. Don't change anything. $ARGUMENTS"),
    ("explain", "Explain how this project works", "Look around this project and explain how it works: what it's for, how it's laid out, how to run it, and where the main pieces live. $ARGUMENTS"),
    ("fix", "Find and fix a problem", "Find and fix this problem: $ARGUMENTS. Look before you change anything, make the smallest change that fixes it, and test it."),
    ("commit", "Commit the changes with a good message", "Look at the uncommitted changes (`git status`, `git diff`), then commit them with a short, clear message that says what changed and why. $ARGUMENTS"),
    ("notes", "Write project notes (QUILL.md)", "Look around this project and write a QUILL.md at its top: what it is, how to run, build and test it, how it's laid out, and any conventions you notice. Keep it short. $ARGUMENTS"),
];

/// Built-in commands plus the folders' own (.quill/commands/*.md, and
/// .claude/commands/*.md for projects already set up for Claude Code).
pub fn commands(folders: &[PathBuf]) -> Vec<Command> {
    let mut out: Vec<Command> = vec![];
    for f in folders {
        for dir in [".quill/commands", ".claude/commands"] {
            let Ok(rd) = std::fs::read_dir(f.join(dir)) else { continue };
            let mut files: Vec<_> = rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "md")).collect();
            files.sort();
            for p in files.into_iter().take(50) {
                let Ok(text) = read_text(&p) else { continue };
                let name: String = p.file_stem().unwrap_or_default().to_string_lossy().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
                if name.is_empty() || out.iter().any(|c| c.name == name) {
                    continue;
                }
                let (mut description, mut body) = (String::new(), text.as_str());
                if let Some(rest) = text.strip_prefix("---\n") {
                    if let Some((front, after)) = rest.split_once("\n---") {
                        description = front.lines().find_map(|l| l.strip_prefix("description:")).unwrap_or("").trim().trim_matches('"').to_string();
                        body = after.trim_start_matches('\n');
                    }
                }
                if description.is_empty() {
                    description = body.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim_start_matches('#').trim().chars().take(80).collect();
                }
                out.push(Command { name, description, prompt: body.trim().to_string(), from: f.file_name().unwrap_or_default().to_string_lossy().into_owned() });
            }
        }
    }
    for (name, description, prompt) in BUILT_IN {
        if !out.iter().any(|c| c.name == *name) {
            out.push(Command { name: (*name).into(), description: (*description).into(), prompt: (*prompt).into(), from: "Quill".into() });
        }
    }
    out
}

// ---- Changes panel: git status, diffs, commit, undo ----------------------------

fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let out = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().map_err(|e| format!("git isn't available: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[derive(serde::Serialize, Debug)]
pub struct Changed {
    pub path: String,
    /// modified | added | deleted | renamed | untracked
    pub status: String,
    pub added: usize,
    pub removed: usize,
    pub diff: String,
}

#[derive(serde::Serialize, Debug)]
pub struct FolderChanges {
    pub folder: String,
    pub name: String,
    pub git: bool,
    pub branch: Option<String>,
    pub files: Vec<Changed>,
}

const MAX_DIFF: usize = 24_000;

fn cap(mut s: String) -> String {
    if s.len() > MAX_DIFF {
        let mut cut = MAX_DIFF;
        while !s.is_char_boundary(cut) {
            cut -= 1;
        }
        s.truncate(cut);
        s.push_str("\n… (diff cut short)");
    }
    s
}

/// What's changed in each folder since its last commit.
pub fn changes(folders: &[PathBuf]) -> Vec<FolderChanges> {
    folders
        .iter()
        .map(|f| {
            let name = f.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let folder = f.display().to_string();
            let Ok(top) = git(f, &["rev-parse", "--show-toplevel"]) else {
                return FolderChanges { folder, name, git: false, branch: None, files: vec![] };
            };
            let top = PathBuf::from(top.trim());
            let branch = git(f, &["rev-parse", "--abbrev-ref", "HEAD"]).ok().map(|b| b.trim().to_string());
            let status = git(f, &["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."]).unwrap_or_default();
            let mut files = vec![];
            let mut parts = status.split('\0').filter(|p| !p.is_empty());
            while let Some(entry) = parts.next() {
                if entry.len() < 4 || files.len() >= 200 {
                    continue;
                }
                let (code, path) = (&entry[..2], entry[3..].to_string());
                if code.starts_with('R') || code.ends_with('R') {
                    parts.next();
                }
                let status = match code {
                    "??" => "untracked",
                    c if c.contains('D') => "deleted",
                    c if c.contains('A') => "added",
                    c if c.contains('R') => "renamed",
                    _ => "modified",
                };
                let diff = if status == "untracked" {
                    let text = read_text(&top.join(&path)).unwrap_or_default();
                    text.lines().map(|l| format!("+{l}")).collect::<Vec<_>>().join("\n")
                } else {
                    let d = git(&top, &["diff", "HEAD", "--no-color", "--", &path]).unwrap_or_default();
                    d.lines().skip_while(|l| !l.starts_with("@@")).collect::<Vec<_>>().join("\n")
                };
                let added = diff.lines().filter(|l| l.starts_with('+') && !l.starts_with("+++")).count();
                let removed = diff.lines().filter(|l| l.starts_with('-') && !l.starts_with("---")).count();
                files.push(Changed { path, status: status.into(), added, removed, diff: cap(diff) });
            }
            FolderChanges { folder, name, git: true, branch, files }
        })
        .collect()
}

/// Commit everything changed in a folder, under the person's own git name
/// when they have one set up.
pub fn commit(folder: &Path, message: &str) -> Result<String, String> {
    let message = message.trim();
    if message.is_empty() {
        return Err("Write a commit message.".into());
    }
    git(folder, &["add", "-A", "--", "."])?;
    let mut args: Vec<&str> = vec![];
    if git(folder, &["config", "user.email"]).map(|e| e.trim().is_empty()).unwrap_or(true) {
        args.extend(["-c", "user.name=Quill", "-c", "user.email=quill@localhost"]);
    }
    args.extend(["commit", "-q", "-m", message]);
    git(folder, &args)?;
    Ok(git(folder, &["rev-parse", "--short", "HEAD"])?.trim().to_string())
}

/// Put one changed file back as it was at the last commit. New files that
/// git doesn't track yet go to the Trash in the app, not here.
pub fn undo_file(folder: &Path, path: &str) -> Result<(), String> {
    let target = resolve(&[folder.to_path_buf()], path, false)?;
    let rel = target.strip_prefix(folder).map_err(|_| "That's outside the folder.")?.to_string_lossy().into_owned();
    if git(folder, &["ls-files", "--error-unmatch", "--", &rel]).is_err() && git(folder, &["cat-file", "-e", &format!("HEAD:{rel}")]).is_err() {
        return Err("git doesn't track that file, so there's nothing to go back to.".into());
    }
    git(folder, &["restore", "--source=HEAD", "--staged", "--worktree", "--", &rel])?;
    Ok(())
}

/// What the model is told about the folders, with their project notes.
pub fn hint(folders: &[PathBuf], notes: &[(String, String)]) -> String {
    let list: Vec<String> = folders.iter().map(|f| f.display().to_string()).collect();
    let mut notes_text = String::new();
    for (path, text) in notes {
        notes_text.push_str(&format!("\n\nProject notes from {path} (follow them):\n{text}"));
    }
    format!(
        "You're working in these folders on the person's computer: {}. Relative paths start in the first one. \
         Look before you change anything: list_files, search and read_file run straight away. Make small, exact \
         edits with edit_file; write_file is for new files. Editing, writing and run_command show the person a card \
         to approve, so just call them; if one is turned down, ask what they'd like instead. After changing code, run \
         the project's tests or build when there is one. Finish with a short summary of what you changed.{notes_text}",
        list.join(", ")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approval_modes() {
        // Looking never asks; "edits" lets changes through; "all" lets everything through.
        for (mode, look, change, danger) in [("ask", "allow", "ask", "ask"), ("edits", "allow", "allow", "ask"), ("all", "allow", "allow", "allow"), ("nonsense", "allow", "ask", "ask")] {
            assert_eq!(mode_rule(mode, "look"), look, "{mode} look");
            assert_eq!(mode_rule(mode, "change"), change, "{mode} change");
            assert_eq!(mode_rule(mode, "danger"), danger, "{mode} danger");
        }
    }

    #[tokio::test]
    async fn stays_inside_the_folders() {
        let base = std::env::temp_dir().join(format!("quill-folders-{}", crate::util::new_id()));
        let inside = base.join("proj");
        std::fs::create_dir_all(inside.join("src")).unwrap();
        std::fs::write(inside.join("src/main.py"), "print('hi')\nname = 'Emma'\n").unwrap();
        std::fs::write(base.join("secret.txt"), "no").unwrap();
        let stored = clean(&[inside.to_string_lossy().to_string()]).unwrap();
        let cfg = json!({ "folders": stored });

        let listed = call(&cfg, "list_files", &json!({})).await.unwrap();
        assert!(listed.contains("src/main.py"), "{listed}");
        let read = call(&cfg, "read_file", &json!({ "path": "src/main.py" })).await.unwrap();
        assert!(read.contains("2  name = 'Emma'"), "{read}");
        let hits = call(&cfg, "search", &json!({ "pattern": "Em+a", "glob": "*.py" })).await.unwrap();
        assert_eq!(hits, "src/main.py:2: name = 'Emma'");

        // Outside, by "..", by full path, and by a symlink.
        assert!(call(&cfg, "read_file", &json!({ "path": "../secret.txt" })).await.is_err());
        assert!(call(&cfg, "read_file", &json!({ "path": base.join("secret.txt") })).await.is_err());
        assert!(call(&cfg, "write_file", &json!({ "path": "../new.txt", "content": "x" })).await.is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(base.join("secret.txt"), inside.join("link.txt")).unwrap();
            assert!(call(&cfg, "read_file", &json!({ "path": "link.txt" })).await.is_err());
        }

        // Edits need exactly one match; new files can make folders.
        assert!(call(&cfg, "edit_file", &json!({ "path": "src/main.py", "old_text": "nope", "new_text": "x" })).await.is_err());
        call(&cfg, "edit_file", &json!({ "path": "src/main.py", "old_text": "'Emma'", "new_text": "'Sam'" })).await.unwrap();
        assert!(std::fs::read_to_string(inside.join("src/main.py")).unwrap().contains("'Sam'"));
        call(&cfg, "write_file", &json!({ "path": "docs/notes.md", "content": "# Notes\n" })).await.unwrap();
        assert!(inside.join("docs/notes.md").exists());
        assert!(call(&cfg, "write_file", &json!({ "path": ".git/config", "content": "x" })).await.is_err());

        #[cfg(unix)]
        {
            let ran = call(&cfg, "run_command", &json!({ "command": "ls src && exit 3" })).await.unwrap();
            assert!(ran.starts_with("exit code 3") && ran.contains("main.py"), "{ran}");
        }
        // Project notes and the folder's own commands.
        std::fs::write(inside.join("CLAUDE.md"), "Use tabs.").unwrap();
        std::fs::create_dir_all(inside.join(".claude/commands")).unwrap();
        std::fs::write(inside.join(".claude/commands/ship.md"), "---\ndescription: Ship it\n---\nRun the build. $ARGUMENTS").unwrap();
        let roots = parse(&serde_json::to_string(&stored).unwrap());
        assert!(hint(&roots, &notes(&roots)).contains("Use tabs."));
        let cmds = commands(&roots);
        let ship = cmds.iter().find(|c| c.name == "ship").unwrap();
        assert_eq!((ship.description.as_str(), ship.prompt.as_str()), ("Ship it", "Run the build. $ARGUMENTS"));
        assert!(cmds.iter().any(|c| c.name == "test" && c.from == "Quill"));
        // Changes, undo and commit in a git folder.
        let ok = |args: &[&str]| assert!(std::process::Command::new("git").arg("-C").arg(&inside).args(args).status().unwrap().success());
        ok(&["init", "-q", "-b", "main"]);
        ok(&["-c", "user.name=T", "-c", "user.email=t@t", "add", "-A"]);
        ok(&["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "-m", "start"]);
        std::fs::write(inside.join("src/main.py"), "print('changed')\n").unwrap();
        std::fs::write(inside.join("new.txt"), "fresh\n").unwrap();
        let real = PathBuf::from(&stored[0]);
        let ch = changes(std::slice::from_ref(&real));
        let files: Vec<(&str, &str)> = ch[0].files.iter().map(|f| (f.path.as_str(), f.status.as_str())).collect();
        assert!(files.contains(&("src/main.py", "modified")) && files.contains(&("new.txt", "untracked")), "{files:?}");
        assert_eq!(ch[0].branch.as_deref(), Some("main"));
        undo_file(&real, "src/main.py").unwrap();
        assert!(std::fs::read_to_string(inside.join("src/main.py")).unwrap().contains("'Sam'"));
        assert!(undo_file(&real, "new.txt").is_err());
        assert!(!commit(&real, "Add new.txt").unwrap().is_empty());
        assert!(changes(std::slice::from_ref(&real))[0].files.is_empty());
        assert!(clean(&["relative/path".into()]).is_err());
        assert!(clean(&["/".into()]).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }
}
