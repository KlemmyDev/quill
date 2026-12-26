//! The coding container: a separate machine where app code is checked out and
//! commands run, so nothing a model runs is ever on the computer that holds
//! the family's chats, files and keys.
//!
//! It's this same binary, run there as `quill worker`. Like the Mac helper it
//! reaches out: it asks Quill for work (a long poll), does it, and posts the
//! answer. Every job runs in a child process as an ordinary user with an empty
//! environment, so a command can't read the worker's own key.
//!
//! No GitHub key ever goes there. Quill fetches a repository itself and hands
//! the container a git bundle; finished work comes back as a bundle, and Quill
//! does the pushing.

use std::{
    collections::{HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::{
    io::AsyncWriteExt,
    sync::{oneshot, Notify},
};

use crate::{builds::Build, code::git, util::new_id};

const SEEN_FOR: Duration = Duration::from_secs(45);
const POLL_WAIT: Duration = Duration::from_secs(25);
/// The longest one command may take there: a first build of Quill is slow.
const COMMAND_SECS: u64 = 900;
/// Finished work bigger than this isn't source code.
pub const MAX_BUNDLE: usize = 50 * 1024 * 1024;

pub const OFFLINE: &str = "The coding container isn't connected. An admin can set it up in Settings, GitHub and coding.";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    /// The project's files and notes, for the model's instructions.
    Look,
    Tool { tool: String, args: Value },
    Commit { message: String },
    /// Whether there's something to undo, and what differs from the main branch.
    Changes,
    Undo,
    /// Finished work as a git bundle.
    Bundle,
    /// Throw the checkout away.
    Reset,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Job {
    pub id: String,
    pub build: String,
    pub branch: String,
    pub work: String,
    pub job: Op,
}

#[derive(Default)]
struct Hub {
    queue: Mutex<VecDeque<Job>>,
    seen: Mutex<Option<Instant>>,
    notify: Notify,
    waiting: Mutex<HashMap<String, oneshot::Sender<Result<Value, String>>>>,
}

static HUB: LazyLock<Hub> = LazyLock::new(Hub::default);

pub fn online() -> bool {
    HUB.seen.lock().unwrap().is_some_and(|t| t.elapsed() < SEEN_FOR)
}

/// Stop counting the container as connected (its key was removed).
pub fn forget() {
    *HUB.seen.lock().unwrap() = None;
}

pub async fn ask(b: &Build, op: Op) -> Result<Value, String> {
    if !online() {
        return Err(OFFLINE.into());
    }
    let time = match &op {
        Op::Tool { tool, .. } if tool == "run_command" => COMMAND_SECS + 60,
        _ => 180, // the first job also checks the code out
    };
    let id = new_id();
    let (tx, rx) = oneshot::channel();
    HUB.waiting.lock().unwrap().insert(id.clone(), tx);
    HUB.queue.lock().unwrap().push_back(Job {
        id: id.clone(),
        build: b.id.clone(),
        branch: b.branch.clone(),
        work: b.work_branch.clone().unwrap_or_default(),
        job: op,
    });
    HUB.notify.notify_one();
    let out = tokio::time::timeout(Duration::from_secs(time), rx).await;
    HUB.waiting.lock().unwrap().remove(&id);
    match out {
        Ok(Ok(r)) => r,
        Ok(Err(_)) => Err(OFFLINE.into()),
        Err(_) => {
            HUB.queue.lock().unwrap().retain(|j| j.id != id);
            Err("The coding container took too long to answer.".into())
        }
    }
}

pub async fn next() -> Option<Job> {
    let deadline = Instant::now() + POLL_WAIT;
    loop {
        *HUB.seen.lock().unwrap() = Some(Instant::now());
        if let Some(j) = HUB.queue.lock().unwrap().pop_front() {
            return Some(j);
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() || tokio::time::timeout(left, HUB.notify.notified()).await.is_err() {
            *HUB.seen.lock().unwrap() = Some(Instant::now());
            return None;
        }
    }
}

pub fn finish(id: &str, r: Result<Value, String>) -> bool {
    HUB.waiting.lock().unwrap().remove(id).is_some_and(|tx| tx.send(r).is_ok())
}

/// This program's fingerprint. The container runs Quill's own binary, and
/// fetches it again when this stops matching (after an update).
pub fn fingerprint() -> &'static str {
    static F: LazyLock<String> = LazyLock::new(|| {
        let exe = if Path::new("/proc/self/exe").exists() { Some(PathBuf::from("/proc/self/exe")) } else { std::env::current_exe().ok() };
        exe.and_then(|e| std::fs::read(e).ok()).map(|b| hex::encode(<sha2::Sha256 as sha2::Digest>::digest(&b))).unwrap_or_default()
    });
    &F
}

pub const FINGERPRINT: &str = "x-quill-program";

// ---------- In the container ----------

/// What the child process is asked to do.
#[derive(Serialize, Deserialize)]
struct Task {
    dir: PathBuf,
    /// Check out from this bundle first.
    bundle: Option<PathBuf>,
    job: Job,
}

/// `quill worker`: ask for work, do it, answer.
pub async fn run() -> anyhow::Result<()> {
    let base = std::env::var("QUILL_WORKER_URL").map_err(|_| anyhow::anyhow!("QUILL_WORKER_URL isn't set"))?;
    let base = Arc::new(base.trim_end_matches('/').to_string());
    let key = Arc::new(std::env::var("QUILL_WORKER_KEY").map_err(|_| anyhow::anyhow!("QUILL_WORKER_KEY isn't set"))?);
    let dir = Arc::new(PathBuf::from(std::env::var("QUILL_WORKER_DIR").unwrap_or_else(|_| "/var/lib/quill-worker".into())));
    std::fs::create_dir_all(dir.join("work"))?;
    let http = reqwest::Client::builder().connect_timeout(Duration::from_secs(10)).build()?;
    // One job at a time per project, so its checkout is never half changed.
    let locks: Arc<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = Arc::default();
    eprintln!("Quill coding container: working for {base}");
    loop {
        let r = http.get(format!("{base}/api/worker/next")).bearer_auth(&*key).timeout(POLL_WAIT + Duration::from_secs(15)).send().await;
        let r = match r {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                eprintln!("Quill said {}; trying again", r.status());
                tokio::time::sleep(Duration::from_secs(15)).await;
                continue;
            }
            Err(e) => {
                eprintln!("Can't reach {base} ({e}); trying again");
                tokio::time::sleep(Duration::from_secs(5)).await;
                continue;
            }
        };
        // Quill was updated: stop, and the service starts again on the new program.
        if std::env::var_os("QUILL_WORKER_UPDATES").is_some() && r.headers().get(FINGERPRINT).is_some_and(|f| f != fingerprint()) {
            eprintln!("Quill was updated; restarting to match");
            return Ok(());
        }
        let Ok(job) = r.json::<Job>().await else { continue };
        let lock = locks.lock().unwrap().entry(job.build.clone()).or_default().clone();
        let (http, base, key, dir) = (http.clone(), base.clone(), key.clone(), dir.clone());
        tokio::spawn(async move {
            let _one = lock.lock().await;
            let id = job.id.clone();
            let answer = match work(&http, &base, &key, &dir, job).await {
                Ok(v) => json!({ "id": id, "ok": true, "value": v }),
                Err(e) => json!({ "id": id, "ok": false, "error": e }),
            };
            for wait in [0, 2, 5] {
                tokio::time::sleep(Duration::from_secs(wait)).await;
                let sent = http.post(format!("{base}/api/worker/done")).bearer_auth(&*key).timeout(Duration::from_secs(120)).json(&answer).send().await;
                if sent.is_ok_and(|r| r.status().is_success() || r.status().is_client_error()) {
                    break;
                }
            }
        });
    }
}

async fn work(http: &reqwest::Client, base: &str, key: &str, dir: &Path, job: Job) -> Result<Value, String> {
    // Ids become folder names.
    if job.build.is_empty() || !job.build.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("That project's id doesn't look right.".into());
    }
    let checkout = dir.join("work").join(&job.build);
    let mut bundle = None;
    if !checkout.join(".git").exists() && !matches!(job.job, Op::Reset) {
        let r = http
            .get(format!("{base}/api/worker/source/{}", job.build))
            .bearer_auth(key)
            .timeout(Duration::from_secs(150))
            .send()
            .await
            .map_err(|_| "The coding container couldn't fetch the code from Quill.")?;
        if !r.status().is_success() {
            return Err("Quill couldn't hand over the code.".into());
        }
        let bytes = r.bytes().await.map_err(|e| e.to_string())?;
        let f = dir.join(format!("{}.bundle", job.id));
        tokio::fs::write(&f, &bytes).await.map_err(|e| e.to_string())?;
        bundle = Some(f);
    }
    let out = child(&Task { dir: checkout, bundle: bundle.clone(), job }).await;
    if let Some(f) = bundle {
        let _ = tokio::fs::remove_file(f).await;
    }
    out
}

/// Do one task in a child process, as the unprivileged user when there is one.
async fn child(t: &Task) -> Result<Value, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let home = std::env::var("QUILL_WORKER_HOME").unwrap_or_else(|_| "/tmp".into());
    let mut c = tokio::process::Command::new(exe);
    c.arg("worker-task")
        .env_clear()
        .env("PATH", format!("{home}/.cargo/bin:{home}/.local/bin:/usr/local/bin:/usr/bin:/bin"))
        .env("HOME", &home)
        .env("LANG", "C.UTF-8")
        .env("CI", "1")
        .env("QUILL_COMMAND_SECS", COMMAND_SECS.to_string())
        .current_dir("/")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    if let (Ok(uid), Ok(gid)) = (std::env::var("QUILL_WORKER_UID"), std::env::var("QUILL_WORKER_GID")) {
        c.uid(uid.parse().map_err(|_| "QUILL_WORKER_UID isn't a number")?).gid(gid.parse().map_err(|_| "QUILL_WORKER_GID isn't a number")?);
    }
    let mut p = c.spawn().map_err(|e| format!("Couldn't start the work: {e}"))?;
    let mut stdin = p.stdin.take().unwrap();
    stdin.write_all(&serde_json::to_vec(t).unwrap_or_default()).await.map_err(|e| e.to_string())?;
    drop(stdin);
    let out = p.wait_with_output().await.map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_slice(&out.stdout).map_err(|_| format!("The work stopped part way. {}", String::from_utf8_lossy(&out.stderr).chars().take(300).collect::<String>()))?;
    match v["error"].as_str() {
        Some(e) => Err(e.to_string()),
        None => Ok(v["value"].clone()),
    }
}

/// `quill worker-task`: the child. Reads a task, writes its answer.
pub async fn task() -> anyhow::Result<()> {
    let t: Task = serde_json::from_reader(std::io::stdin())?;
    let v = match perform(t).await {
        Ok(v) => json!({ "value": v }),
        Err(e) => json!({ "error": e }),
    };
    println!("{v}");
    Ok(())
}

async fn perform(t: Task) -> Result<Value, String> {
    let (dir, job) = (t.dir.as_path(), &t.job);
    if matches!(job.job, Op::Reset) {
        let _ = tokio::fs::remove_dir_all(dir).await;
        return Ok(Value::Null);
    }
    if let Some(b) = &t.bundle {
        checkout(dir, b, &job.branch, &job.work).await.inspect_err(|_| {
            let _ = std::fs::remove_dir_all(dir);
        })?;
    }
    let main = format!("origin/{}", job.branch);
    let folder = dir.canonicalize().map_err(|_| "The code isn't checked out.")?;
    match &job.job {
        Op::Look => {
            let listed = crate::folders::call(&json!({ "folders": [folder] }), "list_files", &json!({})).await?;
            let notes: Vec<String> = crate::folders::notes(&[folder]).into_iter().map(|(_, t)| format!("The project's own notes (follow them):\n{t}")).collect();
            Ok(json!(format!("{}\n\nFiles:\n{listed}", notes.join("\n\n"))))
        }
        Op::Tool { tool, args } => crate::folders::call(&json!({ "folders": [folder] }), tool, args).await.map(Value::String),
        Op::Commit { message } => {
            stay_on(dir, &job.work).await?;
            crate::builds::commit(dir, message).await.map(Value::Bool)
        }
        Op::Undo => {
            stay_on(dir, &job.work).await?;
            crate::builds::undo(dir, Some(&main)).await.map(|_| Value::Null)
        }
        Op::Changes => {
            let base = git(dir, &["merge-base", "HEAD", &main]).await?.trim().to_string();
            Ok(json!({
                "can_undo": crate::builds::undo_target(dir, Some(&main)).await.is_some(),
                "files": crate::code::diff(dir, &base).await,
            }))
        }
        Op::Bundle => {
            stay_on(dir, &job.work).await?;
            crate::builds::commit(dir, "Changes").await?;
            if git(dir, &["diff", "--quiet", &main, "HEAD"]).await.is_ok() {
                return Err("There's nothing to send yet.".into());
            }
            let f = dir.join(".git/quill-out.bundle");
            git(dir, &["bundle", "create", &f.to_string_lossy(), &format!("{main}..{}", job.work)]).await?;
            let bytes = std::fs::read(&f).map_err(|e| e.to_string())?;
            let _ = std::fs::remove_file(&f);
            if bytes.len() > MAX_BUNDLE {
                return Err("The changes are too big to send. Something that isn't source code may have been added.".into());
            }
            Ok(json!(STANDARD.encode(bytes)))
        }
        Op::Reset => Ok(Value::Null),
    }
}

async fn checkout(dir: &Path, bundle: &Path, branch: &str, work: &str) -> Result<(), String> {
    let up = dir.parent().ok_or("No folder to work in.")?;
    git(up, &["clone", "--quiet", "--branch", branch, &bundle.to_string_lossy(), &dir.to_string_lossy()]).await?;
    // Work already sent for review carries on from where it was.
    let from = format!("origin/{work}");
    let from = if git(dir, &["rev-parse", "--verify", "--quiet", &from]).await.is_ok() { from } else { format!("origin/{branch}") };
    git(dir, &["checkout", "--quiet", "--no-track", "-B", work, &from]).await?;
    Ok(())
}

/// A command may have switched branches; the work belongs on its own.
async fn stay_on(dir: &Path, work: &str) -> Result<(), String> {
    if git(dir, &["rev-parse", "--abbrev-ref", "HEAD"]).await?.trim() != work {
        return Err(format!("The code isn't on its own branch any more. Ask Quill to switch back to {work}."));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(work: &str, op: Op) -> Job {
        Job { id: "1".into(), build: "b".into(), branch: "main".into(), work: work.into(), job: op }
    }

    #[tokio::test]
    async fn checks_out_edits_and_hands_the_work_back() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("src");
        std::fs::create_dir_all(&src).unwrap();
        git(&src, &["init", "-q", "-b", "main"]).await.unwrap();
        std::fs::write(src.join("AGENTS.md"), "Use tabs.").unwrap();
        std::fs::write(src.join("a.txt"), "one\n").unwrap();
        git(&src, &["add", "-A"]).await.unwrap();
        git(&src, &["commit", "-qm", "start"]).await.unwrap();
        let bundle = d.path().join("in.bundle");
        git(&src, &["bundle", "create", &bundle.to_string_lossy(), "main"]).await.unwrap();
        let dir = d.path().join("work");
        let go = |op: Op, b: Option<PathBuf>| perform(Task { dir: dir.clone(), bundle: b, job: job("quill/x-1", op) });

        let look = go(Op::Look, Some(bundle)).await.unwrap();
        assert!(look.as_str().unwrap().contains("Use tabs.") && look.as_str().unwrap().contains("a.txt"));
        assert!(go(Op::Bundle, None).await.is_err(), "nothing changed yet");
        let ran = go(Op::Tool { tool: "run_command".into(), args: json!({ "command": "echo two > a.txt && cat a.txt" }) }, None).await.unwrap();
        assert!(ran.as_str().unwrap().contains("two"));
        assert_eq!(go(Op::Commit { message: "Change a".into() }, None).await.unwrap(), json!(true));
        let ch = go(Op::Changes, None).await.unwrap();
        assert_eq!((ch["can_undo"].as_bool(), ch["files"][0]["path"].as_str()), (Some(true), Some("a.txt")));
        let out = go(Op::Bundle, None).await.unwrap();
        let back = d.path().join("out.bundle");
        std::fs::write(&back, STANDARD.decode(out.as_str().unwrap()).unwrap()).unwrap();
        git(&src, &["fetch", "-q", &back.to_string_lossy(), "refs/heads/quill/x-1:refs/heads/quill/x-1"]).await.unwrap();
        assert_eq!(git(&src, &["show", "quill/x-1:a.txt"]).await.unwrap(), "two\n");
        go(Op::Undo, None).await.unwrap();
        assert_eq!(go(Op::Changes, None).await.unwrap()["can_undo"], json!(false));
        go(Op::Reset, None).await.unwrap();
        assert!(!dir.exists());
    }
}
