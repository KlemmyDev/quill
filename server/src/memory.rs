//! Memory files: small notes Quill keeps about each person.
//!
//! Each note is one Markdown file in the person's own folder,
//! `users/<username>/memory/<id>.md`, with a short header:
//!
//! ```text
//! ---
//! title: Dinner preferences
//! topic: food
//! keywords: dinner, meals, mushrooms, recipes
//! always: false
//! source: learned
//! updated: 1765584000
//! ---
//! Leo won't eat mushrooms. Weeknight dinners should take under 40 minutes.
//! ```
//!
//! The files are the source of truth, so they can be read, edited, backed up
//! or deleted by hand. Two jobs use them:
//!
//! * **Choosing** ([`select`]): before each reply, the newest message (plus a
//!   little of the conversation before it) is matched against every note. A
//!   note is sent to the model when its words overlap the message, or its
//!   topic matches what kind of request this is. `always` notes go every time.
//!   Only a few short notes are sent, so a small local model isn't swamped.
//! * **Learning** ([`learn`]): after a reply, when the model has a free slot,
//!   Quill asks it whether the exchange taught anything lasting about the
//!   person, and adds or updates a note. It never waits for a busy model.

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::mpsc;

use crate::{
    llm::{self, ChatMessage, Delta, StreamRequest},
    state::AppState,
    store::{self, Role, User},
    util::now,
};

/// The topics Quill sorts notes and requests into.
pub const TOPICS: &[&str] = &["food", "school", "family", "home", "work", "tech", "health", "hobbies", "travel", "money", "style", "other"];

/// At most this many notes per person; the oldest learned ones make room.
const MAX_NOTES: usize = 60;
/// A note's text is kept short so several fit in a prompt.
const MAX_TEXT: usize = 400;
/// Notes sent with one reply.
const MAX_PICKED: usize = 5;
/// Characters of notes sent with one reply (about 400 tokens).
const PICK_BUDGET: usize = 1400;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Note {
    pub id: String,
    pub title: String,
    pub topic: String,
    pub keywords: Vec<String>,
    pub always: bool,
    /// "learned" (Quill wrote it) or "manual" (the person did).
    pub source: String,
    pub updated: i64,
    pub text: String,
}

pub fn dir(data_dir: &Path, username: &str) -> PathBuf {
    data_dir.join("users").join(username.to_lowercase()).join("memory")
}

/// Ids are file names, so only safe characters are allowed.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn slug(title: &str) -> String {
    let mut s = String::new();
    for c in title.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            s.push(c);
        } else if !s.ends_with('-') && !s.is_empty() {
            s.push('-');
        }
        if s.len() >= 48 {
            break;
        }
    }
    let s = s.trim_end_matches('-').to_string();
    if s.is_empty() { "note".into() } else { s }
}

pub fn normalize_topic(t: &str) -> String {
    let t = t.trim().to_lowercase();
    if TOPICS.contains(&t.as_str()) { t } else { "other".into() }
}

// ---------- files ----------

pub fn parse(id: &str, raw: &str) -> Option<Note> {
    let rest = raw.strip_prefix("---")?;
    let end = rest.find("\n---")?;
    let (head, body) = (&rest[..end], &rest[end + 4..]);
    let mut n = Note {
        id: id.to_string(),
        title: id.replace('-', " "),
        topic: "other".into(),
        keywords: vec![],
        always: false,
        source: "manual".into(),
        updated: 0,
        text: body.trim().to_string(),
    };
    for line in head.lines() {
        let Some((k, v)) = line.split_once(':') else { continue };
        let v = v.trim();
        match k.trim() {
            "title" => n.title = v.to_string(),
            "topic" => n.topic = normalize_topic(v),
            "keywords" => n.keywords = v.split(',').map(|w| w.trim().to_lowercase()).filter(|w| !w.is_empty()).collect(),
            "always" => n.always = v == "true",
            "source" => n.source = if v == "learned" { "learned".into() } else { "manual".into() },
            "updated" => n.updated = v.parse().unwrap_or(0),
            _ => {}
        }
    }
    Some(n)
}

pub fn render(n: &Note) -> String {
    let one_line = |s: &str| s.replace(['\n', '\r'], " ");
    format!(
        "---\ntitle: {}\ntopic: {}\nkeywords: {}\nalways: {}\nsource: {}\nupdated: {}\n---\n{}\n",
        one_line(&n.title),
        n.topic,
        one_line(&n.keywords.join(", ")),
        n.always,
        n.source,
        n.updated,
        n.text.trim()
    )
}

pub async fn list(dir: &Path) -> Vec<Note> {
    let mut out = vec![];
    let Ok(mut rd) = tokio::fs::read_dir(dir).await else { return out };
    while let Ok(Some(e)) = rd.next_entry().await {
        let path = e.path();
        let Some(id) = path.file_name().and_then(|f| f.to_str()).and_then(|f| f.strip_suffix(".md")) else { continue };
        if !valid_id(id) {
            continue;
        }
        if let Ok(raw) = tokio::fs::read_to_string(&path).await {
            if let Some(n) = parse(id, &raw) {
                out.push(n);
            }
        }
    }
    out.sort_by(|a, b| b.updated.cmp(&a.updated));
    out
}

/// Write a note. A new note gets an id from its title.
pub async fn save(dir: &Path, mut n: Note) -> std::io::Result<Note> {
    tokio::fs::create_dir_all(dir).await?;
    n.title = n.title.trim().chars().take(80).collect();
    n.text = n.text.trim().chars().take(MAX_TEXT).collect();
    n.topic = normalize_topic(&n.topic);
    n.keywords = n.keywords.iter().map(|k| k.trim().to_lowercase()).filter(|k| !k.is_empty()).take(12).collect();
    n.updated = now();
    if !valid_id(&n.id) {
        let base = slug(&n.title);
        let mut id = base.clone();
        let mut i = 2;
        while tokio::fs::try_exists(dir.join(format!("{id}.md"))).await.unwrap_or(false) {
            id = format!("{base}-{i}");
            i += 1;
        }
        n.id = id;
    }
    // Write then rename, so a crash never leaves half a note.
    let tmp = dir.join(format!(".{}.tmp", n.id));
    tokio::fs::write(&tmp, render(&n)).await?;
    tokio::fs::rename(&tmp, dir.join(format!("{}.md", n.id))).await?;
    Ok(n)
}

pub async fn delete(dir: &Path, id: &str) -> std::io::Result<()> {
    if !valid_id(id) {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "bad id"));
    }
    tokio::fs::remove_file(dir.join(format!("{id}.md"))).await
}

// ---------- choosing notes for a reply ----------

const STOP: &[&str] = &[
    "the", "a", "an", "and", "or", "but", "to", "of", "in", "on", "for", "with", "at", "by", "from", "is", "are", "was", "were", "be", "been", "it", "its", "this", "that", "these",
    "those", "i", "me", "my", "we", "our", "you", "your", "he", "she", "they", "them", "his", "her", "their", "what", "which", "who", "how", "why", "when", "where", "can", "could",
    "would", "should", "will", "do", "does", "did", "have", "has", "had", "not", "no", "yes", "so", "if", "then", "than", "about", "into", "up", "out", "just", "please", "some",
    "any", "all", "more", "make", "get", "help", "want", "need", "like", "know", "tell", "give", "let", "us", "am", "also", "there", "here", "one", "very",
];

/// Lower-case words with a light plural/tense trim, so "meals" meets "meal".
pub fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() > 1 && !STOP.contains(w))
        .map(stem)
        // Check again after trimming, so "wanted" and "wants" drop out like "want".
        .filter(|w| !STOP.contains(&w.as_str()))
        .collect()
}

fn stem(w: &str) -> String {
    for suf in ["ing", "ies", "es", "ed", "s"] {
        if w.len() > suf.len() + 3 {
            if let Some(base) = w.strip_suffix(suf) {
                return if suf == "ies" { format!("{base}y") } else { base.to_string() };
            }
        }
    }
    w.to_string()
}

/// Words that say what kind of request a message is. Kept small and plain;
/// a note's own keywords do most of the matching.
const TOPIC_WORDS: &[(&str, &[&str])] = &[
    ("food", &["dinner", "lunch", "breakfast", "meal", "recipe", "cook", "bake", "food", "eat", "snack", "grocery", "shopping", "kitchen", "allerg", "vegetarian", "menu"]),
    ("school", &["homework", "school", "teacher", "class", "math", "maths", "spelling", "read", "science", "fraction", "test", "exam", "lesson", "grade", "year", "learn", "times", "table"]),
    ("family", &["mom", "mum", "dad", "kid", "child", "son", "daughter", "brother", "sister", "grandma", "grandpa", "birthday", "family", "parent"]),
    ("home", &["house", "garden", "chore", "clean", "room", "repair", "fix", "furniture", "move", "plant", "pet", "dog", "cat"]),
    ("work", &["work", "job", "meeting", "boss", "colleague", "email", "client", "project", "deadline", "office", "report"]),
    ("tech", &["code", "program", "server", "computer", "app", "bug", "python", "rust", "typescript", "linux", "network", "proxmox", "docker", "git", "script"]),
    ("health", &["doctor", "health", "sick", "medicine", "sleep", "exercise", "run", "gym", "diet", "symptom", "pain"]),
    ("hobbies", &["game", "draw", "music", "sport", "soccer", "football", "lego", "book", "story", "craft", "paint", "film", "movie", "dinosaur"]),
    ("travel", &["trip", "travel", "holiday", "vacation", "flight", "hotel", "drive", "visit", "camp"]),
    ("money", &["money", "budget", "save", "bill", "cost", "price", "bank", "pay", "insurance", "tax"]),
];

pub fn topics_of(ws: &[String]) -> HashSet<&'static str> {
    let mut out = HashSet::new();
    for (topic, cues) in TOPIC_WORDS {
        if ws.iter().any(|w| cues.iter().any(|c| w.starts_with(c))) {
            out.insert(*topic);
        }
    }
    out
}

/// Pick the notes worth sending with this reply.
///
/// `latest` is the person's newest message; `context` is a little of the
/// conversation before it, which counts for less.
pub fn select<'a>(notes: &'a [Note], latest: &str, context: &str) -> Vec<&'a Note> {
    let latest_w = words(latest);
    let context_w = words(context);
    // What the newest message is about counts fully; earlier messages only a
    // little, so changing the subject drops notes from the old one.
    let latest_topics = topics_of(&latest_w);
    let context_topics = topics_of(&context_w);

    // How rare each word is across the notes, so "the family" doesn't match everything.
    let docs: Vec<HashSet<String>> = notes
        .iter()
        .map(|n| words(&format!("{} {} {}", n.title, n.keywords.join(" "), n.text)).into_iter().collect())
        .collect();
    let mut df: HashMap<&str, usize> = HashMap::new();
    for d in &docs {
        for w in d {
            *df.entry(w.as_str()).or_default() += 1;
        }
    }
    let idf = |w: &str| {
        let n = notes.len() as f32;
        ((n + 1.0) / (*df.get(w).unwrap_or(&0) as f32 + 0.5)).ln().max(0.1)
    };

    let mut scored: Vec<(f32, &Note)> = vec![];
    for (n, doc) in notes.iter().zip(&docs) {
        if n.always {
            continue;
        }
        let head: HashSet<String> = words(&format!("{} {}", n.title, n.keywords.join(" "))).into_iter().collect();
        let mut score = 0.0;
        // Separate pieces of evidence that the note fits. One shared word is
        // not enough: a note needs two, such as two of its keywords, or a
        // keyword plus the request being about the note's topic. Words found
        // only in the note's text count half.
        let mut evidence = 0.0;
        let mut latest_evidence = 0.0;
        for (ws, weight, is_latest) in [(&latest_w, 1.0, true), (&context_w, 0.35, false)] {
            let mut seen = HashSet::new();
            for w in ws.iter() {
                if !seen.insert(w) {
                    continue;
                }
                let e = if head.contains(w) {
                    score += 2.0 * weight * idf(w);
                    1.0
                } else if doc.contains(w) {
                    score += weight * idf(w);
                    if is_latest { 0.5 } else { 0.0 }
                } else {
                    continue;
                };
                evidence += e;
                if is_latest {
                    latest_evidence += e;
                }
            }
        }
        if latest_topics.contains(n.topic.as_str()) {
            score += 1.2;
            evidence += 1.0;
            latest_evidence += 1.0;
        } else if context_topics.contains(n.topic.as_str()) {
            score += 0.4;
            evidence += 0.5;
        }
        // The newest message must itself point at the note, so earlier
        // messages alone can't keep it once the subject changes.
        if evidence < 2.0 || latest_evidence < 1.0 {
            continue;
        }
        if score >= 1.2 {
            scored.push((score, n));
        }
    }
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

    let mut picked: Vec<&Note> = notes.iter().filter(|n| n.always).collect();
    let mut used: usize = picked.iter().map(|n| n.text.len()).sum();
    for (_, n) in scored {
        if picked.len() >= MAX_PICKED || used + n.text.len() > PICK_BUDGET {
            break;
        }
        used += n.text.len();
        picked.push(n);
    }
    picked
}

/// The block added to the system prompt.
pub fn prompt_block(name: &str, picked: &[&Note]) -> Option<String> {
    if picked.is_empty() {
        return None;
    }
    let mut s = format!("Things you remember about {name} (use them only when they help; don't list them back):");
    for n in picked {
        s.push_str(&format!("\n- {}: {}", n.title, n.text.replace('\n', " ")));
    }
    Some(s)
}

// ---------- learning ----------

/// Whether Quill may add notes for this person. On unless they turned it off.
pub async fn auto_learn(s: &AppState, user_id: &str) -> bool {
    store::get_setting(&s.db, &format!("memory_auto:{user_id}")).await.ok().flatten().as_deref() != Some("off")
}

#[derive(Deserialize)]
struct Proposal {
    #[serde(default)]
    actions: Vec<Action>,
}

#[derive(Deserialize)]
struct Action {
    #[serde(default)]
    id: Option<String>,
    title: String,
    #[serde(default)]
    topic: String,
    #[serde(default)]
    keywords: Vec<String>,
    text: String,
}

fn learn_prompt(user: &User, notes: &[Note]) -> String {
    let kid = user.role == Role::Kid;
    let mut p = format!(
        "You maintain a small set of memory notes about {name}, a member of a family that uses a home AI assistant. \
         Read the latest exchange and decide whether it reveals something LASTING and USEFUL for future chats: \
         preferences, routines, ongoing projects, people in their life, how they like answers, what they're learning. \
         Ignore one-off questions, small talk, and anything already covered.\n\n\
         Reply with JSON only, no other text: {{\"actions\": [ ... ]}}. Each action is \
         {{\"id\": <existing note id to update, or null for a new note>, \"title\": <3-5 words>, \
         \"topic\": <one of {topics}>, \"keywords\": [<4-8 lowercase words someone might use when this matters>], \
         \"text\": <1-2 short sentences, the whole updated note>}}. \
         Pick the topic by what the note is about, not by words in its title: computers, servers, home labs, \
         networks, smart-home gear, apps and code are tech even when the word \"home\" appears; home is the house \
         itself, chores, the garden, repairs and pets. Use other only when nothing else fits.\n\n\
         Most exchanges teach nothing: then reply {{\"actions\": []}}. At most 2 actions.",
        name = user.display_name,
        topics = TOPICS.join(", "),
    );
    if kid {
        p.push_str(
            "\n\nThis person is a child. Never store a home address, school name, phone number, passwords, \
             full names of other people, or anything a parent would not want written down. \
             Interests, what they're learning and how they like help are fine.",
        );
    } else {
        p.push_str("\n\nNever store passwords, card or bank numbers, or ID numbers.");
    }
    if notes.is_empty() {
        p.push_str("\n\nThere are no notes yet.");
    } else {
        p.push_str("\n\nExisting notes:");
        for n in notes.iter().take(40) {
            p.push_str(&format!("\n- id={} [{}] {}: {}", n.id, n.topic, n.title, n.text.replace('\n', " ")));
        }
    }
    p
}

/// Pull the first JSON object out of a reply that may have extra words or a code fence.
fn extract_json(text: &str) -> Option<Value> {
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    serde_json::from_str(&text[start..=end]).ok()
}

/// Things that must never be saved, whatever the model proposes.
fn looks_sensitive(s: &str) -> bool {
    let lower = s.to_lowercase();
    let digits = s.chars().filter(|c| c.is_ascii_digit()).count();
    digits >= 9 || ["password", "passcode", "pin code", "card number", "sort code", "account number", "social security"].iter().any(|w| lower.contains(w))
}

/// Learn from one exchange. Runs in the background after a reply; gives up
/// quietly if the model stays busy, so it never slows anyone's chat down.
pub async fn learn(s: AppState, user: User, user_text: String, reply_text: String, message_id: String) {
    if user_text.trim().len() < 12 || !auto_learn(&s, &user.id).await {
        return;
    }
    // Only use a slot nobody is waiting for.
    let mut slot = None;
    for _ in 0..20 {
        if s.slots.waiting() == 0 {
            if let Some(g) = s.slots.try_acquire_as(crate::slots::Holder::quill("Learning a memory note")) {
                slot = Some(g);
                break;
            }
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
    let Some(_slot) = slot else { return };

    let dir = dir(&s.cfg.data_dir, &user.username);
    let notes = list(&dir).await;
    let Ok(model) = store::model_settings(&s.db, &s.cfg).await else { return };
    let clip = |t: &str, n: usize| t.chars().take(n).collect::<String>();
    let messages = vec![
        ChatMessage { images: vec![], role: "system".into(), content: learn_prompt(&user, &notes) },
        ChatMessage { images: vec![],
            role: "user".into(),
            content: format!("{} said:\n{}\n\nQuill replied:\n{}", user.display_name, clip(&user_text, 2000), clip(&reply_text, 1500)),
        },
    ];

    let (tx, mut rx) = mpsc::channel::<Delta>(256);
    let http = s.http.clone();
    let (base_url, api_key, model_id) = (model.base_url.clone(), model.api_key.clone(), model.helper().to_string());
    let task = tokio::spawn(async move {
        llm::stream_chat(&http, StreamRequest { base_url: &base_url, api_key: &api_key, model: &model_id, messages: &messages, temperature: Some(0.1), effort: llm::Effort::Off, plain: false, headers: &[], max_tokens: None }, &tx).await
    });
    let mut text = String::new();
    while let Some(d) = rx.recv().await {
        if let Delta::Text(t) = d {
            text.push_str(&t);
            if text.len() > 6000 {
                break;
            }
        }
    }
    drop(rx);
    let _ = task.await;

    let Some(proposal) = extract_json(&text).and_then(|v| serde_json::from_value::<Proposal>(v).ok()) else {
        tracing::debug!(user = %user.username, "memory: no usable proposal");
        return;
    };
    let mut saved_notes: Vec<serde_json::Value> = vec![];
    for a in proposal.actions.into_iter().take(2) {
        if a.title.trim().is_empty() || a.text.trim().is_empty() || looks_sensitive(&a.text) || looks_sensitive(&a.title) {
            continue;
        }
        // Small models often leave the id out, so fall back to a note with
        // the same title rather than starting a second one.
        let existing = a
            .id
            .as_deref()
            .and_then(|id| notes.iter().find(|n| n.id == id))
            .or_else(|| notes.iter().find(|n| same_title(&n.title, &a.title)));
        if let Some(n) = existing {
            if same_text(&n.text, &a.text) || (n.source != "learned" && norm(&n.text).contains(&norm(&a.text))) {
                continue; // nothing new
            }
        }
        // A note the person wrote themselves is theirs: Quill adds a new one instead.
        let (id, keywords) = match existing {
            Some(n) if n.source == "learned" => (n.id.clone(), merge_keywords(&n.keywords, &a.keywords)),
            _ => (String::new(), a.keywords),
        };
        let note = Note {
            id,
            title: a.title,
            topic: a.topic,
            keywords,
            always: existing.map(|n| n.always).unwrap_or(false),
            source: "learned".into(),
            updated: 0,
            text: a.text,
        };
        match save(&dir, note).await {
            Ok(n) => {
                saved_notes.push(serde_json::json!({ "id": n.id, "title": n.title, "topic": n.topic, "new": existing.is_none() }));
                tracing::info!(user = %user.username, note = %n.id, "memory: learned");
                store::audit(&s.db, Some(&user.id), "memory.learned", Some(&n.id), None).await;
            }
            Err(e) => tracing::warn!(error = %e, "memory: couldn't save"),
        }
    }
    prune(&dir).await;
    // Show it on the reply: "Saved to memory: …".
    if !saved_notes.is_empty() {
        let _ = sqlx::query("UPDATE messages SET learned = ? WHERE id = ?")
            .bind(serde_json::Value::Array(saved_notes).to_string())
            .bind(&message_id)
            .execute(&s.db)
            .await;
    }
}

/// Lowercase words only, so "Dinner preferences" and "dinner  preferences!" match.
fn norm(t: &str) -> String {
    t.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn same_title(a: &str, b: &str) -> bool {
    let (a, b) = (norm(a), norm(b));
    !a.is_empty() && a == b
}

fn same_text(a: &str, b: &str) -> bool {
    norm(a) == norm(b)
}

fn merge_keywords(a: &[String], b: &[String]) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for k in a.iter().chain(b) {
        let k = k.trim().to_lowercase();
        if !k.is_empty() && !out.contains(&k) {
            out.push(k);
        }
    }
    out.truncate(12);
    out
}

/// Learned notes that share a title: keep the newest (with everyone's
/// keywords), and list the rest to remove. Notes people wrote stay put.
fn plan_dedupe(notes: &[Note]) -> (Vec<Note>, Vec<String>) {
    let mut keep: Vec<Note> = vec![];
    let mut drop: Vec<String> = vec![];
    let mut learned: Vec<&Note> = notes.iter().filter(|n| n.source == "learned").collect();
    learned.sort_by_key(|n| std::cmp::Reverse(n.updated));
    let mut seen: Vec<(String, usize)> = vec![];
    for n in learned {
        let key = norm(&n.title);
        match seen.iter().find(|(k, _)| *k == key) {
            Some((_, i)) => {
                let kept = &mut keep[*i];
                kept.keywords = merge_keywords(&kept.keywords, &n.keywords);
                kept.always |= n.always;
                drop.push(n.id.clone());
            }
            None => {
                seen.push((key, keep.len()));
                keep.push(n.clone());
            }
        }
    }
    let changed: Vec<Note> = keep
        .into_iter()
        .filter(|k| notes.iter().any(|n| n.id == k.id && (n.keywords != k.keywords || n.always != k.always)))
        .collect();
    (changed, drop)
}

/// Merge learned notes that ended up with the same title.
pub async fn dedupe(dir: &Path) {
    let notes = list(dir).await;
    let (changed, drop) = plan_dedupe(&notes);
    for n in changed {
        let _ = save(dir, n).await;
    }
    for id in &drop {
        let _ = delete(dir, id).await;
    }
    if !drop.is_empty() {
        tracing::info!(dir = %dir.display(), merged = drop.len(), "memory: merged duplicate notes");
    }
}

/// Once at start-up: tidy every person's notes.
pub async fn dedupe_all(data_dir: PathBuf) {
    let Ok(mut users) = tokio::fs::read_dir(data_dir.join("users")).await else { return };
    while let Ok(Some(u)) = users.next_entry().await {
        dedupe(&u.path().join("memory")).await;
    }
}

/// Keep the folder small: drop the oldest learned notes past the limit.
async fn prune(dir: &Path) {
    dedupe(dir).await;
    let notes = list(dir).await;
    if notes.len() <= MAX_NOTES {
        return;
    }
    let mut learned: Vec<&Note> = notes.iter().filter(|n| n.source == "learned" && !n.always).collect();
    learned.sort_by_key(|n| n.updated);
    for n in learned.into_iter().take(notes.len() - MAX_NOTES) {
        let _ = delete(dir, &n.id).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(id: &str, title: &str, topic: &str, kw: &[&str], text: &str) -> Note {
        Note { id: id.into(), title: title.into(), topic: topic.into(), keywords: kw.iter().map(|s| s.to_string()).collect(), always: false, source: "learned".into(), updated: 1, text: text.into() }
    }

    #[test]
    fn merges_learned_notes_with_the_same_title() {
        let mut old = note("dinner-preferences", "Dinner preferences", "food", &["dinner", "mushrooms"], "Leo won't eat mushrooms.");
        old.updated = 1;
        let mut new = note("dinner-preferences-2", "Dinner  preferences!", "food", &["meals"], "Leo won't eat mushrooms.");
        new.updated = 2;
        let mut mine = note("dinner-mine", "Dinner preferences", "food", &[], "Mine.");
        mine.source = "manual".into();
        let other = note("home-lab", "Home lab", "tech", &["proxmox"], "Runs Proxmox.");
        let (changed, drop) = plan_dedupe(&[old, new, mine, other]);
        assert_eq!(drop, vec!["dinner-preferences".to_string()]);
        assert_eq!(changed.len(), 1);
        assert_eq!(changed[0].id, "dinner-preferences-2");
        assert_eq!(changed[0].keywords, vec!["meals", "dinner", "mushrooms"]);
    }

    #[test]
    fn titles_and_text_match_loosely() {
        assert!(same_title("Dinner preferences", " dinner PREFERENCES. "));
        assert!(!same_title("Dinner preferences", "Dinner plans"));
        assert!(same_text("Leo won't eat mushrooms.", "leo won t eat mushrooms"));
    }

    #[test]
    fn round_trips_a_file() {
        let n = note("dinner-preferences", "Dinner preferences", "food", &["dinner", "mushrooms"], "Leo won't eat mushrooms.");
        assert_eq!(parse("dinner-preferences", &render(&n)).unwrap(), n);
    }

    #[test]
    fn picks_notes_that_match_the_request() {
        let notes = vec![
            note("food", "Dinner preferences", "food", &["dinner", "meals", "mushrooms"], "Leo won't eat mushrooms. Weeknights under 40 minutes."),
            note("homelab", "Home lab", "tech", &["proxmox", "server", "vm"], "Runs Proxmox with a Windows VM for games."),
            note("emma-maths", "Emma's maths", "school", &["fractions", "maths", "homework"], "Emma is working on fractions this term."),
        ];
        let picked = select(&notes, "Can you plan meals for this week?", "");
        assert_eq!(picked.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(), vec!["food"]);
        let picked = select(&notes, "Why is my proxmox VM slow?", "");
        assert_eq!(picked[0].id, "homelab");
        assert!(select(&notes, "What's the capital of France?", "").is_empty());
    }

    #[test]
    fn one_shared_word_is_not_enough() {
        let notes = vec![
            note("fractions", "Teaching kids fractions", "school", &["fractions", "maths", "teaching", "learning", "kids", "school", "education"],
                "Matthew wants to teach his kids fractions and asked for an interactive tool. The 9-year-old is working on equivalence."),
            note("homelab", "Home lab", "tech", &["proxmox", "server"], "Runs Proxmox."),
            note("food", "Dinner preferences", "food", &["dinner", "meals"], "Leo won't eat mushrooms."),
        ];
        // "wanted" used to meet "wants" in the note's text.
        let retire = "If I wanted to try and retire early at age 50 with spending of 120K AUD what do I need to have in place by age 50?";
        assert!(select(&notes, retire, "").is_empty());
        // One keyword alone, with nothing else about the note, isn't enough.
        assert!(select(&notes, "Should the kids get a new bike?", "").is_empty());
        // Two keywords, or a keyword plus the topic, is.
        assert_eq!(select(&notes, "Can you help the kids practise fractions?", "")[0].id, "fractions");
    }

    #[test]
    fn changing_the_subject_drops_old_notes() {
        let notes = vec![note("food", "Dinner preferences", "food", &["dinner", "meals", "mushrooms"], "Leo won't eat mushrooms.")];
        let context = "Any ideas for a quick dinner recipe tonight? Here's a quick plan for the week: tacos, pasta.";
        assert!(select(&notes, "What is the capital of France?", context).is_empty());
        assert_eq!(select(&notes, "Can you make it vegetarian?", context).len(), 1);
    }

    #[test]
    fn always_notes_are_always_sent() {
        let mut style = note("style", "How I like answers", "style", &[], "Short answers, bullet points.");
        style.always = true;
        let notes = vec![style];
        assert_eq!(select(&notes, "What's the capital of France?", "").len(), 1);
    }

    #[test]
    fn rejects_unsafe_ids_and_text() {
        assert!(!valid_id("../secret"));
        assert!(!valid_id("Note"));
        assert!(valid_id("dinner-2"));
        assert!(looks_sensitive("my card number is 4111 1111 1111 1111"));
        assert!(!looks_sensitive("Leo is 7 and loves dinosaurs."));
    }

    #[test]
    fn reads_json_wrapped_in_words() {
        let v = extract_json("Sure!\n```json\n{\"actions\": []}\n```").unwrap();
        assert!(v["actions"].as_array().unwrap().is_empty());
    }
}

