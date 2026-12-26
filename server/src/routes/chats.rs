use std::convert::Infallible;

use axum::{
    extract::{Path, Query, State},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    Json,
};
use futures_util::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

use crate::{artifacts, compact, prompts::Mesh};
use crate::{
    auth::ReadyUser,
    error::{AppError, AppResult},
    llm::{self, ChatMessage, Delta, StreamRequest},
    files::{self, Attachment},
    limits, memory, prompts,
    state::AppState,
    store::{self, Chat, Message, NewMessage, User},
    util::{title_from, today_string},
};

#[derive(Deserialize)]
pub struct ListQuery {
    q: Option<String>,
}

pub async fn list(State(s): State<AppState>, ReadyUser(who): ReadyUser, Query(q): Query<ListQuery>) -> AppResult<Json<Vec<Chat>>> {
    Ok(Json(store::list_chats(&s.db, &who.user.id, q.q.as_deref()).await?))
}

pub async fn create(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Chat>> {
    Ok(Json(store::create_chat(&s.db, &who.user.id, "New chat").await?))
}

#[derive(Serialize)]
pub struct ChatWithMessages {
    chat: Chat,
    messages: Vec<Message>,
    /// Tokens one chat can hold (for the memory ring), when known.
    context_size: Option<i64>,
}

pub async fn get(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<ChatWithMessages>> {
    let chat = store::own_chat(&s.db, &who.user.id, &id).await?;
    let messages = store::messages(&s.db, &chat.id).await?;
    let (_, context_size) = chat_model(&s, &chat.id).await?;
    Ok(Json(ChatWithMessages { chat, messages, context_size: context_size.map(|v| v as i64) }))
}

/// The model a chat's replies come from: another API it picked (if still
/// offered), else the home server. Gives how it's served, for the model's
/// instructions, and how many tokens one chat can hold there.
async fn chat_model(s: &AppState, chat_id: &str) -> Result<(Option<crate::providers::Target>, Option<usize>), AppError> {
    let model_ref: Option<String> = sqlx::query_scalar("SELECT model_ref FROM chats WHERE id = ?").bind(chat_id).fetch_optional(&s.db).await?.flatten();
    let other = match model_ref {
        Some(r) => crate::providers::resolve(&s.db, &s.http, &r, chat_id).await,
        None => None,
    };
    let per_slot = match &other {
        Some(t) => Some(t.ctx as usize),
        None => {
            let model = store::model_settings(&s.db, &s.cfg).await?;
            s.per_slot(&model).await.map(|v| v as usize)
        }
    };
    Ok((other, per_slot))
}

/// How the chat's model is served, for its instructions.
async fn serving_of(s: &AppState, other: &Option<crate::providers::Target>, per_slot: Option<usize>) -> prompts::Serving {
    match other {
        Some(t) => t.serving(),
        None => {
            let model = store::model_settings(&s.db, &s.cfg).await.ok().map(|m| m.model);
            prompts::Serving::Home { model, ctx: per_slot.map(|v| v as i64) }
        }
    }
}

#[derive(Serialize)]
pub struct ContextView {
    /// Tokens one chat can hold, if known.
    size: Option<i64>,
    /// The model's own count for the last reply (prompt + answer), if any.
    measured: Option<i64>,
    /// Kept free for the next reply.
    reply_room: i64,
    parts: Vec<Part>,
    /// Average tokens per back-and-forth, for "about N more turns".
    per_turn: Option<i64>,
}

/// What the model is given for this chat's next reply, piece by piece.
pub async fn context(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<ContextView>> {
    let chat = store::own_chat(&s.db, &who.user.id, &id).await?;
    let history = store::messages(&s.db, &chat.id).await?;
    let (other, per_slot) = chat_model(&s, &chat.id).await?;
    let serving = serving_of(&s, &other, per_slot).await;
    let reply_room = other.as_ref().map_or(REPLY_ROOM, |t| t.reply_room());
    let Prompt { mut parts, .. } = build_prompt(&s, &who.user, &history, per_slot, reply_room, false, chat.build_id.is_some(), Mesh::Off, &serving).await?;

    // The estimate is rough (characters / 3). When the model has counted the
    // last reply itself, scale every part so the total matches its count.
    let measured = history.iter().rev().find(|m| m.role == "assistant" && m.tokens.is_some()).and_then(|m| m.tokens);
    if let Some(factor) = measured_factor(&history, &parts) {
        for p in &mut parts {
            p.tokens = ((p.tokens as f64) * factor).round().max(1.0) as i64;
        }
    }
    let turns: Vec<i64> = parts.iter().filter(|p| p.kind == "message" || p.kind == "file").map(|p| p.tokens).collect();
    let users = parts.iter().filter(|p| p.role.as_deref() == Some("user")).count() as i64;
    let per_turn = (users > 0).then(|| turns.iter().sum::<i64>() / users);
    Ok(Json(ContextView { size: per_slot.map(|v| v as i64), measured, reply_room: reply_room as i64, parts, per_turn }))
}

/// How far Quill's rough token estimate is from the model's own count, from
/// the last reply the model counted. Multiply estimates by this to match it.
fn measured_factor(history: &[Message], parts: &[Part]) -> Option<f64> {
    let last = history.iter().rev().find(|m| m.role == "assistant" && m.tokens.is_some())?;
    let real = last.tokens?;
    if parts.is_empty() {
        return None;
    }
    // Parts the model had when it counted: everything up to that reply.
    let upto = parts.iter().rposition(|p| p.id.as_deref() == Some(last.id.as_str())).unwrap_or(parts.len() - 1);
    // The count may predate a settings change, so compare it both with
    // what fits now and with everything, and trust the closer match.
    let kept_est: i64 = parts[..=upto].iter().filter(|p| p.kept).map(|p| p.tokens).sum();
    let all_est: i64 = parts[..=upto].iter().map(|p| p.tokens).sum();
    if kept_est <= 0 || all_est <= 0 {
        return None;
    }
    let (a, b) = (real as f64 / kept_est as f64, real as f64 / all_est as f64);
    let best = if a.ln().abs() <= b.ln().abs() { a } else { b };
    best.is_finite().then(|| best.clamp(0.5, 2.0))
}

#[derive(Deserialize)]
pub struct UpdateChat {
    title: Option<String>,
    pinned: Option<bool>,
    /// Connector ids to switch on in this chat.
    tools: Option<Vec<String>>,
    /// "<provider id>:<model id>" from Settings → Other models, or "" for the
    /// home server.
    model: Option<String>,
    /// Folders on this computer the chat may work in (desktop app only).
    folders: Option<Vec<String>>,
    /// What asks first in a folder chat: ask, edits or all.
    folder_mode: Option<String>,
}

pub async fn update(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<UpdateChat>) -> AppResult<Json<Chat>> {
    let chat = store::own_chat(&s.db, &who.user.id, &id).await?;
    let title = b.title.as_deref().map(str::trim).filter(|t| !t.is_empty()).map(|t| t.chars().take(120).collect::<String>());
    store::update_chat(&s.db, &chat.id, title.as_deref(), b.pinned).await?;
    if let Some(ids) = b.tools {
        let usable: Vec<String> = crate::connectors::usable(&s.db, &who.user).await?.into_iter().map(|c| c.id).collect();
        let keep: Vec<String> = ids.into_iter().filter(|i| usable.contains(i)).collect();
        sqlx::query("UPDATE chats SET tools = ? WHERE id = ?").bind(serde_json::to_string(&keep).unwrap()).bind(&chat.id).execute(&s.db).await?;
    }
    if let Some(asked) = b.folders {
        let keep: Vec<String> = if asked.is_empty() {
            vec![]
        } else {
            if who.user.role == crate::store::Role::Kid {
                return Err(AppError::forbidden("Ask a parent to add folders."));
            }
            if !crate::folders::ready(s.cfg.desktop, &who.user.id) {
                return Err(AppError::bad("not_desktop", "Folders work in the Quill desktop app. Open it on your computer, connected to this Quill."));
            }
            let v = crate::folders::exec(s.cfg.desktop, &who.user.id, crate::helper::Op::Clean { folders: asked }).await.map_err(|e| AppError::bad("folder", e))?;
            serde_json::from_value(v).unwrap_or_default()
        };
        sqlx::query("UPDATE chats SET folders = ? WHERE id = ?").bind(serde_json::to_string(&keep).unwrap()).bind(&chat.id).execute(&s.db).await?;
    }
    if let Some(mode) = b.folder_mode.as_deref() {
        if !crate::folders::MODES.contains(&mode) {
            return Err(AppError::bad("folder_mode", "Pick ask, edits or all."));
        }
        if mode != "ask" && who.user.role == crate::store::Role::Kid {
            return Err(AppError::forbidden("Ask a parent."));
        }
        sqlx::query("UPDATE chats SET folder_mode = ? WHERE id = ?").bind(mode).bind(&chat.id).execute(&s.db).await?;
    }
    if let Some(r) = b.model.as_deref().map(str::trim) {
        if !r.is_empty() {
            match crate::providers::resolve(&s.db, &s.http, r, &chat.id).await {
                None => return Err(AppError::bad("no_model", "That model isn't offered any more. Pick another.")),
                Some(t) if !t.kid_ok && who.user.role == store::Role::Kid => {
                    return Err(AppError::bad("kid_model", "That model isn't one you can use. Ask a parent, or pick another."));
                }
                Some(_) => {}
            }
        }
        sqlx::query("UPDATE chats SET model_ref = ? WHERE id = ?").bind((!r.is_empty()).then_some(r)).bind(&chat.id).execute(&s.db).await?;
    }
    Ok(Json(store::own_chat(&s.db, &who.user.id, &id).await?))
}

pub async fn delete(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let chat = store::own_chat(&s.db, &who.user.id, &id).await?;
    let file_ids = files::ids_for_chat(&s.db, &chat.id).await?;
    store::delete_chat(&s.db, &chat.id).await?;
    for f in file_ids {
        let _ = tokio::fs::remove_file(files::path(&s.cfg.data_dir, &who.user.username, &f)).await;
    }
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct SendBody {
    content: String,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    effort: llm::Effort,
    /// "Make an artifact" was on.
    #[serde(default)]
    artifact: bool,
}

#[derive(Deserialize, Default)]
pub struct RetryQuery {
    #[serde(default)]
    effort: llm::Effort,
}

/// Kids outside their allowed hours (or out of time) get "Quill is resting".
async fn check_kid_time(s: &AppState, user: &User) -> AppResult<()> {
    if user.role != store::Role::Kid {
        return Ok(());
    }
    let st = limits::status(&s.db, &user.id).await;
    if !st.open {
        let back = st.back.unwrap_or_else(|| "later".into());
        return Err(AppError::Conflict("resting", format!("Quill is resting. You can use Quill again {back}.")));
    }
    limits::record(&s.db, &user.id).await?;
    Ok(())
}

type EventStream = Response;

/// Send a message and stream the reply as server-sent events:
/// `queued` (place in line), `start`, `reasoning`/`delta` (text pieces),
/// then `done` or `error`. Closing the connection stops the reply.
pub async fn send(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<SendBody>) -> AppResult<EventStream> {
    let chat = store::own_chat(&s.db, &who.user.id, &id).await?;
    let content = b.content.trim();
    if content.is_empty() && b.files.is_empty() {
        return Err(AppError::bad("empty", "Type a message first."));
    }
    if b.files.len() > 10 {
        return Err(AppError::bad("too_many_files", "Send up to 10 files at a time."));
    }
    // Only your own files, not yet sent in another chat.
    let mut attached: Vec<Attachment> = vec![];
    for fid in &b.files {
        let f = files::own_file(&s.db, &who.user.id, fid).await.map_err(|_| AppError::bad("file_missing", "One of the files couldn't be found. Attach it again."))?;
        if f.chat_id.as_deref().is_some_and(|c| c != chat.id) {
            return Err(AppError::bad("file_missing", "One of the files belongs to another chat. Attach it again."));
        }
        attached.push((&f).into());
    }
    check_kid_time(&s, &who.user).await?;
    if content.len() > 200_000 {
        return Err(AppError::bad("too_long", "That message is too long."));
    }
    let first = store::messages(&s.db, &chat.id).await?.iter().all(|m| m.role == "system");
    let attachments_json = (!attached.is_empty()).then(|| serde_json::to_string(&attached).unwrap_or_default());
    files::attach_to_chat(&s.db, &b.files, &chat.id).await?;
    let user_msg = store::add_message(&s.db, NewMessage {
        chat_id: &chat.id, role: "user", content, reasoning: None, status: "done", tokens: None, memories: None,
        attachments: attachments_json.as_deref(),
    })
    .await?;
    tokio::spawn(crate::care::check_message(s.clone(), who.user.clone(), chat.id.clone(), user_msg.id.clone(), content.to_string()));
    let title = if first && chat.title == "New chat" {
        let t = if content.is_empty() { title_from(&attached[0].name) } else { title_from(content) };
        store::update_chat(&s.db, &chat.id, Some(&t), None).await?;
        Some(t)
    } else {
        None
    };
    Ok(reply_stream(s, who.user, chat.id, Some(user_msg), title, Opts { effort: b.effort, artifact: b.artifact, retry: false, mesh: Mesh::Off }))
}

/// "Try again": drop the last reply and generate a new one.
pub async fn retry(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Query(q): Query<RetryQuery>) -> AppResult<EventStream> {
    let effort = q.effort;
    let chat = store::own_chat(&s.db, &who.user.id, &id).await?;
    check_kid_time(&s, &who.user).await?;
    store::delete_last_assistant(&s.db, &chat.id).await?;
    let msgs = store::messages(&s.db, &chat.id).await?;
    if msgs.last().map(|m| m.role.as_str()) != Some("user") {
        return Err(AppError::bad("nothing_to_retry", "There's no message to answer."));
    }
    Ok(reply_stream(s, who.user, chat.id, None, None, Opts { effort, artifact: false, retry: true, mesh: Mesh::Off }))
}

/// Per-reply choices from the message box.
#[derive(Clone, Copy)]
struct Opts {
    effort: llm::Effort,
    artifact: bool,
    /// Try again: Auto may step up to thinking it through.
    retry: bool,
    /// The reply goes over a MeshCore radio: tiny plain text, no tools or artifacts.
    mesh: Mesh,
}

/// Stop writing a mesh reply past this many bytes: about three radio
/// messages (six after LONG), so a rambling answer doesn't hold a slot for nothing.
pub(crate) fn mesh_stop_bytes(mesh: Mesh) -> usize {
    if mesh == Mesh::Long { 960 } else { 480 }
}

/// A reply for a MeshCore message: saved to the chat like any other, returned
/// as the model wrote it (shaping it for the radio is the caller's job).
/// `None` if nothing was saved.
pub(crate) async fn generate_for_mesh(s: &AppState, user: &User, chat_id: &str, mesh: Mesh) -> Result<Option<Message>, AppError> {
    // Nobody watches these events; keep the channel drained so the reply isn't
    // taken for a closed page and stopped.
    let (tx, mut rx) = mpsc::channel::<Event>(256);
    let drain = tokio::spawn(async move { while rx.recv().await.is_some() {} });
    let opts = Opts { effort: llm::Effort::Off, artifact: false, retry: false, mesh };
    let saved = generate(s, user, chat_id, &tx, opts).await;
    drop(tx);
    let _ = drain.await;
    saved
}

fn reply_stream(s: AppState, user: User, chat_id: String, user_msg: Option<Message>, title: Option<String>, opts: Opts) -> EventStream {
    let (tx, rx) = mpsc::channel::<Event>(256);
    tokio::spawn(async move {
        if let Some(m) = user_msg {
            let _ = tx.send(ev("user_message", &json!({ "message": m }))).await;
        }
        if let Some(t) = title {
            let _ = tx.send(ev("title", &json!({ "title": t }))).await;
        }
        if let Err(e) = generate(&s, &user, &chat_id, &tx, opts).await.map(drop) {
            let _ = tx.send(ev("error", &json!({ "message": e.to_string() }))).await;
        }
    });
    let stream: std::pin::Pin<Box<dyn Stream<Item = Result<Event, Infallible>> + Send>> =
        Box::pin(ReceiverStream::new(rx).map(Ok));
    let mut resp = Sse::new(stream).keep_alive(KeepAlive::default()).into_response();
    // Tell nginx not to buffer the stream, so words appear as they're written.
    resp.headers_mut().insert("x-accel-buffering", axum::http::HeaderValue::from_static("no"));
    resp
}

pub(super) fn ev<T: Serialize>(name: &str, data: &T) -> Event {
    Event::default().event(name).data(serde_json::to_string(data).unwrap_or_else(|_| "{}".into()))
}

/// Rough characters-per-token for budgeting history before we have exact counts.
const CHARS_PER_TOKEN: usize = 3;

/// One piece of what the model is sent, for the chat's memory view.
#[derive(Serialize, Clone)]
pub struct Part {
    /// instructions, about, summary, note, file, message
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    role: Option<String>,
    /// Estimated tokens (scaled to the model's own count when known).
    tokens: i64,
    /// false: too old to fit, so the model no longer sees it.
    kept: bool,
    /// Not sent word for word because a running summary covers it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    folded: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview: Option<String>,
    #[serde(skip)]
    chars: usize,
}

/// Everything sent to the model for the next reply, and how it breaks down.
struct Prompt {
    /// Tokens the whole chat would take before older messages are trimmed.
    full_tokens: i64,
    msgs: Vec<ChatMessage>,
    parts: Vec<Part>,
    used: Vec<Value>,
    /// Titles of the artifact skills added for this request.
    skills: Vec<String>,
}

fn preview_of(text: &str) -> String {
    // Plain words only: drop Markdown table bars, rules, headings and emphasis.
    let cleaned: String = text
        .lines()
        .filter(|l| !l.trim().trim_matches(|c| c == '|' || c == '-' || c == ':' || c == ' ').is_empty() || l.trim().is_empty())
        .map(|l| l.replace('|', " ").replace("**", "").replace('`', "").trim_start_matches(['#', '>', ' ']).to_string())
        .collect::<Vec<_>>()
        .join(" ");
    let flat: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > 140 { format!("{}…", flat.chars().take(140).collect::<String>()) } else { flat }
}

/// Room kept free for the reply itself.
const REPLY_ROOM: usize = 1024;
/// Pictures sent to the model in full, newest first. Older ones are named
/// in words only, so a long homework chat doesn't fill up with photos.
const MAX_PICTURES: usize = 6;

fn attachments_of(m: &Message) -> Vec<Attachment> {
    m.attachments.as_deref().and_then(|a| serde_json::from_str::<Vec<Attachment>>(a).ok()).unwrap_or_default()
}

/// Said in place of a reply that failed or was stopped before any words.
const NO_REPLY: &str = "[No reply was given to this message.]";

/// Many models' chat formats need the person and the model to take turns,
/// starting with the person, and refuse the whole request otherwise. A reply
/// that failed with no words isn't saved, which would leave two of the
/// person's messages in a row, and every later message in that chat would
/// fail the same way. Put a stand-in reply between them, merge any two
/// replies in a row, and drop replies before the first message.
fn take_turns(msgs: &mut Vec<ChatMessage>) {
    let first_user = msgs.iter().position(|m| m.role == "user").unwrap_or(msgs.len());
    msgs.drain(..first_user);
    let mut out: Vec<ChatMessage> = Vec::with_capacity(msgs.len());
    for m in msgs.drain(..) {
        match out.last_mut() {
            Some(prev) if prev.role == "user" && m.role == "user" => {
                out.push(ChatMessage::new("assistant", NO_REPLY));
                out.push(m);
            }
            Some(prev) if prev.role == "assistant" && m.role == "assistant" => {
                prev.content.push_str("\n\n");
                prev.content.push_str(&m.content);
            }
            _ => out.push(m),
        }
    }
    *msgs = out;
}

/// Adds a note for the model to the newest message from the person, after
/// what they wrote, in <quill-notes> (the instructions say these are Quill's,
/// not theirs). Keeps per-message extras out of the cached start of the prompt.
fn add_turn_note(msgs: &mut [ChatMessage], note: &str) {
    let note = note.trim();
    if note.is_empty() {
        return;
    }
    let Some(m) = msgs.iter_mut().rev().find(|m| m.role == "user") else { return };
    match m.content.rfind("\n</quill-notes>") {
        Some(end) if m.content.ends_with("</quill-notes>") => m.content.insert_str(end, &format!("\n\n{note}")),
        _ => m.content.push_str(&format!("\n\n<quill-notes>\n{note}\n</quill-notes>")),
    }
}

#[allow(clippy::too_many_arguments)]
async fn build_prompt(s: &AppState, user: &User, history: &[Message], per_slot: Option<usize>, reply_room: usize, force_artifact: bool, building: bool, mesh: Mesh, serving: &prompts::Serving) -> Result<Prompt, AppError> {
    // A file can use up to half of what fits in one chat.
    let file_chars = per_slot.map(|t| t * CHARS_PER_TOKEN / 2).unwrap_or(60_000).max(4_000);
    let mut msgs: Vec<ChatMessage> = vec![];
    // Per message: its own part plus the parts of its files, in order.
    let mut msg_parts: Vec<Vec<Part>> = vec![];
    // Messages a running summary already covers are sent as that summary.
    let compacted = compact::latest(history);
    let skip_through = compacted.as_ref().map(|c| c.through as isize).unwrap_or(-1);
    let mut folded_parts: Vec<Part> = vec![];
    // The newest pictures (not under a summary) go to the model as pictures.
    let shown_pictures: Vec<String> = history
        .iter()
        .enumerate()
        .rev()
        .filter(|(idx, m)| (*idx as isize) > skip_through && m.role == "user")
        .flat_map(|(_, m)| attachments_of(m).into_iter().rev())
        .filter(|a| a.mime.starts_with("image/"))
        .take(MAX_PICTURES)
        .map(|a| a.id)
        .collect();
    for (idx, m) in history.iter().enumerate() {
        if m.role == "system" || (m.role == "assistant" && m.content.is_empty()) {
            continue;
        }
        if (idx as isize) <= skip_through {
            folded_parts.push(Part {
                kind: "message",
                id: Some(m.id.clone()),
                label: if m.role == "user" { user.display_name.clone() } else { "Quill".into() },
                role: Some(m.role.clone()),
                tokens: 0,
                kept: false,
                folded: true,
                preview: Some(preview_of(&m.content)),
                chars: m.content.len().max(1),
            });
            continue;
        }
        let mut content = m.content.clone();
        let mut parts = vec![];
        let mut images = vec![];
        let ids: Vec<String> = attachments_of(m).into_iter().map(|a| a.id).collect();
        if !ids.is_empty() {
            let found = files::by_ids(&s.db, &ids).await?;
            let (pictures, docs): (Vec<&files::StoredFile>, Vec<&files::StoredFile>) = found.iter().partition(|f| f.is_picture());
            let mut blocks: Vec<String> = docs.iter().map(|f| files::for_prompt(f, file_chars)).collect();
            for (f, b) in docs.iter().zip(&blocks) {
                parts.push(Part { kind: "file", id: Some(m.id.clone()), label: f.name.clone(), role: None, tokens: 0, kept: true, folded: false, preview: None, chars: b.len() });
            }
            for f in &pictures {
                // A chat can switch to a model that can't see (or a picture
                // can come from before): say so instead of failing the reply.
                if !serving.sees_pictures() {
                    blocks.push(format!(
                        "[A picture, \"{}\", was sent here, but the model in this chat can't look at pictures. Say so, and suggest picking one that can in the message box.]",
                        f.name.replace('"', "'")
                    ));
                    continue;
                }
                let bytes = if shown_pictures.contains(&f.id) { tokio::fs::read(files::path(&s.cfg.data_dir, &user.username, &f.id)).await.ok() } else { None };
                let Some(bytes) = bytes else {
                    blocks.push(format!("[A picture, \"{}\", was sent here. It's no longer shown.]", f.name.replace('"', "'")));
                    continue;
                };
                let tokens = files::picture_tokens(f.width, f.height);
                images.push(llm::Image { url: files::data_url(&f.mime, &bytes), tokens });
                // A picture's part says "Picture"; a file's has no preview.
                parts.push(Part { kind: "file", id: Some(m.id.clone()), label: f.name.clone(), role: None, tokens: 0, kept: true, folded: false, preview: Some("Picture".into()), chars: tokens * CHARS_PER_TOKEN });
            }
            let ask = if !content.is_empty() {
                content.clone()
            } else if docs.is_empty() {
                if pictures.len() == 1 { "Here is a picture. What's in it?".to_string() } else { "Here are some pictures. What's in them?".to_string() }
            } else {
                "Here is a file. Tell me what it is and what's important in it.".to_string()
            };
            content = if blocks.is_empty() { ask } else { format!("{}\n\n{ask}", blocks.join("\n\n")) };
        }
        parts.push(Part {
            kind: "message",
            id: Some(m.id.clone()),
            label: if m.role == "user" { user.display_name.clone() } else { "Quill".into() },
            role: Some(m.role.clone()),
            tokens: 0,
            kept: true,
            folded: false,
            preview: Some(preview_of(&m.content)),
            chars: m.content.len().max(1),
        });
        msgs.push(ChatMessage { role: m.role.clone(), content, images });
        msg_parts.push(parts);
    }
    // A summary carried over from an earlier chat; a running summary folds it in.
    let carried = if compacted.is_some() {
        None
    } else {
        history.iter().find(|m| m.role == "system" && !compact::is_summary(m)).map(|m| m.content.clone())
    };
    let about = store::get_setting(&s.db, &format!("about:{}", user.id)).await.ok().flatten();
    let today = today_string();
    let base_len = prompts::system_prompt_for(user, &today, None, mesh, serving).len();
    let mut system = prompts::system_prompt_for(user, &today, about.as_deref(), mesh, serving);
    // A parent's learning goals, topics to avoid and notes for Quill.
    let care_extra = crate::care::prompt_extra(&s.db, user).await;
    let base_len = base_len + care_extra.len();
    system.insert_str(prompts::system_prompt_for(user, &today, None, mesh, serving).len(), &care_extra);
    let mut parts = vec![Part { kind: "instructions", id: None, label: "Quill's instructions".into(), role: None, tokens: 0, kept: true, folded: false, preview: None, chars: base_len }];
    if system.len() > base_len {
        parts.push(Part {
            kind: "about",
            id: None,
            label: "About you".into(),
            role: None,
            tokens: 0,
            kept: true, folded: false,
            preview: about.as_deref().map(preview_of),
            chars: system.len() - base_len,
        });
    }
    if let Some(summary) = carried {
        let before = system.len();
        system.push_str("\n\nThis chat carries on from an earlier one. What was said there, in short:\n");
        system.push_str(&summary);
        parts.push(Part { kind: "summary", id: None, label: "Summary of the earlier chat".into(), role: None, tokens: 0, kept: true, folded: false, preview: Some(preview_of(&summary)), chars: system.len() - before });
    }
    if let Some(c) = &compacted {
        let before = system.len();
        system.push_str("\n\nThis is a long chat. What was said earlier in it, in short (the newest messages follow in full):\n");
        system.push_str(c.summary);
        parts.push(Part {
            kind: "summary",
            id: None,
            label: format!("Summary of {} earlier messages", c.count),
            role: None,
            tokens: 0,
            kept: true,
            folded: false,
            preview: Some(preview_of(c.summary)),
            chars: system.len() - before,
        });
    }

    // Pick the memory notes that fit this request.
    // What the person typed (not the files with it): used to pick notes and to learn.
    let latest = history.iter().rev().find(|m| m.role == "user").map(|m| m.content.clone()).unwrap_or_default();
    let context: String = msgs.iter().rev().skip(1).take(4).map(|m| m.content.chars().take(600).collect::<String>()).collect::<Vec<_>>().join(" ");
    let notes = memory::list(&memory::dir(&s.cfg.data_dir, &user.username)).await;
    let picked = memory::select(&notes, &latest, &context);
    let used: Vec<Value> = picked.iter().map(|n| json!({ "id": n.id, "title": n.title, "topic": n.topic })).collect();
    // Notes picked for this message ride on the message itself, not on the
    // instructions: the start of the prompt then stays the same from turn to
    // turn, so the API (or llama-server) can reuse its cached copy.
    let mut turn = String::new();
    if let Some(block) = memory::prompt_block(&user.display_name, &picked) {
        turn.push_str("\n\n");
        turn.push_str(&block);
        // Share the block between the notes by size.
        let total: usize = picked.iter().map(|n| n.text.len() + n.title.len()).sum::<usize>().max(1);
        for n in &picked {
            let share = (block.len() * (n.text.len() + n.title.len())) / total;
            parts.push(Part { kind: "note", id: Some(n.id.clone()), label: n.title.clone(), role: None, tokens: 0, kept: true, folded: false, preview: Some(preview_of(&n.text)), chars: share.max(1) });
        }
    }
    // Artifacts go back to the model in full (newest version only).
    let mut pairs: Vec<(String, String)> = msgs.iter().map(|m| (m.role.clone(), m.content.clone())).collect();
    artifacts::expand_for_model(&s.db, &user.id, &mut pairs).await?;
    for ((_, c), (m, parts)) in pairs.into_iter().zip(msgs.iter_mut().zip(msg_parts.iter_mut())) {
        if c.len() > m.content.len() {
            if let Some(p) = parts.last_mut() {
                p.chars += c.len() - m.content.len();
            }
        }
        m.content = c;
    }
    // Design and writing skills, only when an artifact is on its way.
    let chat_has_artifact = history.iter().any(|m| m.role == "assistant" && m.content.contains("[[artifact:"));
    let mut skill_titles = vec![];
    if mesh == Mesh::Off && !building && (force_artifact || crate::skills::wants_artifact(&latest, chat_has_artifact)) {
        // The artifact being changed (its title and start) helps pick the topic.
        let context: String = msgs.iter().rev().skip(1).find(|m| m.role == "assistant").map(|m| m.content.chars().take(3000).collect()).unwrap_or_default();
        let all = crate::skills::active(&s.db).await;
        let chosen = crate::skills::choose(&all, &latest, &context, user.role == store::Role::Kid);
        if !chosen.is_empty() {
            let block = crate::skills::prompt_block(&chosen);
            turn.push_str("\n\n");
            turn.push_str(&block);
            let total: usize = chosen.iter().map(|k| k.body.len()).sum::<usize>().max(1);
            for k in &chosen {
                parts.push(Part { kind: "skill", id: Some(k.id.clone()), label: k.title.clone(), role: None, tokens: 0, kept: true, folded: false, preview: Some(k.summary.clone()), chars: (block.len() * k.body.len() / total).max(1) });
            }
            skill_titles = chosen.into_iter().map(|k| k.title).collect();
        }
    }
    let full_tokens = ((system.len() + turn.len() + msgs.iter().map(|m| m.content.len()).sum::<usize>()).div_ceil(CHARS_PER_TOKEN) + msgs.iter().map(ChatMessage::image_tokens).sum::<usize>()) as i64;
    if let Some(slot) = per_slot {
        // Keep the newest messages that fit alongside the instructions and
        // notes, leaving room for the reply.
        let budget = slot.saturating_sub(reply_room).saturating_mul(CHARS_PER_TOKEN).saturating_sub(system.len() + turn.len());
        let mut used = 0;
        let keep_from = msgs
            .iter()
            .rposition(|m| {
                used += m.content.len() + m.image_tokens() * CHARS_PER_TOKEN;
                used > budget
            })
            .map(|i| i + 1)
            .unwrap_or(0)
            .min(msgs.len().saturating_sub(1));
        msgs.drain(..keep_from);
        for p in msg_parts.iter_mut().take(keep_from).flatten() {
            p.kept = false;
        }
    }
    take_turns(&mut msgs);
    add_turn_note(&mut msgs, turn.trim());
    msgs.insert(0, ChatMessage::new("system", system));
    parts.extend(folded_parts);
    parts.extend(msg_parts.into_iter().flatten());
    for p in &mut parts {
        p.tokens = p.chars.div_ceil(CHARS_PER_TOKEN) as i64;
    }
    Ok(Prompt { full_tokens, msgs, parts, used, skills: skill_titles })
}

/// Writes the next reply in a chat, streaming it as events. Returns the saved
/// reply, or None if the page gave up while waiting for a slot.
async fn generate(s: &AppState, user: &User, chat_id: &str, tx: &mpsc::Sender<Event>, opts: Opts) -> Result<Option<Message>, AppError> {
    let effort = opts.effort;
    // Building a website or app: nothing else may change its files meanwhile.
    let build = crate::builds::of_chat(&s.db, chat_id).await?;
    let _busy = match &build {
        Some(b) => {
            crate::builds::check_allowed(s, user, &b.kind).await?;
            Some(crate::builds::begin(&b.id)?)
        }
        None => None,
    };
    let model = store::model_settings(&s.db, &s.cfg).await?;
    // A chat can use another API (Settings → Other models) in place of the home server.
    let (other, per_slot) = chat_model(s, chat_id).await?;
    // A parent can limit which models kids use (a chat may predate that).
    if let (Some(t), store::Role::Kid) = (&other, &user.role) {
        if !t.kid_ok {
            return Err(AppError::bad("kid_model", "This model isn't one you can use. Pick Home server or another model in the message box."));
        }
    }
    // Kids can have a daily cap on another API (Quill's own count).
    if let (Some(t), store::Role::Kid) = (&other, &user.role) {
        if let Some(cap) = t.kid_daily_tokens {
            if crate::providers::used_today(&s.db, &t.provider_id, &user.id).await >= cap {
                return Err(AppError::bad(
                    "api_cap",
                    format!("You've used today's {} allowance. Pick Home server in the message box to keep chatting.", t.name),
                ));
            }
        }
    }
    let serving = serving_of(s, &other, per_slot).await;

    let history = store::messages(&s.db, chat_id).await?;
    let reply_room = other.as_ref().map_or(REPLY_ROOM, |t| t.reply_room());
    let Prompt { mut msgs, used, full_tokens, parts, skills } = build_prompt(s, user, &history, per_slot, reply_room, opts.artifact, build.is_some(), opts.mesh, &serving).await?;
    if let Some(n) = effort.nudge() {
        add_turn_note(&mut msgs, n);
    }
    if opts.artifact {
        add_turn_note(&mut msgs, prompts::MAKE_ARTIFACT);
    }
    // What the person typed (not the files with it): memory learns from this.
    let latest = history.iter().rev().find(|m| m.role == "user").map(|m| m.content.clone()).unwrap_or_default();
    if !used.is_empty() {
        let _ = tx.send(ev("memories", &json!({ "memories": used }))).await;
    }
    if !skills.is_empty() {
        let _ = tx.send(ev("skills", &json!({ "skills": skills }))).await;
    }
    let used_json = (!used.is_empty()).then(|| Value::Array(used).to_string());

    let chat_title: String = sqlx::query_scalar("SELECT title FROM chats WHERE id = ?")
        .bind(chat_id)
        .fetch_optional(&s.db)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| "A chat".into());
    // Another API doesn't use the home server, so it doesn't wait for a turn there.
    let _slot = match other {
        Some(_) => None,
        None => Some(
            s.slots
                .acquire_as(crate::slots::Holder::person(&user.display_name, &user.color, chat_title), |place| {
                    let _ = tx.try_send(ev("queued", &json!({ "place": place })));
                })
                .await,
        ),
    };
    if tx.is_closed() {
        return Ok(None); // gave up while waiting
    }
    // How much this reply starts with, so the ring can fill as it writes.
    let prompt_tokens = msgs.iter().map(|m| m.content.len()).sum::<usize>().div_ceil(CHARS_PER_TOKEN) + msgs.iter().map(ChatMessage::image_tokens).sum::<usize>();
    // "scale" turns Quill's rough counts into the model's (see measured_factor),
    // so the live count lands where the model's own count will.
    let scale = measured_factor(&history, &parts);
    let _ = tx.send(ev("start", &json!({ "prompt": prompt_tokens, "size": per_slot, "scale": scale }))).await;

    // Auto: quick or careful for this message (Settings → Model and server → Routing).
    let routing = crate::routing::get(&s.db).await;
    let newest = history.iter().rev().find(|m| m.role == "user").map(|m| m.id.as_str());
    let (file_chars, files) = parts
        .iter()
        .filter(|p| p.kind == "file" && p.preview.is_none() && p.id.as_deref() == newest)
        .fold((0, 0), |(c, n), p| (c + p.chars, n + 1));
    let pictures = history.iter().rev().find(|m| m.role == "user").map(|m| attachments_of(m).iter().filter(|a| a.mime.starts_with("image/")).count()).unwrap_or(0);
    let ask = crate::routing::Ask { text: &latest, file_chars, files, pictures, retry: opts.retry, kid: user.role == store::Role::Kid, artifact: opts.artifact };
    let (routed_model, routed_effort, route) = match &other {
        // The person picked this model; routing only chooses between home models.
        Some(t) => (t.endpoint.model.clone(), effort, None),
        None => crate::routing::pick(&routing, &model.model, &model.thinking, effort, &ask),
    };
    let endpoint = match &other {
        // Ask for the model's longest reply that still fits after the prompt.
        Some(t) => llm::Endpoint { max_tokens: t.max_tokens((prompt_tokens as f64 * scale.unwrap_or(1.0)).ceil() as i64), ..t.endpoint.clone() },
        None => llm::Endpoint { base_url: model.base_url.clone(), api_key: model.api_key.clone(), model: routed_model.clone(), plain: false, headers: vec![], max_tokens: None },
    };
    if let Some(r) = route {
        crate::routing::log(&s.db, r).await;
        let _ = tx.send(ev("route", &json!({ "mode": r.mode, "reason": r.reason }))).await;
    }

    // Connectors take steps and approvals, which a radio can't show.
    let live = if opts.mesh != Mesh::Off { vec![] } else { super::chat_tools::live(s, user, chat_id).await? };
    let (mut text, mut reasoning) = (String::new(), String::new());
    let mut usage: Option<(i64, i64)> = None;
    let mut spend: Option<llm::Spend> = None;
    let mut stopped = false;
    let mut steps_json: Option<String> = None;
    let result: Result<(), AppError> = if !live.is_empty() {
        match super::chat_tools::run(s, user, chat_id, &endpoint, &msgs, &live, per_slot, tx).await {
            Ok(o) => {
                if !o.steps.is_empty() {
                    steps_json = Some(Value::Array(o.steps).to_string());
                }
                stopped = o.stopped;
                if !stopped && !o.reasoning.is_empty() {
                    let _ = tx.send(ev("reasoning", &json!({ "text": o.reasoning }))).await;
                }
                reasoning = o.reasoning;
                if !stopped && !super::chat_tools::type_out(&o.text, tx).await {
                    stopped = true;
                }
                usage = o.prompt_tokens.map(|p| (p, o.text.len().div_ceil(CHARS_PER_TOKEN) as i64));
                spend = o.spend;
                text = o.text;
                Ok(())
            }
            Err(e) => Err(e),
        }
    } else {
    let (dtx, mut drx) = mpsc::channel::<Delta>(256);
    let http = s.http.clone();
    let ep = endpoint.clone();
    let temperature = model.temperature();
    let effort = routed_effort;
    let upstream = tokio::spawn(async move {
        llm::stream_chat(&http, StreamRequest { base_url: &ep.base_url, api_key: &ep.api_key, model: &ep.model, messages: &msgs, temperature, effort, plain: ep.plain, headers: &ep.headers, max_tokens: ep.max_tokens }, &dtx).await
    });

    while let Some(d) = drx.recv().await {
        let sent = match d {
            Delta::Text(t) => {
                text.push_str(&t);
                if opts.mesh != Mesh::Off && text.len() >= mesh_stop_bytes(opts.mesh) {
                    break; // enough for the radio; the rest would only be cut
                }
                tx.send(ev("delta", &json!({ "text": t }))).await
            }
            Delta::Reasoning(r) => {
                reasoning.push_str(&r);
                tx.send(ev("reasoning", &json!({ "text": r }))).await
            }
            Delta::Waking => tx.send(ev("waking", &json!({}))).await,
            Delta::Usage(sp) => {
                usage = Some((sp.prompt, sp.completion));
                spend = Some(sp);
                Ok(())
            }
        };
        if sent.is_err() {
            stopped = true;
            break;
        }
    }
    drop(drx); // ends the upstream request if we stopped early
    upstream.await.map_err(anyhow::Error::from)?
    };

    // Keep what the reply changed, even if it was stopped or failed part way.
    if let Some(b) = &build {
        crate::builds::after_reply(s, user, b, &latest).await;
    }

    // Count what another API used (an estimate when it didn't say).
    if let Some(t) = &other {
        if !text.is_empty() || spend.is_some() {
            let sp = spend.clone().unwrap_or_else(|| llm::Spend {
                prompt: prompt_tokens as i64,
                completion: text.len().div_ceil(CHARS_PER_TOKEN) as i64,
                ..Default::default()
            });
            crate::providers::record(&s.db, t, &user.id, chat_id, &sp).await;
        }
    }

    if let Err(e) = result {
        if text.is_empty() {
            return Err(e);
        }
        // Keep what arrived before the failure.
        save_reply(s, &user.id, chat_id, &text, &reasoning, "error", usage, used_json.as_deref(), steps_json.as_deref()).await?;
        return Err(e);
    }
    let status = if stopped { "stopped" } else { "done" };
    let saved = save_reply(s, &user.id, chat_id, &text, &reasoning, status, usage, used_json.as_deref(), steps_json.as_deref()).await?;
    // These settings work: remember them, so a bad change can be undone.
    if !text.is_empty() {
        store::mark_model_good(&s.db, &model).await;
    }
    if !stopped {
        // Their phone or another tab buzzes, unless Quill is on their screen
        // (or the reply went to their radio).
        if opts.mesh == Mesh::Off {
            tokio::spawn(crate::push::reply_ready(s.clone(), user.id.clone(), chat_id.to_string(), saved.content.clone()));
        }
        // Learn from this exchange in the background, once the slot is free.
        tokio::spawn(crate::care::check_exchange(s.clone(), user.clone(), chat_id.to_string(), saved.id.clone(), latest.clone(), saved.content.clone()));
        tokio::spawn(memory::learn(s.clone(), user.clone(), latest, saved.content.clone(), saved.id.clone()));
        // Getting full: sum up the older part so the chat can keep going.
        let reply_tokens = text.len().div_ceil(CHARS_PER_TOKEN) as i64;
        let used_tokens = usage.map(|(p, c)| p + c).unwrap_or(0).max(full_tokens + reply_tokens);
        tokio::spawn(compact::maybe(s.clone(), user.clone(), chat_id.to_string(), per_slot, used_tokens));
    }
    let _ = tx
        .send(ev("done", &json!({
            "message": saved,
            "context": usage.map(|(p, c)| json!({ "used": p + c, "size": per_slot })),
        })))
        .await;
    Ok(Some(saved))
}

#[allow(clippy::too_many_arguments)]
async fn save_reply(s: &AppState, user_id: &str, chat_id: &str, text: &str, reasoning: &str, status: &str, usage: Option<(i64, i64)>, memories: Option<&str>, steps: Option<&str>) -> Result<Message, AppError> {
    let mut saved = store::add_message(&s.db, NewMessage {
        chat_id,
        role: "assistant",
        content: text,
        reasoning: (!reasoning.is_empty()).then_some(reasoning),
        status,
        tokens: usage.map(|(p, c)| p + c),
        memories,
        attachments: None,
    })
    .await?;
    if let Some(st) = steps {
        sqlx::query("UPDATE messages SET steps = ? WHERE id = ?").bind(st).bind(&saved.id).execute(&s.db).await?;
        saved.steps = Some(st.to_string());
    }
    // Artifacts in the reply become saved, versioned pages; the message keeps
    // a marker where each one was.
    if !artifacts::find_blocks(text).is_empty() {
        let content = artifacts::save_from_reply(&s.db, user_id, chat_id, Some(&saved.id), text).await?;
        sqlx::query("UPDATE messages SET content = ? WHERE id = ?").bind(&content).bind(&saved.id).execute(&s.db).await?;
        saved.content = content;
    }
    Ok(saved)
}

/// "New chat with a summary": the model sums up this chat, and a new chat
/// starts with that summary carried over, so it has room to keep going.
pub async fn summarize(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Chat>> {
    let chat = store::own_chat(&s.db, &who.user.id, &id).await?;
    let history = store::messages(&s.db, &chat.id).await?;
    let mut transcript = String::new();
    if let Some(prev) = history.iter().find(|m| m.role == "system") {
        transcript.push_str(&format!("Summary of an even earlier chat:\n{}\n\n", prev.content));
    }
    for m in history.iter().filter(|m| m.role != "system" && !m.content.is_empty()) {
        let who_said = if m.role == "user" { who.user.display_name.as_str() } else { "Quill" };
        let pics = files::picture_note(m.attachments.as_deref());
        transcript.push_str(&format!("{who_said}: {}{pics}\n\n", m.content.chars().take(4000).collect::<String>()));
    }
    if transcript.trim().is_empty() {
        return Err(AppError::bad("empty", "There's nothing to sum up yet."));
    }
    // Keep the newest part if the whole chat won't fit in one request.
    let model = store::model_settings(&s.db, &s.cfg).await?;
    let budget = s.per_slot(&model).await.map(|v| v as usize).unwrap_or(8192).saturating_sub(1500) * CHARS_PER_TOKEN;
    if transcript.len() > budget {
        let cut = transcript.len() - budget;
        let cut = (cut..transcript.len()).find(|i| transcript.is_char_boundary(*i)).unwrap_or(0);
        transcript = format!("[The start of the chat is left out.]\n{}", &transcript[cut..]);
    }
    let messages = vec![
        ChatMessage { images: vec![],
            role: "system".into(),
            content: "You write short summaries of chats so the conversation can carry on in a fresh chat. \
                      Keep every decision, fact, name, number, list and open question that was agreed or asked. \
                      Leave out greetings and chit-chat. Write plain bullet points, at most about 250 words. \
                      Write it about the person by name."
                .into(),
        },
        ChatMessage { images: vec![], role: "user".into(), content: format!("Sum up this chat:\n\n{transcript}") },
    ];
    let _slot = s.slots.acquire_as(crate::slots::Holder::quill("Summing up a chat"), |_| {}).await;
    let summary = llm::complete(&s.http, &model.base_url, &model.api_key, model.helper(), messages, 6000).await?;
    if summary.is_empty() {
        return Err(AppError::Upstream("The model didn't write a summary. Try again.".into()));
    }
    let title: String = format!("{} (continued)", chat.title.trim_end_matches(" (continued)")).chars().take(120).collect();
    let new_chat = store::create_chat(&s.db, &who.user.id, &title).await?;
    // A project carries on in the new chat, with the same model.
    if chat.build_id.is_some() {
        sqlx::query("UPDATE chats SET build_id = ?, model_ref = ? WHERE id = ?").bind(&chat.build_id).bind(&chat.model_ref).bind(&new_chat.id).execute(&s.db).await?;
    }
    store::add_message(&s.db, NewMessage {
        chat_id: &new_chat.id, role: "system", content: &summary, reasoning: None, status: "done", tokens: None, memories: None,
        attachments: Some(&json!({ "from": chat.id, "title": chat.title }).to_string()),
    })
    .await?;
    Ok(Json(store::own_chat(&s.db, &who.user.id, &new_chat.id).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roles(msgs: &[ChatMessage]) -> Vec<&str> {
        msgs.iter().map(|m| m.role.as_str()).collect()
    }

    #[test]
    fn notes_ride_on_the_newest_message_only() {
        let mut msgs = vec![ChatMessage::new("user", "first"), ChatMessage::new("assistant", "ok"), ChatMessage::new("user", "second")];
        add_turn_note(&mut msgs, "What you know about Emma: likes cats");
        add_turn_note(&mut msgs, "Think it through.");
        add_turn_note(&mut msgs, "  ");
        assert_eq!(msgs[0].content, "first", "older messages stay as they were, so the cache still matches");
        assert_eq!(msgs[2].content, "second\n\n<quill-notes>\nWhat you know about Emma: likes cats\n\nThink it through.\n</quill-notes>");
    }

    #[test]
    fn a_failed_reply_does_not_leave_two_messages_in_a_row() {
        let mut msgs = vec![ChatMessage::new("user", "Roblox game ideas?"), ChatMessage::new("user", "hello??")];
        take_turns(&mut msgs);
        assert_eq!(roles(&msgs), ["user", "assistant", "user"]);
        assert_eq!(msgs[1].content, NO_REPLY);
        assert_eq!(msgs[2].content, "hello??");
    }

    #[test]
    fn turns_start_with_the_person_and_replies_in_a_row_merge() {
        let mut msgs = vec![
            ChatMessage::new("assistant", "left over after trimming"),
            ChatMessage::new("user", "a"),
            ChatMessage::new("assistant", "one"),
            ChatMessage::new("assistant", "two"),
            ChatMessage::new("user", "b"),
        ];
        take_turns(&mut msgs);
        assert_eq!(roles(&msgs), ["user", "assistant", "user"]);
        assert_eq!(msgs[1].content, "one\n\ntwo");
    }

    #[test]
    fn a_normal_chat_is_left_alone() {
        let mut msgs = vec![ChatMessage::new("user", "a"), ChatMessage::new("assistant", "b"), ChatMessage::new("user", "c")];
        take_turns(&mut msgs);
        assert_eq!(roles(&msgs), ["user", "assistant", "user"]);
        assert_eq!(msgs[2].content, "c");
    }
}

#[derive(Deserialize)]
pub struct CommandsFor {
    folders: Vec<String>,
}

/// Slash commands for folders: built-in, plus each folder's own.
pub async fn commands(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<CommandsFor>) -> AppResult<Json<Value>> {
    if who.user.role == crate::store::Role::Kid || b.folders.is_empty() || !crate::folders::ready(s.cfg.desktop, &who.user.id) {
        return Ok(Json(json!({ "commands": [] })));
    }
    let list = crate::folders::exec(s.cfg.desktop, &who.user.id, crate::helper::Op::Commands { folders: b.folders }).await.map_err(|e| AppError::bad("folder", e))?;
    Ok(Json(json!({ "commands": list })))
}

/// The chat's folders, for the Changes panel (not kids).
async fn chat_folders(s: &AppState, who: &crate::store::User, id: &str) -> Result<Vec<String>, AppError> {
    if who.role == crate::store::Role::Kid {
        return Err(AppError::NotFound);
    }
    let chat = store::own_chat(&s.db, &who.id, id).await?;
    Ok(crate::folders::parse(&chat.folders).into_iter().map(|p| p.to_string_lossy().to_string()).collect())
}

pub async fn changes(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let folders = chat_folders(&s, &who.user, &id).await?;
    if folders.is_empty() {
        return Ok(Json(json!({ "folders": [] })));
    }
    let list = crate::folders::exec(s.cfg.desktop, &who.user.id, crate::helper::Op::Changes { folders }).await.map_err(|e| AppError::bad("folder", e))?;
    Ok(Json(json!({ "folders": list })))
}

#[derive(Deserialize)]
pub struct FolderAction {
    folder: String,
    message: Option<String>,
    path: Option<String>,
}

fn pick(roots: &[String], folder: &str) -> Result<String, AppError> {
    roots.iter().find(|r| *r == folder).cloned().ok_or_else(|| AppError::bad("folder", "That folder isn't on this chat."))
}

pub async fn commit(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<FolderAction>) -> AppResult<Json<Value>> {
    let roots = chat_folders(&s, &who.user, &id).await?;
    let dir = pick(&roots, &b.folder)?;
    let message = b.message.unwrap_or_default();
    let sha = crate::folders::exec(s.cfg.desktop, &who.user.id, crate::helper::Op::Commit { folder: dir, message }).await.map_err(|e| AppError::bad("git", e))?;
    Ok(Json(json!({ "commit": sha })))
}

pub async fn undo_file(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<FolderAction>) -> AppResult<Json<Value>> {
    let roots = chat_folders(&s, &who.user, &id).await?;
    let dir = pick(&roots, &b.folder)?;
    let path = b.path.unwrap_or_default();
    crate::folders::exec(s.cfg.desktop, &who.user.id, crate::helper::Op::Undo { folder: dir, path }).await.map_err(|e| AppError::bad("git", e))?;
    Ok(Json(json!({ "ok": true })))
}
