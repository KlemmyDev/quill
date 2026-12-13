//! Updates, for the admin's Updates page.
//!
//! Quill runs as an unprivileged user and can't rebuild itself. The page asks
//! for an update by writing `<data>/update/request`; a root systemd path unit
//! (`quill-updater.path`, set up by install.sh) notices it straight away and
//! runs `scripts/quill-updater.sh`, which runs `quill-update` and reports back
//! through files in the same folder:
//!
//! ```text
//!   request        app      {"action":"update"|"rollback","channel":"main"|"stable"|null,"by":"…"}
//!   status.json    updater  {state, action, requested_at, started_at, finished_at, from, to, error}
//!   update.log     updater  output of the run, for the progress steps and "Show details"
//!   history.jsonl  updater  one line per finished run
//! ```
//!
//! Each build also leaves `version.json` beside its binary (commit, title,
//! date), which is how the page knows what's running and what "previous" is.
//! "What's new" comes from GitHub's compare API, cached between checks.

use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config::Config;

/// A request the updater hasn't started after this long is reported as missed.
const REQUEST_TIMEOUT: i64 = 120;
/// Finished runs show their result on the page for this long.
const RECENT: i64 = 30 * 60;
/// How often the automatic check asks GitHub.
pub const AUTO_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Version {
    pub commit: String,
    #[serde(default)]
    pub title: String,
    /// Unix seconds of the commit.
    #[serde(default)]
    pub date: Option<i64>,
    /// `git describe`, e.g. `v0.2.0-3-g1e5bf43`, when tags exist.
    #[serde(default)]
    pub describe: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Change {
    pub sha: String,
    pub title: String,
    pub body: String,
    pub date: Option<i64>,
    pub author: String,
}

/// What GitHub says the channel has, compared with what's running.
#[derive(Debug, Clone, Serialize, Default)]
pub struct Check {
    pub channel: String,
    pub checked_at: i64,
    pub latest: Option<Version>,
    pub tag: Option<String>,
    /// How many commits the channel is ahead of what's running.
    pub ahead: i64,
    /// "update", "none", "older" (channel is behind what runs) or "diverged".
    pub r#move: String,
    /// Newest first.
    pub changes: Vec<Change>,
    pub error: Option<String>,
}

#[derive(Default)]
pub struct Cache {
    checks: Mutex<Vec<(String, String, Check)>>, // (channel, running commit, check)
}

impl Cache {
    pub fn get(&self, channel: &str, running: &str) -> Option<Check> {
        self.checks.lock().unwrap().iter().find(|(c, r, _)| c == channel && r == running).map(|(_, _, k)| k.clone())
    }
    fn put(&self, channel: &str, running: &str, check: Check) {
        let mut all = self.checks.lock().unwrap();
        all.retain(|(c, _, _)| c != channel);
        all.push((channel.to_string(), running.to_string(), check));
    }
}

// ---------- where things are ----------

/// The install folder (`/opt/quill`): from the setting, else worked out from
/// where the running binary lives (`<base>/releases/<commit>/quill`).
pub fn install_dir(cfg: &Config) -> Option<PathBuf> {
    if let Some(d) = &cfg.install_dir {
        return Some(d.clone());
    }
    let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
    let release = exe.parent()?;
    let releases = release.parent()?;
    (releases.file_name()? == "releases").then(|| releases.parent().map(Path::to_path_buf)).flatten()
}

fn update_dir(cfg: &Config) -> PathBuf {
    cfg.data_dir.join("update")
}

fn read_version(release: &Path) -> Option<Version> {
    let commit = release.file_name()?.to_string_lossy().to_string();
    let v = std::fs::read_to_string(release.join("version.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Version>(&s).ok());
    Some(match v {
        Some(v) if !v.commit.is_empty() => v,
        _ => Version { commit, ..Default::default() }, // built before version.json existed
    })
}

/// The build that's running: the folder our own binary was started from.
pub fn running(cfg: &Config) -> Option<Version> {
    let base = install_dir(cfg)?;
    let exe = std::env::current_exe().ok().and_then(|e| e.canonicalize().ok());
    let release = match exe.and_then(|e| e.parent().map(Path::to_path_buf)) {
        Some(r) if r.starts_with(base.join("releases")) => r,
        _ => base.join("current").canonicalize().ok()?,
    };
    read_version(&release)
}

pub fn previous(cfg: &Config) -> Option<Version> {
    let base = install_dir(cfg)?;
    read_version(&base.join("previous").canonicalize().ok()?)
}

pub fn saved_channel(cfg: &Config) -> String {
    install_dir(cfg)
        .and_then(|b| std::fs::read_to_string(b.join("channel")).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| s == "main" || s == "stable")
        .unwrap_or_else(|| "main".into())
}

// ---------- asking GitHub ----------

fn split_message(msg: &str) -> (String, String) {
    let mut lines = msg.lines();
    let title = lines.next().unwrap_or("").trim().to_string();
    let body: Vec<&str> = lines
        .skip_while(|l| l.trim().is_empty())
        .filter(|l| !l.starts_with("Co-Authored-By:") && !l.starts_with("Signed-off-by:"))
        .collect();
    (title, body.join("\n").trim().to_string())
}

fn date_of(v: &Value) -> Option<i64> {
    let s = v["commit"]["committer"]["date"].as_str().or(v["commit"]["author"]["date"].as_str())?;
    s.parse::<jiff::Timestamp>().ok().map(|t| t.as_second())
}

/// Highest `vX.Y.Z` tag, for the stable channel.
fn best_tag(tags: &[Value]) -> Option<(String, String)> {
    let parse = |n: &str| -> Option<Vec<u64>> {
        let rest = n.strip_prefix('v')?;
        rest.split('.').map(|p| p.parse().ok()).collect()
    };
    tags.iter()
        .filter_map(|t| {
            let name = t["name"].as_str()?;
            Some((parse(name)?, name.to_string(), t["commit"]["sha"].as_str()?.to_string()))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, n, s)| (n, s))
}

async fn gh(http: &reqwest::Client, url: &str) -> Result<Value, String> {
    let r = http
        .get(url)
        .header("accept", "application/vnd.github+json")
        .header("user-agent", "quill-updater")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "Couldn't reach GitHub. Check this server's internet connection.".to_string())?;
    match r.status().as_u16() {
        200 => r.json().await.map_err(|_| "GitHub sent something unexpected.".into()),
        403 | 429 => Err("GitHub is limiting how often this server can check. Try again in an hour.".into()),
        404 => Err("GitHub doesn't know this version. It may have been built from local changes.".into()),
        s => Err(format!("GitHub answered with {s}.")),
    }
}

/// Ask GitHub what `channel` has compared with `running`, and remember it.
pub async fn check(http: &reqwest::Client, cfg: &Config, cache: &Cache, channel: &str, running: &str) -> Check {
    let mut out = Check { channel: channel.into(), checked_at: now(), ..Default::default() };
    let api = format!("https://api.github.com/repos/{}", cfg.repo);
    let target = if channel == "stable" {
        match gh(http, &format!("{api}/tags?per_page=100")).await {
            Ok(v) => match best_tag(v.as_array().map(Vec::as_slice).unwrap_or(&[])) {
                Some((name, sha)) => {
                    out.tag = Some(name);
                    sha
                }
                None => {
                    out.r#move = "none".into();
                    out.error = Some("No stable release has been published yet. The main channel has every change.".into());
                    cache.put(channel, running, out.clone());
                    return out;
                }
            },
            Err(e) => {
                out.error = Some(e);
                return out;
            }
        }
    } else {
        "main".to_string()
    };
    match gh(http, &format!("{api}/compare/{running}...{target}")).await {
        Ok(v) => {
            out.ahead = v["ahead_by"].as_i64().unwrap_or(0);
            let behind = v["behind_by"].as_i64().unwrap_or(0);
            out.r#move = match v["status"].as_str() {
                Some("ahead") => "update",
                Some("behind") => "older",
                Some("diverged") => "diverged",
                _ => "none",
            }
            .into();
            if out.r#move == "older" && behind == 0 {
                out.r#move = "none".into();
            }
            let commits = v["commits"].as_array().cloned().unwrap_or_default();
            out.changes = commits
                .iter()
                .rev()
                .take(60)
                .map(|c| {
                    let (title, body) = split_message(c["commit"]["message"].as_str().unwrap_or(""));
                    Change {
                        sha: c["sha"].as_str().unwrap_or("").chars().take(12).collect(),
                        title,
                        body,
                        date: date_of(c),
                        author: c["commit"]["author"]["name"].as_str().unwrap_or("").to_string(),
                    }
                })
                .collect();
            // The newest commit on the channel, for the "update to" side.
            let head = commits.last().or_else(|| v["base_commit"].is_object().then_some(&v["base_commit"]));
            out.latest = head.map(|c| {
                let (title, _) = split_message(c["commit"]["message"].as_str().unwrap_or(""));
                Version {
                    commit: c["sha"].as_str().unwrap_or("").chars().take(12).collect(),
                    title,
                    date: date_of(c),
                    describe: out.tag.clone(),
                }
            });
            if out.r#move == "none" {
                out.changes.clear();
            }
        }
        Err(e) => out.error = Some(e),
    }
    cache.put(channel, running, out.clone());
    out
}

// ---------- the updater's side ----------

#[derive(Debug, Clone, Serialize, Default)]
pub struct Install {
    /// The root updater is set up on this machine.
    pub ready: bool,
    pub why: Option<String>,
    /// idle, requested, running, done, failed, expired
    pub state: String,
    pub action: Option<String>,
    pub requested_at: Option<i64>,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
    pub from: Option<String>,
    pub to: Option<String>,
    /// fetch, tools, build, backup, restart, done
    pub stage: Option<String>,
    pub log: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub action: String,
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub from: String,
    #[serde(default)]
    pub to: String,
    #[serde(default)]
    pub to_title: String,
    #[serde(default)]
    pub started_at: Option<i64>,
    #[serde(default)]
    pub finished_at: Option<i64>,
    #[serde(default)]
    pub by: String,
    #[serde(default)]
    pub error: Option<String>,
}

fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for c in chars.by_ref() {
                    if c.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Which step a run is on, from install.sh's `==>` lines.
pub fn stage_of(log: &[String]) -> Option<String> {
    let mut stage = None;
    for l in log.iter().filter(|l| l.starts_with("==>")) {
        let s = if l.contains("Fetching updates") || l.contains("Downloading Quill") {
            "fetch"
        } else if l.contains("Installing Rust") || l.contains("Installing Node") || l.contains("Installing build tools") {
            "tools"
        } else if l.contains("Building Quill") {
            "build"
        } else if l.contains("Saving a copy") {
            "backup"
        } else if l.contains("Starting Quill") {
            "restart"
        } else if l.contains("Updated to") || l.contains("already on the newest") || l.contains("Back on") {
            "done"
        } else {
            continue;
        };
        stage = Some(s.to_string());
    }
    stage
}

fn tail(path: &Path, n: usize) -> Vec<String> {
    let Ok(s) = std::fs::read_to_string(path) else { return vec![] };
    let lines: Vec<String> = s.lines().map(strip_ansi).filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(n)..].to_vec()
}

pub fn install_state(cfg: &Config) -> Install {
    let dir = update_dir(cfg);
    let mut out = Install { state: "idle".into(), ..Default::default() };
    let in_place = install_dir(cfg).is_some();
    out.ready = in_place && cfg.updater_unit.exists();
    if !in_place {
        out.why = Some("This copy of Quill wasn't installed with install.sh, so it can't update itself.".into());
    } else if !out.ready {
        out.why = Some("The updater isn't set up on this server yet. Run quill-update once from a terminal to add it.".into());
    }

    let status: Value = std::fs::read_to_string(dir.join("status.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null);
    let t = now();
    let request = dir.join("request");
    if let Ok(meta) = std::fs::metadata(&request) {
        let at = meta.modified().ok().and_then(|m| m.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64);
        out.requested_at = at;
        out.action = std::fs::read_to_string(&request)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v["action"].as_str().map(String::from));
        out.state = if at.is_some_and(|a| t - a > REQUEST_TIMEOUT) { "expired" } else { "requested" }.into();
        if out.state == "expired" {
            out.error = Some("The updater didn't pick up the request. Check that quill-updater.path is running, or update from a terminal with quill-update.".into());
        }
        return out;
    }
    let s = status["state"].as_str().unwrap_or("");
    let finished = status["finished_at"].as_i64();
    out.state = match s {
        "running" => "running",
        "done" | "failed" | "expired" if finished.is_some_and(|f| t - f <= RECENT) => s,
        _ => "idle",
    }
    .into();
    if out.state != "idle" {
        out.action = status["action"].as_str().map(String::from);
        out.requested_at = status["requested_at"].as_i64();
        out.started_at = status["started_at"].as_i64();
        out.finished_at = finished;
        out.from = status["from"].as_str().map(String::from);
        out.to = status["to"].as_str().map(String::from);
        out.error = status["error"].as_str().map(String::from);
        out.log = tail(&dir.join("update.log"), 80);
        out.stage = stage_of(&out.log);
    }
    out
}

pub fn history(cfg: &Config) -> Vec<HistoryEntry> {
    let Ok(s) = std::fs::read_to_string(update_dir(cfg).join("history.jsonl")) else { return vec![] };
    let mut all: Vec<HistoryEntry> = s.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    all.reverse();
    all.truncate(12);
    all
}

/// Leave a request for the root updater. Fails if one is already in progress.
pub fn request(cfg: &Config, action: &str, channel: Option<&str>, by: &str) -> Result<(), String> {
    let st = install_state(cfg);
    if !st.ready {
        return Err(st.why.unwrap_or_else(|| "Updates can't be installed from here.".into()));
    }
    if st.state == "requested" || st.state == "running" {
        return Err("An update is already in progress.".into());
    }
    let dir = update_dir(cfg);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't write the request: {e}"))?;
    let body = serde_json::json!({ "action": action, "channel": channel, "by": by });
    let tmp = dir.join("request.tmp");
    std::fs::write(&tmp, body.to_string()).map_err(|e| format!("Couldn't write the request: {e}"))?;
    std::fs::rename(&tmp, dir.join("request")).map_err(|e| format!("Couldn't write the request: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stages_follow_the_log() {
        let log: Vec<String> = ["==> Fetching updates (main channel)", "      abc fix", "==> Building Quill abc (first build…)"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(stage_of(&log).as_deref(), Some("build"));
        let mut more = log.clone();
        more.push("==> Saving a copy of the database".into());
        more.push("==> Starting Quill".into());
        more.push("==> Updated to abc: http://x:8787".into());
        assert_eq!(stage_of(&more).as_deref(), Some("done"));
    }

    #[test]
    fn ansi_is_removed() {
        assert_eq!(strip_ansi("\u{1b}[1m==>\u{1b}[0m Starting Quill"), "==> Starting Quill");
    }

    #[test]
    fn messages_split_into_title_and_body() {
        let (t, b) = split_message("Fix the thing\n\n- one\n- two\n\nCo-Authored-By: X <x@y>");
        assert_eq!(t, "Fix the thing");
        assert_eq!(b, "- one\n- two");
    }

    #[test]
    fn stable_picks_the_highest_tag() {
        let tags: Vec<Value> = ["v0.9.0", "v0.10.1", "nightly", "v0.10.0"]
            .iter()
            .map(|n| serde_json::json!({ "name": n, "commit": { "sha": format!("sha-{n}") } }))
            .collect();
        assert_eq!(best_tag(&tags), Some(("v0.10.1".into(), "sha-v0.10.1".into())));
    }
}
