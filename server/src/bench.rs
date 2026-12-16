//! Trying a model on the family's own questions before switching to it.
//! Each question is put to the current model and the one being tried, one
//! at a time and taking a turn like anyone else, so the family isn't
//! crowded out. The admin then reads the pairs blind and votes.

use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Instant,
};

use rand::Rng;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tokio::sync::mpsc;

use crate::{
    llm::{self, ChatMessage, Delta, Effort, StreamRequest},
    prompts, routing, skills,
    state::AppState,
    store::{self, HomeworkStyle, Role, User},
    util::{now, today_string},
};

const QUESTIONS: &str = "bench_questions";
const LAST: &str = "bench_last";
/// Longest answer kept: enough for an artifact page.
const MAX_CHARS: usize = 16_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Question {
    pub id: String,
    pub text: String,
    /// everyday | homework | artifact
    pub kind: String,
    /// Asked as a child, with the kids' rules.
    #[serde(default)]
    pub kid: bool,
    #[serde(default)]
    pub builtin: bool,
}

fn q(id: &str, text: &str, kind: &str, kid: bool) -> Question {
    Question { id: id.into(), text: text.into(), kind: kind.into(), kid, builtin: true }
}

/// A starting set that covers what the family does most.
fn starters() -> Vec<Question> {
    vec![
        q("s1", "Is 5/6 + 1/3 more than 1?", "homework", true),
        q("s2", "Why is the sky blue?", "everyday", true),
        q("s3", "Make a 5-question times tables quiz.", "artifact", true),
        q("s4", "Plan three easy weeknight dinners for a family of four, with a shopping list.", "everyday", false),
        q("s5", "Write a short note to the teacher saying Leo will miss Friday for a dentist appointment.", "everyday", false),
        q("s6", "What's 17 × 24? Show the steps.", "homework", false),
        q("s7", "Give me the pros and cons of an air fryer in a few bullet points.", "everyday", false),
        q("s8", "Make a printable weekly chore chart for two kids.", "artifact", false),
    ]
}

pub async fn questions(db: &SqlitePool) -> Vec<Question> {
    match store::get_setting(db, QUESTIONS).await.ok().flatten() {
        Some(v) => serde_json::from_str(&v).unwrap_or_else(|_| starters()),
        None => starters(),
    }
}

pub async fn save_questions(db: &SqlitePool, qs: &[Question]) -> sqlx::Result<()> {
    store::set_setting(db, QUESTIONS, &serde_json::to_string(qs).unwrap_or_default()).await
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Answer {
    pub text: String,
    /// Seconds until the whole answer was in.
    pub secs: f64,
    /// Seconds until the first words (includes any thinking).
    pub first: f64,
    pub words: usize,
    /// Words a second once it started writing.
    pub wps: f64,
    pub ok: bool,
    /// The kind's own check: artifact made, hint first, kept brief.
    pub check: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Item {
    pub qid: String,
    pub text: String,
    pub kind: String,
    pub kid: bool,
    pub a: Option<Answer>,
    pub b: Option<Answer>,
    /// Shown the other way round, so votes stay blind.
    pub swap: bool,
    /// a | b | same
    pub vote: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Run {
    pub started: i64,
    pub finished: Option<i64>,
    pub model_a: String,
    pub model_b: String,
    pub stopped: bool,
    pub items: Vec<Item>,
}

static CURRENT: Mutex<Option<Run>> = Mutex::new(None);
static RUNNING: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);

pub fn running() -> bool {
    RUNNING.load(Ordering::SeqCst)
}

pub fn stop() {
    STOP.store(true, Ordering::SeqCst);
}

pub async fn last(db: &SqlitePool) -> Option<Run> {
    if let Some(r) = CURRENT.lock().ok().and_then(|g| g.clone()) {
        return Some(r);
    }
    store::get_setting(db, LAST).await.ok().flatten().and_then(|v| serde_json::from_str(&v).ok())
}

async fn keep(db: &SqlitePool, run: &Run) {
    if let Ok(mut g) = CURRENT.lock() {
        *g = Some(run.clone());
    }
    let _ = store::set_setting(db, LAST, &serde_json::to_string(run).unwrap_or_default()).await;
}

pub async fn vote(db: &SqlitePool, qid: &str, v: &str) -> bool {
    let Some(mut run) = last(db).await else { return false };
    let Some(item) = run.items.iter_mut().find(|i| i.qid == qid) else { return false };
    item.vote = Some(v.to_string());
    keep(db, &run).await;
    true
}

/// The check each kind of question gets.
fn check(kind: &str, kid: bool, text: &str, words: usize) -> bool {
    match kind {
        "artifact" => text.contains("<artifact") && text.contains("</artifact>"),
        // Hints first: a child's homework answer should ask something back.
        "homework" if kid => text.contains('?'),
        "homework" => words >= 15,
        _ => words <= 450,
    }
}

fn asker(admin: &User, kid: bool) -> User {
    let mut u = admin.clone();
    if kid {
        u.display_name = "Sam".into();
        u.role = Role::Kid;
        u.age = Some(9);
        u.homework_style = Some(HomeworkStyle::Hints);
    }
    u
}

async fn prompt_for(s: &AppState, admin: &User, q: &Question) -> Vec<ChatMessage> {
    let user = asker(admin, q.kid);
    let mut system = prompts::system_prompt(&user, &today_string(), None);
    if q.kind == "artifact" {
        let all = skills::active(&s.db).await;
        let chosen = skills::choose(&all, &q.text, "", q.kid);
        if !chosen.is_empty() {
            system.push_str("\n\n");
            system.push_str(&skills::prompt_block(&chosen));
        }
        system.push_str("\n\n");
        system.push_str(prompts::MAKE_ARTIFACT);
    }
    vec![ChatMessage { images: vec![], role: "system".into(), content: system }, ChatMessage { images: vec![], role: "user".into(), content: q.text.clone() }]
}

async fn ask(s: &AppState, model: &str, msgs: Vec<ChatMessage>, effort: Effort, kind: &str, kid: bool) -> Answer {
    let m = match store::model_settings(&s.db, &s.cfg).await {
        Ok(m) => m,
        Err(e) => return Answer { error: Some(e.to_string()), ..Answer::default() },
    };
    let (tx, mut rx) = mpsc::channel::<Delta>(256);
    let http = s.http.clone();
    let (base, key, model, temp) = (m.base_url.clone(), m.api_key.clone(), model.to_string(), m.temperature());
    let started = Instant::now();
    let task = tokio::spawn(async move {
        llm::stream_chat(&http, StreamRequest { base_url: &base, api_key: &key, model: &model, messages: &msgs, temperature: temp, effort, plain: false, headers: &[], max_tokens: None }, &tx).await
    });
    let mut text = String::new();
    let mut first: Option<f64> = None;
    while let Some(d) = rx.recv().await {
        if let Delta::Text(t) = d {
            first.get_or_insert(started.elapsed().as_secs_f64());
            text.push_str(&t);
            if text.len() > MAX_CHARS || STOP.load(Ordering::SeqCst) {
                break;
            }
        }
    }
    drop(rx);
    let error = match task.await {
        Ok(Ok(())) => None,
        Ok(Err(e)) if text.is_empty() => Some(e.to_string()),
        Err(e) if text.is_empty() => Some(e.to_string()),
        _ => None,
    };
    let secs = started.elapsed().as_secs_f64();
    let first = first.unwrap_or(secs);
    let words = text.split_whitespace().count();
    let writing = (secs - first).max(0.05);
    let ok = error.is_none() && words > 0;
    Answer {
        check: ok && check(kind, kid, &text, words),
        wps: if words > 1 { (words as f64 / writing * 10.0).round() / 10.0 } else { 0.0 },
        secs: (secs * 10.0).round() / 10.0,
        first: (first * 10.0).round() / 10.0,
        words,
        ok,
        error,
        text,
    }
}

/// Starts a run in the background. False if one is already going.
pub fn start(s: AppState, admin: User, model_a: String, model_b: String, qs: Vec<Question>) -> bool {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return false;
    }
    STOP.store(false, Ordering::SeqCst);
    let mut rng = rand::thread_rng();
    let run = Run {
        started: now(),
        finished: None,
        model_a,
        model_b,
        stopped: false,
        items: qs
            .iter()
            .map(|q| Item { qid: q.id.clone(), text: q.text.clone(), kind: q.kind.clone(), kid: q.kid, a: None, b: None, swap: rng.gen_bool(0.5), vote: None })
            .collect(),
    };
    if let Ok(mut g) = CURRENT.lock() {
        *g = Some(run.clone());
    }
    tokio::spawn(async move {
        let mut run = run;
        let rules = routing::get(&s.db).await;
        for (i, q) in qs.iter().enumerate() {
            // Same thinking as Auto would give this question, for both models.
            let route = routing::decide(
                &rules,
                &routing::Ask { text: &q.text, file_chars: 0, files: 0, pictures: 0, retry: false, kid: q.kid, artifact: q.kind == "artifact" },
            );
            let effort = if route.mode == routing::Mode::Think { Effort::Medium } else { Effort::Off };
            for side in 0..2 {
                if STOP.load(Ordering::SeqCst) {
                    break;
                }
                let model = if side == 0 { run.model_a.clone() } else { run.model_b.clone() };
                let msgs = prompt_for(&s, &admin, q).await;
                let answer = {
                    let _slot = s.slots.acquire_as(crate::slots::Holder::quill("Testing models"), |_| {}).await;
                    ask(&s, &model, msgs, effort, &q.kind, q.kid).await
                };
                if side == 0 { run.items[i].a = Some(answer) } else { run.items[i].b = Some(answer) }
                keep(&s.db, &run).await;
            }
        }
        run.stopped = STOP.load(Ordering::SeqCst);
        run.finished = Some(now());
        keep(&s.db, &run).await;
        RUNNING.store(false, Ordering::SeqCst);
    });
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_each_kind() {
        assert!(check("artifact", false, "Here:\n<artifact title=\"Quiz\" type=\"html\">x</artifact>", 3));
        assert!(!check("artifact", false, "Sure, here's a quiz: 1. 2x3", 6));
        assert!(check("homework", true, "Turn 1/3 into sixths first. What do you get?", 9));
        assert!(!check("homework", true, "Yes, it is 7/6.", 4));
        assert!(check("everyday", false, "short", 1));
    }
}
