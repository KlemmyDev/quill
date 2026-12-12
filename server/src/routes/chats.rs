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
    memory, prompts,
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
}

pub async fn get(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<ChatWithMessages>> {
    let chat = store::own_chat(&s.db, &who.user.id, &id).await?;
    let messages = store::messages(&s.db, &chat.id).await?;
    Ok(Json(ChatWithMessages { chat, messages }))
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
    store::delete_chat(&s.db, &chat.id).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct SendBody {
    content: String,
}

type EventStream = Response;

/// Send a message and stream the reply as server-sent events:
/// `queued` (place in line), `start`, `reasoning`/`delta` (text pieces),
/// then `done` or `error`. Closing the connection stops the reply.
pub async fn send(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>, Json(b): Json<SendBody>) -> AppResult<EventStream> {
    let chat = store::own_chat(&s.db, &who.user.id, &id).await?;
    let content = b.content.trim();
    if content.is_empty() {
        return Err(AppError::bad("empty", "Type a message first."));
    }
    if content.len() > 200_000 {
        return Err(AppError::bad("too_long", "That message is too long."));
    }
    let first = store::messages(&s.db, &chat.id).await?.is_empty();
    let user_msg = store::add_message(&s.db, NewMessage {
        chat_id: &chat.id, role: "user", content, reasoning: None, status: "done", tokens: None, memories: None,
    })
    .await?;
    let title = if first && chat.title == "New chat" {
        let t = title_from(content);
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
    let mut msgs: Vec<ChatMessage> = history
        .iter()
        .filter(|m| m.role != "system" && !(m.role == "assistant" && m.content.is_empty()))
        .map(|m| ChatMessage { role: m.role.clone(), content: m.content.clone() })
        .collect();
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

    // Pick the memory notes that fit this request.
    let latest = msgs.iter().rev().find(|m| m.role == "user").map(|m| m.content.clone()).unwrap_or_default();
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
    let (base_url, model_id) = (model.base_url.clone(), model.model.clone());
    let upstream = tokio::spawn(async move {
        llm::stream_chat(&http, StreamRequest { base_url: &base_url, model: &model_id, messages: &msgs, temperature: None }, &dtx).await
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
    })
    .await?)
}
