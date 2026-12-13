//! Keeps long chats going: once a chat fills most of what the model can hold,
//! Quill sums up the older messages in the background and carries that
//! summary forward, so the same chat can continue for a long time.
//!
//! A summary is saved as a `system` message whose attachments say
//! `{"kind":"compaction","through":"<id>","count":n}`: every message up to and
//! including `through` is covered by it. Each new summary folds in the one
//! before, so only the latest is ever sent to the model.

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

use serde::Deserialize;
use serde_json::json;

use crate::llm::{self, ChatMessage};
use crate::state::AppState;
use crate::store::{self, Message, NewMessage, User};

/// Sum up once the prompt passes this share of the chat's room.
const START_AT: f64 = 0.6;
/// The newest messages always stay word for word.
const KEEP_RECENT: usize = 6;
/// Don't bother summing up fewer than this many messages.
const MIN_TO_FOLD: usize = 4;
const CHARS_PER_TOKEN: usize = 3;

#[derive(Deserialize)]
struct Marker {
    kind: String,
    through: String,
    #[serde(default)]
    count: usize,
}

/// The latest summary in a chat: its text, the position in `history` of the
/// last message it covers, and how many messages it covers in all.
pub struct Latest<'a> {
    pub summary: &'a str,
    pub through: usize,
    pub count: usize,
}

fn marker(m: &Message) -> Option<Marker> {
    if m.role != "system" {
        return None;
    }
    let mk: Marker = serde_json::from_str(m.attachments.as_deref()?).ok()?;
    (mk.kind == "compaction").then_some(mk)
}

pub fn is_summary(m: &Message) -> bool {
    marker(m).is_some()
}

pub fn latest(history: &[Message]) -> Option<Latest<'_>> {
    history.iter().rev().find_map(|m| {
        let mk = marker(m)?;
        let through = history.iter().position(|x| x.id == mk.through)?;
        Some(Latest { summary: &m.content, through, count: mk.count })
    })
}

fn running() -> &'static Mutex<HashSet<String>> {
    static R: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    R.get_or_init(Default::default)
}

/// Called after a reply: sums up the older part of the chat if it's getting
/// full. Runs in the background; a failure just means trying next time.
pub async fn maybe(s: AppState, user: User, chat_id: String, per_slot: Option<usize>, prompt_tokens: i64) {
    let Some(slot) = per_slot else { return };
    if (prompt_tokens as f64) < START_AT * slot as f64 {
        return;
    }
    if !running().lock().unwrap().insert(chat_id.clone()) {
        return; // already summing this chat up
    }
    if let Err(e) = run(&s, &user, &chat_id, slot).await {
        tracing::warn!(error = %e, chat = %chat_id, "compact: couldn't sum up the chat");
    }
    running().lock().unwrap().remove(&chat_id);
}

async fn run(s: &AppState, user: &User, chat_id: &str, slot: usize) -> anyhow::Result<()> {
    let history = store::messages(&s.db, chat_id).await?;
    let prev = latest(&history);
    let start = prev.as_ref().map(|p| p.through + 1).unwrap_or(0);
    let talk: Vec<usize> = (start..history.len())
        .filter(|&i| {
            let m = &history[i];
            m.role != "system" && !m.content.is_empty() && m.status != "error"
        })
        .collect();
    if talk.len() < KEEP_RECENT + MIN_TO_FOLD {
        return Ok(());
    }
    let fold = &talk[..talk.len() - KEEP_RECENT];
    let through = *fold.last().unwrap();

    let mut earlier = String::new();
    if let Some(p) = &prev {
        earlier = p.summary.to_string();
    } else if let Some(carried) = history.iter().find(|m| m.role == "system" && !is_summary(m)) {
        earlier = carried.content.clone();
    }
    let mut transcript = String::new();
    for &i in fold {
        let m = &history[i];
        let who = if m.role == "user" { user.display_name.as_str() } else { "Quill" };
        let pics = crate::files::picture_note(m.attachments.as_deref());
        transcript.push_str(&format!("{who}: {}{pics}\n\n", m.content.chars().take(4000).collect::<String>()));
    }
    // One request has to fit: keep the newest part if it's too long.
    let budget = slot.saturating_sub(1500) * CHARS_PER_TOKEN;
    let budget = budget.saturating_sub(earlier.len());
    if transcript.len() > budget {
        let cut = transcript.len() - budget;
        let cut = (cut..transcript.len()).find(|i| transcript.is_char_boundary(*i)).unwrap_or(0);
        transcript = format!("[Some of the oldest messages are left out.]\n{}", &transcript[cut..]);
    }
    let ask = if earlier.is_empty() {
        format!("Sum up this part of the chat:\n\n{transcript}")
    } else {
        format!("The summary so far:\n{earlier}\n\nWhat was said after that:\n\n{transcript}\n\nWrite one updated summary that covers both.")
    };
    let messages = vec![
        ChatMessage { images: vec![],
            role: "system".into(),
            content: format!(
                "You keep a running summary of a long chat between {name} and Quill, their family's assistant, \
                 so the chat can carry on without the older messages. Keep every decision, fact, name, number, \
                 date, list, preference and open question. Leave out greetings and chit-chat. Write plain \
                 bullet points, at most about 300 words, about {name} by name.",
                name = user.display_name
            ),
        },
        ChatMessage { images: vec![], role: "user".into(), content: ask },
    ];

    // Wait for a free slot like any reply, so this never jumps the queue.
    let _slot = s.slots.acquire_as(crate::slots::Holder::quill("Summing up a long chat"), |_| {}).await;
    let model = store::model_settings(&s.db, &s.cfg).await?;
    let summary = llm::complete(&s.http, &model.base_url, &model.api_key, model.helper(), messages, 6000).await?;
    let summary = summary.trim();
    if summary.is_empty() {
        anyhow::bail!("the model wrote an empty summary");
    }
    let count = prev.as_ref().map(|p| p.count).unwrap_or(0) + fold.len();
    store::add_message(&s.db, NewMessage {
        chat_id,
        role: "system",
        content: summary,
        reasoning: None,
        status: "done",
        tokens: None,
        memories: None,
        attachments: Some(&json!({ "kind": "compaction", "through": history[through].id, "count": count }).to_string()),
    })
    .await?;
    tracing::info!(chat = %chat_id, messages = count, "compact: summed up the older part of the chat");
    Ok(())
}
