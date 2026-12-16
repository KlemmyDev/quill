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
/// At most this many requests to sum up one stretch of a chat; anything
/// older than that is left out.
const MAX_PIECES: usize = 6;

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

/// Splits a stretch of chat into pieces that each fit one request to a model
/// holding `room` tokens (leaving space for the summary so far and the reply).
/// Keeps the newest `max` pieces; older ones are dropped with a note.
fn pieces(lines: &[String], room: usize, max: usize) -> Vec<String> {
    let cap = (room.saturating_sub(1500) * CHARS_PER_TOKEN / 2).max(2000);
    let mut out: Vec<String> = vec![];
    let mut cur = String::new();
    for l in lines {
        if !cur.is_empty() && cur.len() + l.len() > cap {
            out.push(std::mem::take(&mut cur));
        }
        cur.push_str(l);
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    if out.len() > max {
        let drop = out.len() - max;
        out.drain(..drop);
        out[0] = format!("[Some of the oldest messages are left out.]\n{}", out[0]);
    }
    out
}

fn summary_request(user: &User, earlier: &str, transcript: &str) -> Vec<ChatMessage> {
    let ask = if earlier.is_empty() {
        format!("Sum up this part of the chat:\n\n{transcript}")
    } else {
        format!("The summary so far:\n{earlier}\n\nWhat was said after that:\n\n{transcript}\n\nWrite one updated summary that covers both.")
    };
    vec![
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
    ]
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
    let mut lines: Vec<String> = vec![];
    for &i in fold {
        let m = &history[i];
        let who = if m.role == "user" { user.display_name.as_str() } else { "Quill" };
        let pics = crate::files::picture_note(m.attachments.as_deref());
        lines.push(format!("{who}: {}{pics}\n\n", m.content.chars().take(4000).collect::<String>()));
    }
    // The home server writes the summary, so each request has to fit there,
    // even when the chat itself runs on a far bigger online model. A stretch
    // too long for one request is summed up in pieces, oldest first.
    let model = store::model_settings(&s.db, &s.cfg).await?;
    let home_room = s.per_slot(&model).await.map(|v| v as usize).unwrap_or(8192).min(slot);
    let mut summary = earlier;
    for piece in pieces(&lines, home_room, MAX_PIECES) {
        let budget = home_room.saturating_sub(1500).saturating_mul(CHARS_PER_TOKEN).saturating_sub(summary.len()).max(2000);
        let piece = if piece.len() > budget {
            let cut = (piece.len() - budget..piece.len()).find(|i| piece.is_char_boundary(*i)).unwrap_or(0);
            format!("[Some of the oldest messages are left out.]\n{}", &piece[cut..])
        } else {
            piece
        };
        // Wait for a free slot like any reply, so this never jumps the queue.
        let _slot = s.slots.acquire_as(crate::slots::Holder::quill("Summing up a long chat"), |_| {}).await;
        summary = llm::complete(&s.http, &model.base_url, &model.api_key, model.helper(), summary_request(user, &summary, &piece), 6000).await?;
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_stretches_are_split_to_fit_the_home_server() {
        let lines: Vec<String> = (0..100).map(|i| format!("{i}: {}\n\n", "x".repeat(1000))).collect();
        // A home model holding 8k tokens takes ~10k characters per piece.
        let p = pieces(&lines, 8192, 100);
        assert!(p.len() > 5 && p.iter().all(|x| x.len() <= 11_000));
        assert!(p[0].starts_with("0: ") && p.last().unwrap().contains("99: "), "oldest first, nothing lost");
        let few = pieces(&lines, 8192, 3);
        assert_eq!(few.len(), 3);
        assert!(few[0].starts_with("[Some of the oldest") && few[2].contains("99: "), "keeps the newest");
        assert_eq!(pieces(&lines[..2], 1_000_000, 6).len(), 1);
    }
}
