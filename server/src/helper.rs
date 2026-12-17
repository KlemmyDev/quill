//! The Mac helper: a Quill desktop app connected to a home Quill lends it
//! folders on the computer the app runs on.
//!
//! The app runs this same binary as `quill helper`, signed in as the person
//! using the app. The helper asks the home Quill for work (a long poll), does
//! it with the folder code in `folders.rs`, and posts the result back. The
//! home Quill never connects to the computer: the helper reaches out, so it
//! works through home routers and stops the moment the app quits.

use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{oneshot, Notify};

/// How long a helper counts as there after its last poll.
const SEEN_FOR: Duration = Duration::from_secs(45);
/// How long one poll waits for work before answering "nothing yet".
pub const POLL_WAIT: Duration = Duration::from_secs(25);

/// One piece of folder work, done on the helper's computer.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    /// Check folders someone wants on a chat; answers their real paths.
    Clean { folders: Vec<String> },
    /// Run one folder tool; answers the text for the model.
    Call { folders: Vec<String>, tool: String, args: Value },
    /// Project notes (QUILL.md and friends).
    Notes { folders: Vec<String> },
    /// Slash commands.
    Commands { folders: Vec<String> },
    /// Git changes, for the Changes panel.
    Changes { folders: Vec<String> },
    Commit { folder: String, message: String },
    Undo { folder: String, path: String },
}

impl Op {
    /// Commands may run for two minutes; everything else is quick.
    fn time(&self) -> Duration {
        match self {
            Op::Call { tool, .. } if tool == "run_command" => Duration::from_secs(150),
            Op::Commit { .. } => Duration::from_secs(60),
            _ => Duration::from_secs(30),
        }
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct Job {
    pub id: String,
    #[serde(flatten)]
    pub op: Op,
}

#[derive(Default)]
struct Slot {
    queue: VecDeque<Job>,
    seen: Option<Instant>,
    notify: std::sync::Arc<Notify>,
}

type Waiter = (String, oneshot::Sender<Result<Value, String>>);

#[derive(Default)]
struct Hub {
    slots: Mutex<HashMap<String, Slot>>,
    /// Jobs sent out, by job id: whose they are, and who's waiting.
    waiting: Mutex<HashMap<String, Waiter>>,
}

static HUB: LazyLock<Hub> = LazyLock::new(Hub::default);

pub const OFFLINE: &str = "Quill can't reach the folders on your computer right now. Open the Quill app there, connected to this Quill, and try again.";

/// Whether this person's helper has asked for work lately.
pub fn online(user_id: &str) -> bool {
    HUB.slots.lock().unwrap().get(user_id).and_then(|s| s.seen).is_some_and(|t| t.elapsed() < SEEN_FOR)
}

/// Hand a job to this person's helper and wait for its answer.
pub async fn dispatch(user_id: &str, op: Op) -> Result<Value, String> {
    if !online(user_id) {
        return Err(OFFLINE.into());
    }
    let time = op.time();
    let id = crate::util::new_id();
    let (tx, rx) = oneshot::channel();
    HUB.waiting.lock().unwrap().insert(id.clone(), (user_id.to_string(), tx));
    {
        let mut slots = HUB.slots.lock().unwrap();
        let slot = slots.entry(user_id.to_string()).or_default();
        slot.queue.push_back(Job { id: id.clone(), op });
        slot.notify.notify_one();
    }
    let out = tokio::time::timeout(time, rx).await;
    HUB.waiting.lock().unwrap().remove(&id);
    match out {
        Ok(Ok(r)) => r,
        Ok(Err(_)) => Err(OFFLINE.into()),
        Err(_) => {
            // Not picked up: take it back so a helper starting later doesn't run it.
            if let Some(s) = HUB.slots.lock().unwrap().get_mut(user_id) {
                s.queue.retain(|j| j.id != id);
            }
            Err("Your computer took too long to answer.".into())
        }
    }
}

/// The helper asks for work: the next job, or none after a while.
pub async fn next(user_id: &str) -> Option<Job> {
    let deadline = Instant::now() + POLL_WAIT;
    loop {
        let notify = {
            let mut slots = HUB.slots.lock().unwrap();
            let slot = slots.entry(user_id.to_string()).or_default();
            slot.seen = Some(Instant::now());
            if let Some(job) = slot.queue.pop_front() {
                return Some(job);
            }
            slot.notify.clone()
        };
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() || tokio::time::timeout(left, notify.notified()).await.is_err() {
            if let Some(s) = HUB.slots.lock().unwrap().get_mut(user_id) {
                s.seen = Some(Instant::now());
            }
            return None;
        }
    }
}

/// The helper's answer to a job. Only the person the job was for can answer.
pub fn finish(user_id: &str, id: &str, result: Result<Value, String>) -> bool {
    let mut waiting = HUB.waiting.lock().unwrap();
    match waiting.get(id) {
        Some((owner, _)) if owner == user_id => {
            let (_, tx) = waiting.remove(id).unwrap();
            let _ = tx.send(result);
            true
        }
        _ => false,
    }
}

/// The helper itself (`quill helper`): ask the home Quill for folder work,
/// do it here, send back the answer. Exits with code 3 when signed out, so
/// the app can sign it in again.
pub async fn run() -> anyhow::Result<()> {
    let base = std::env::var("QUILL_HELPER_URL").map_err(|_| anyhow::anyhow!("QUILL_HELPER_URL isn't set"))?;
    let cookie = std::env::var("QUILL_HELPER_COOKIE").map_err(|_| anyhow::anyhow!("QUILL_HELPER_COOKIE isn't set"))?;
    let base = base.trim_end_matches('/').to_string();
    let http = reqwest::Client::builder().timeout(POLL_WAIT + Duration::from_secs(15)).build()?;
    eprintln!("Quill helper: lending this computer's folders to {base}");
    let mut quiet = 0u32;
    loop {
        let r = http.get(format!("{base}/api/helper/next")).header("cookie", &cookie).send().await;
        let r = match r {
            Ok(r) => r,
            Err(e) => {
                quiet += 1;
                if quiet == 1 {
                    eprintln!("Quill helper: can't reach {base} ({e}); trying again");
                }
                tokio::time::sleep(Duration::from_secs(5)).await;
                continue;
            }
        };
        quiet = 0;
        if r.status() == reqwest::StatusCode::UNAUTHORIZED {
            eprintln!("Quill helper: signed out");
            std::process::exit(3);
        }
        if !r.status().is_success() {
            eprintln!("Quill helper: the home Quill said {}", r.status());
            tokio::time::sleep(Duration::from_secs(10)).await;
            continue;
        }
        let body: Value = r.json().await.unwrap_or_default();
        if body.get("op").is_none() {
            continue;
        }
        let id = body["id"].as_str().unwrap_or_default().to_string();
        let (http, base, cookie) = (http.clone(), base.clone(), cookie.clone());
        tokio::spawn(async move {
            let answer = match serde_json::from_value::<Op>(body) {
                Ok(op) => match crate::folders::run(op).await {
                    Ok(v) => serde_json::json!({ "id": id, "ok": true, "value": v }),
                    Err(e) => serde_json::json!({ "id": id, "ok": false, "error": e }),
                },
                Err(e) => serde_json::json!({ "id": id, "ok": false, "error": format!("This Quill app is too old for that ({e}). Update it.") }),
            };
            let _ = http.post(format!("{base}/api/helper/done")).header("cookie", &cookie).json(&answer).send().await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn jobs_go_to_the_right_helper() {
        let (me, other) = (crate::util::new_id(), crate::util::new_id());
        assert!(!online(&me));
        assert_eq!(dispatch(&me, Op::Notes { folders: vec![] }).await.unwrap_err(), OFFLINE);

        // A helper starts polling, which makes it online.
        let poll = tokio::spawn({
            let me = me.clone();
            async move { next(&me).await }
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(online(&me));

        // A job reaches this person's helper; another person can't answer it.
        let ask = tokio::spawn({
            let me = me.clone();
            async move { dispatch(&me, Op::Changes { folders: vec!["/x".into()] }).await }
        });
        let job = poll.await.unwrap().expect("a job");
        assert!(matches!(job.op, Op::Changes { .. }));
        assert!(!finish(&other, &job.id, Ok(Value::Null)));
        assert!(finish(&me, &job.id, Ok(serde_json::json!(["done"]))));
        assert_eq!(ask.await.unwrap().unwrap(), serde_json::json!(["done"]));
        assert!(!online(&other));
    }
}
