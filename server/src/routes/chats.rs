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
    let model = store::model_settings(&s.db, &s.cfg).await?;
    let context_size = model.ctx_size.map(|c| c / model.parallel.max(1));
    Ok(Json(ChatWithMessages { chat, messages, context_size }))
}

#[derive(Deserialize)]
pub struct UpdateChat {
    title: Option<String>,
    pinned: Option<bool>,
}

pub async fn update(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<UpdateChat>) -> AppResult<Json<Chat>> {
    let chat = store::own_chat(&s.db, &who.user.id, &id).await?;
    let title = b.title.as_deref().map(str::trim).filter(|t| !t.is_empty()).map(|t| t.chars().take(120).collect::<String>());
    store::update_chat(&s.db, &chat.id, title.as_deref(), b.pinned).await?;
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
    let title = if first && chat.title == "New chat" {
        let t = if content.is_empty() { title_from(&attached[0].name) } else { title_from(content) };
        store::update_chat(&s.db, &chat.id, Some(&t), None).await?;
        Some(t)
    } else {
        None
    };
    Ok(reply_stream(s, who.user, chat.id, Some(user_msg), title))
}

/// "Try again": drop the last reply and generate a new one.
pub async fn retry(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<EventStream> {
    let chat = store::own_chat(&s.db, &who.user.id, &id).await?;
    check_kid_time(&s, &who.user).await?;
    store::delete_last_assistant(&s.db, &chat.id).await?;
    let msgs = store::messages(&s.db, &chat.id).await?;
    if msgs.last().map(|m| m.role.as_str()) != Some("user") {
        return Err(AppError::bad("nothing_to_retry", "There's no message to answer."));
    }
    Ok(reply_stream(s, who.user, chat.id, None, None))
}

fn reply_stream(s: AppState, user: User, chat_id: String, user_msg: Option<Message>, title: Option<String>) -> EventStream {
    let (tx, rx) = mpsc::channel::<Event>(256);
    tokio::spawn(async move {
        if let Some(m) = user_msg {
            let _ = tx.send(ev("user_message", &json!({ "message": m }))).await;
        }
        if let Some(t) = title {
            let _ = tx.send(ev("title", &json!({ "title": t }))).await;
        }
        if let Err(e) = generate(&s, &user, &chat_id, &tx).await {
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

fn ev<T: Serialize>(name: &str, data: &T) -> Event {
    Event::default().event(name).data(serde_json::to_string(data).unwrap_or_else(|_| "{}".into()))
}

/// Rough characters-per-token for budgeting history before we have exact counts.
const CHARS_PER_TOKEN: usize = 3;

async fn generate(s: &AppState, user: &User, chat_id: &str, tx: &mpsc::Sender<Event>) -> Result<(), AppError> {
    let model = store::model_settings(&s.db, &s.cfg).await?;
    let per_slot = model.ctx_size.map(|c| (c / model.parallel.max(1)) as usize);

    let history = store::messages(&s.db, chat_id).await?;
    // A file can use up to half of what fits in one chat.
    let file_chars = per_slot.map(|t| t * CHARS_PER_TOKEN / 2).unwrap_or(60_000).max(4_000);
    let mut msgs: Vec<ChatMessage> = vec![];
    for m in history.iter().filter(|m| m.role != "system" && !(m.role == "assistant" && m.content.is_empty())) {
        let mut content = m.content.clone();
        let ids: Vec<String> = m
            .attachments
            .as_deref()
            .and_then(|a| serde_json::from_str::<Vec<Attachment>>(a).ok())
            .map(|v| v.into_iter().map(|a| a.id).collect())
            .unwrap_or_default();
        if !ids.is_empty() {
            let blocks: Vec<String> = files::by_ids(&s.db, &ids).await?.iter().map(|f| files::for_prompt(f, file_chars)).collect();
            let ask = if content.is_empty() { "Here is a file. Tell me what it is and what's important in it.".to_string() } else { content };
            content = format!("{}\n\n{ask}", blocks.join("\n\n"));
        }
        msgs.push(ChatMessage { role: m.role.clone(), content });
    }
    let carried = history.iter().find(|m| m.role == "system").map(|m| m.content.clone());
    if let Some(slot) = per_slot {
        // Keep the newest messages that fit, leaving room for the reply.
        let budget = slot.saturating_sub(1024) * CHARS_PER_TOKEN;
        let mut used = 0;
        let keep_from = msgs
            .iter()
            .rposition(|m| {
                used += m.content.len();
                used > budget
            })
            .map(|i| i + 1)
            .unwrap_or(0);
        msgs.drain(..keep_from.min(msgs.len().saturating_sub(1)));
    }
    let about = store::get_setting(&s.db, &format!("about:{}", user.id)).await.ok().flatten();
    let mut system = prompts::system_prompt(user, &today_string(), about.as_deref());
    if let Some(summary) = carried {
        system.push_str("\n\nThis chat carries on from an earlier one. What was said there, in short:\n");
        system.push_str(&summary);
    }

    // Pick the memory notes that fit this request.
    // What the person typed (not the files with it): used to pick notes and to learn.
    let latest = history.iter().rev().find(|m| m.role == "user").map(|m| m.content.clone()).unwrap_or_default();
    let context: String = msgs.iter().rev().skip(1).take(4).map(|m| m.content.chars().take(600).collect::<String>()).collect::<Vec<_>>().join(" ");
    let notes = memory::list(&memory::dir(&s.cfg.data_dir, &user.username)).await;
    let picked = memory::select(&notes, &latest, &context);
    let used: Vec<Value> = picked.iter().map(|n| json!({ "id": n.id, "title": n.title })).collect();
    if let Some(block) = memory::prompt_block(&user.display_name, &picked) {
        system.push_str("\n\n");
        system.push_str(&block);
    }
    if !used.is_empty() {
        let _ = tx.send(ev("memories", &json!({ "memories": used }))).await;
    }
    let used_json = (!used.is_empty()).then(|| Value::Array(used).to_string());
    msgs.insert(0, ChatMessage { role: "system".into(), content: system });

    let _slot = s
        .slots
        .acquire(|place| {
            let _ = tx.try_send(ev("queued", &json!({ "place": place })));
        })
        .await;
    if tx.is_closed() {
        return Ok(()); // gave up while waiting
    }
    let _ = tx.send(ev("start", &json!({}))).await;

    let (dtx, mut drx) = mpsc::channel::<Delta>(256);
    let http = s.http.clone();
    let (base_url, api_key, model_id) = (model.base_url.clone(), model.api_key.clone(), model.model.clone());
    let upstream = tokio::spawn(async move {
        llm::stream_chat(&http, StreamRequest { base_url: &base_url, api_key: &api_key, model: &model_id, messages: &msgs, temperature: None }, &dtx).await
    });

    let (mut text, mut reasoning) = (String::new(), String::new());
    let mut usage: Option<(i64, i64)> = None;
    let mut stopped = false;
    while let Some(d) = drx.recv().await {
        let sent = match d {
            Delta::Text(t) => {
                text.push_str(&t);
                tx.send(ev("delta", &json!({ "text": t }))).await
            }
            Delta::Reasoning(r) => {
                reasoning.push_str(&r);
                tx.send(ev("reasoning", &json!({ "text": r }))).await
            }
            Delta::Usage { prompt, completion } => {
                usage = Some((prompt, completion));
                Ok(())
            }
        };
        if sent.is_err() {
            stopped = true;
            break;
        }
    }
    drop(drx); // ends the upstream request if we stopped early
    let result = upstream.await.map_err(anyhow::Error::from)?;

    if let Err(e) = result {
        if text.is_empty() {
            return Err(e);
        }
        // Keep what arrived before the failure.
        save_reply(s, chat_id, &text, &reasoning, "error", usage, used_json.as_deref()).await?;
        return Err(e);
    }
    let status = if stopped { "stopped" } else { "done" };
    let saved = save_reply(s, chat_id, &text, &reasoning, status, usage, used_json.as_deref()).await?;
    if !stopped {
        // Learn from this exchange in the background, once the slot is free.
        tokio::spawn(memory::learn(s.clone(), user.clone(), latest, text.clone()));
    }
    let _ = tx
        .send(ev("done", &json!({
            "message": saved,
            "context": usage.map(|(p, c)| json!({ "used": p + c, "size": per_slot })),
        })))
        .await;
    Ok(())
}

async fn save_reply(s: &AppState, chat_id: &str, text: &str, reasoning: &str, status: &str, usage: Option<(i64, i64)>, memories: Option<&str>) -> Result<Message, AppError> {
    Ok(store::add_message(&s.db, NewMessage {
        chat_id,
        role: "assistant",
        content: text,
        reasoning: (!reasoning.is_empty()).then_some(reasoning),
        status,
        tokens: usage.map(|(p, c)| p + c),
        memories,
        attachments: None,
    })
    .await?)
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
        transcript.push_str(&format!("{who_said}: {}\n\n", m.content.chars().take(4000).collect::<String>()));
    }
    if transcript.trim().is_empty() {
        return Err(AppError::bad("empty", "There's nothing to sum up yet."));
    }
    // Keep the newest part if the whole chat won't fit in one request.
    let model = store::model_settings(&s.db, &s.cfg).await?;
    let budget = model.ctx_size.map(|c| (c / model.parallel.max(1)) as usize).unwrap_or(8192).saturating_sub(1500) * CHARS_PER_TOKEN;
    if transcript.len() > budget {
        let cut = transcript.len() - budget;
        let cut = (cut..transcript.len()).find(|i| transcript.is_char_boundary(*i)).unwrap_or(0);
        transcript = format!("[The start of the chat is left out.]\n{}", &transcript[cut..]);
    }
    let messages = vec![
        ChatMessage {
            role: "system".into(),
            content: "You write short summaries of chats so the conversation can carry on in a fresh chat. \
                      Keep every decision, fact, name, number, list and open question that was agreed or asked. \
                      Leave out greetings and chit-chat. Write plain bullet points, at most about 250 words. \
                      Write it about the person by name."
                .into(),
        },
        ChatMessage { role: "user".into(), content: format!("Sum up this chat:\n\n{transcript}") },
    ];
    let _slot = s.slots.acquire(|_| {}).await;
    let summary = llm::complete(&s.http, &model.base_url, &model.api_key, &model.model, messages, 6000).await?;
    if summary.is_empty() {
        return Err(AppError::Upstream("The model didn't write a summary. Try again.".into()));
    }
    let title: String = format!("{} (continued)", chat.title.trim_end_matches(" (continued)")).chars().take(120).collect();
    let new_chat = store::create_chat(&s.db, &who.user.id, &title).await?;
    store::add_message(&s.db, NewMessage {
        chat_id: &new_chat.id, role: "system", content: &summary, reasoning: None, status: "done", tokens: None, memories: None,
        attachments: Some(&json!({ "from": chat.id, "title": chat.title }).to_string()),
    })
    .await?;
    Ok(Json(store::own_chat(&s.db, &who.user.id, &new_chat.id).await?))
}
