//! Talking to llama.cpp's `llama-server` (or llama-swap in front of several).
//!
//! Only the OpenAI-compatible endpoints plus `/props` are used, so any server
//! that speaks the same API works.

use std::time::Duration;

use bytes::{Buf, BytesMut};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::error::AppError;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Serialize, Default)]
pub struct ServerInfo {
    pub reachable: bool,
    pub models: Vec<String>,
    /// Context per slot, as llama-server reports it.
    pub ctx_per_slot: Option<i64>,
    pub total_slots: Option<i64>,
    /// Whether the chat template can take tools (needs `--jinja`).
    pub tools_ready: Option<bool>,
    /// The server refused us with 401: a missing or wrong API key.
    pub needs_key: bool,
    pub error: Option<String>,
}

fn base(url: &str) -> String {
    url.trim_end_matches('/').trim_end_matches("/v1").to_string()
}

/// Adds `Authorization: Bearer <key>` when llama-server was started with
/// `--api-key`. An empty key sends nothing.
pub fn with_key(rb: reqwest::RequestBuilder, api_key: &str) -> reqwest::RequestBuilder {
    if api_key.is_empty() { rb } else { rb.bearer_auth(api_key) }
}

/// What the setup and status screens show: is it up, what's loaded, how big.
pub async fn probe(http: &reqwest::Client, base_url: &str, api_key: &str) -> ServerInfo {
    let b = base(base_url);
    let mut info = ServerInfo::default();
    match with_key(http.get(format!("{b}/v1/models")), api_key).timeout(Duration::from_secs(5)).send().await {
        Ok(r) if r.status().is_success() => {
            info.reachable = true;
            if let Ok(v) = r.json::<Value>().await {
                info.models = v["data"]
                    .as_array()
                    .map(|a| a.iter().filter_map(|m| m["id"].as_str().map(String::from)).collect())
                    .unwrap_or_default();
            }
        }
        Ok(r) if r.status() == reqwest::StatusCode::UNAUTHORIZED => {
            info.needs_key = true;
            info.error = Some(if api_key.is_empty() {
                "The model server needs an API key. Add the key llama-server was started with.".into()
            } else {
                "The model server didn't accept that API key.".into()
            });
            return info;
        }
        Ok(r) => {
            info.error = Some(format!("The model server answered with {}.", r.status()));
            return info;
        }
        Err(e) => {
            info.error = Some(if e.is_timeout() {
                "The model server didn't answer in time.".into()
            } else {
                "Can't reach the model server at that address.".into()
            });
            return info;
        }
    }
    // `/props` is llama-server specific; llama-swap may not forward it. Best effort.
    if let Ok(r) = with_key(http.get(format!("{b}/props")), api_key).timeout(Duration::from_secs(5)).send().await {
        if let Ok(v) = r.json::<Value>().await {
            info.ctx_per_slot = n_ctx_in_props(&v);
            info.total_slots = v["total_slots"].as_i64();
            if let Some(t) = v["chat_template"].as_str() {
                info.tools_ready = Some(t.contains("tools") || t.contains("tool_call"));
            }
        }
    }
    if info.reachable && !info.needs_key && info.ctx_per_slot.is_none() {
        let model = info.models.first().cloned().unwrap_or_default();
        info.ctx_per_slot = ctx_per_slot(http, base_url, api_key, &model).await;
    }
    info
}

/// How many tokens one chat can hold, as llama-server reports it. Builds
/// differ in where they put it, and proxies in front of llama-server
/// (llama.cpp's own multi-model router, llama-swap) answer at other
/// addresses, so try each in turn. `model` is the model Quill asks for, or
/// empty to use the first one the server lists.
pub async fn ctx_per_slot(http: &reqwest::Client, base_url: &str, api_key: &str, model: &str) -> Option<i64> {
    let b = base_url.trim_end_matches('/').trim_end_matches("/v1");
    let get = |path: String| with_key(http.get(format!("{b}{path}")), api_key).timeout(Duration::from_secs(4)).send();
    let mut model = model.to_string();
    if model.is_empty() {
        if let Ok(r) = get("/v1/models".into()).await {
            if let Ok(v) = r.json::<Value>().await {
                model = v["data"][0]["id"].as_str().unwrap_or_default().to_string();
            }
        }
    }
    let m = urlencoding(&model);
    let mut paths = vec!["/props".to_string()];
    if !model.is_empty() {
        paths.push(format!("/props?model={m}"));
        paths.push(format!("/upstream/{m}/props"));
    }
    paths.push("/slots".into());
    if !model.is_empty() {
        paths.push(format!("/slots?model={m}"));
        paths.push(format!("/upstream/{m}/slots"));
    }
    let mut tried = Vec::new();
    for path in paths {
        let found = match get(path.clone()).await {
            Ok(r) if r.status().is_success() => match r.json::<Value>().await {
                Ok(v) => {
                    let n = if path.contains("slots") { n_ctx_in_slots(&v) } else { n_ctx_in_props(&v) };
                    if n.is_none() {
                        tried.push(format!("{path}: no size (keys: {})", keys_of(&v)));
                    }
                    n
                }
                Err(_) => {
                    tried.push(format!("{path}: not JSON"));
                    None
                }
            },
            Ok(r) => {
                tried.push(format!("{path}: {}", r.status().as_u16()));
                None
            }
            Err(_) => {
                tried.push(format!("{path}: unreachable"));
                None
            }
        };
        if let Some(n) = found {
            tracing::info!(path = %path, n_ctx = n, "model: found the context size");
            return Some(n);
        }
    }
    tracing::warn!("model: couldn't find the context size; tried {}", tried.join("; "));
    None
}

fn urlencoding(s: &str) -> String {
    s.bytes()
        .map(|c| match c {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (c as char).to_string(),
            _ => format!("%{c:02X}"),
        })
        .collect()
}

fn positive(v: &Value) -> Option<i64> {
    v.as_i64().filter(|n| *n > 0)
}

/// Where llama-server builds have put the per-slot context size in `/props`.
pub fn n_ctx_in_props(v: &Value) -> Option<i64> {
    let d = &v["default_generation_settings"];
    positive(&d["n_ctx"])
        .or_else(|| positive(&d["params"]["n_ctx"]))
        .or_else(|| positive(&v["n_ctx"]))
        .or_else(|| {
            // Some builds give the whole context and the slot count.
            let total = positive(&v["n_ctx_total"]).or_else(|| positive(&v["ctx_size"]))?;
            Some(total / positive(&v["total_slots"]).unwrap_or(1))
        })
}

fn n_ctx_in_slots(v: &Value) -> Option<i64> {
    v.as_array()?.iter().find_map(|s| positive(&s["n_ctx"]))
}

fn keys_of(v: &Value) -> String {
    v.as_object().map(|o| o.keys().cloned().collect::<Vec<_>>().join(", ")).unwrap_or_default()
}

/// One streamed event from the model, already decoded.
#[derive(Debug)]
pub enum Delta {
    Text(String),
    Reasoning(String),
    Usage { prompt: i64, completion: i64 },
    /// The model isn't answering yet (asleep, loading, restarting): Quill is
    /// waiting and will try again.
    Waking,
}

/// How hard the model should think before answering (Qwen-style thinking).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Effort {
    /// Whatever the model does by default.
    #[default]
    Auto,
    /// No thinking: answer straight away.
    Off,
    Low,
    Medium,
    High,
}

impl Effort {
    /// A line for the system prompt that steers how long it thinks.
    pub fn nudge(self) -> Option<&'static str> {
        match self {
            Effort::Low => Some("Think only briefly before answering. Keep your reasoning short."),
            Effort::High => Some("Take your time. Think it through step by step and check your work before you answer."),
            _ => None,
        }
    }
}

pub struct StreamRequest<'a> {
    pub base_url: &'a str,
    /// llama-server's `--api-key`; empty when it has none.
    pub api_key: &'a str,
    pub model: &'a str,
    pub messages: &'a [ChatMessage],
    pub temperature: Option<f32>,
    pub effort: Effort,
}

/// Stream a chat completion, sending each piece down `tx` as it arrives.
/// Returns early (Ok) if the receiver goes away, which is how "Stop" works.
/// How long a reply waits for a model that is loading or waking up.
const WAKE_WAIT: Duration = Duration::from_secs(90);

pub async fn stream_chat(
    http: &reqwest::Client,
    req: StreamRequest<'_>,
    tx: &mpsc::Sender<Delta>,
) -> Result<(), AppError> {
    let mut body = json!({
        "messages": req.messages,
        "stream": true,
        "stream_options": { "include_usage": true },
        // Lets llama-server reuse the cached start of the conversation.
        "cache_prompt": true,
    });
    if !req.model.is_empty() {
        body["model"] = json!(req.model);
    }
    if let Some(t) = req.temperature {
        body["temperature"] = json!(t);
    }
    // llama-server hands chat_template_kwargs to the model's template: Qwen
    // reads enable_thinking; templates that know reasoning_effort use that.
    match req.effort {
        Effort::Auto => {}
        Effort::Off => body["chat_template_kwargs"] = json!({ "enable_thinking": false }),
        e => {
            let level = match e { Effort::Low => "low", Effort::High => "high", _ => "medium" };
            body["chat_template_kwargs"] = json!({ "enable_thinking": true, "reasoning_effort": level });
            body["reasoning_effort"] = json!(level);
        }
    }

    // The first message after a quiet spell often meets a model that is
    // loading, waking from sleep or restarting, or a connection the server
    // already closed. Keep trying for a while before giving up.
    let started = std::time::Instant::now();
    let mut attempt = 0u32;
    let mut told = false;
    let resp = loop {
        attempt += 1;
        let sent = with_key(http.post(format!("{}/v1/chat/completions", base(req.base_url))), req.api_key).json(&body).send().await;
        let retry_reason = match &sent {
            Ok(r) if r.status().is_success() => None,
            Ok(r) if matches!(r.status().as_u16(), 502..=504) => Some(format!("status {}", r.status())),
            Ok(_) => None, // a real answer (bad key, bad request): don't retry
            Err(e) => Some(e.to_string()),
        };
        match retry_reason {
            None => break sent.map_err(|_| AppError::Upstream("Can't reach the model right now.".into()))?,
            Some(why) => {
                if tx.is_closed() {
                    return Ok(()); // gave up waiting
                }
                if started.elapsed() > WAKE_WAIT {
                    tracing::warn!(attempts = attempt, "model: gave up waiting ({why})");
                    return Err(match sent {
                        Ok(r) => {
                            let status = r.status().as_u16();
                            let text = r.text().await.unwrap_or_default();
                            AppError::Upstream(upstream_message(status, &text))
                        }
                        Err(_) => AppError::Upstream("Can't reach the model right now.".into()),
                    });
                }
                tracing::info!(attempt, "model: not ready, trying again ({why})");
                // A dead pooled connection is fixed by simply trying again.
                if attempt > 1 && !told {
                    told = true;
                    let _ = tx.send(Delta::Waking).await;
                }
                if attempt > 1 {
                    tokio::time::sleep(Duration::from_secs(u64::from(attempt.min(5)))).await;
                }
            }
        }
    };
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        tracing::warn!("model returned {status}: {text}");
        return Err(AppError::Upstream(upstream_message(status.as_u16(), &text)));
    }

    let mut stream = resp.bytes_stream();
    let mut buf = BytesMut::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| AppError::Upstream("The model stopped part-way through.".into()))?;
        buf.extend_from_slice(&chunk);
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line = buf.split_to(pos + 1);
            let line = std::str::from_utf8(&line).unwrap_or("").trim();
            match parse_sse_line(line) {
                SseLine::Done => return Ok(()),
                SseLine::Deltas(ds) => {
                    for d in ds {
                        if tx.send(d).await.is_err() {
                            return Ok(()); // the person pressed Stop
                        }
                    }
                }
                SseLine::Skip => {}
            }
        }
        if buf.len() > 1 << 20 {
            buf.advance(buf.len()); // a runaway line; drop it rather than grow forever
        }
    }
    Ok(())
}

fn upstream_message(status: u16, body: &str) -> String {
    if body.contains("exceed") && body.contains("context") {
        "This chat is too long for the model's memory. Start a new chat.".into()
    } else if status == 401 {
        "The model server didn't accept Quill's API key. An admin can fix it in Model settings.".into()
    } else if status == 503 {
        "The model is still loading. Try again in a moment.".into()
    } else {
        "The model couldn't answer that.".into()
    }
}

#[derive(Debug, PartialEq)]
enum SseLine {
    Deltas(Vec<Delta>),
    Done,
    Skip,
}

impl PartialEq for Delta {
    fn eq(&self, other: &Self) -> bool {
        format!("{self:?}") == format!("{other:?}")
    }
}

fn parse_sse_line(line: &str) -> SseLine {
    let Some(data) = line.strip_prefix("data:").map(str::trim) else {
        return SseLine::Skip;
    };
    if data == "[DONE]" {
        return SseLine::Done;
    }
    let Ok(v) = serde_json::from_str::<Value>(data) else {
        return SseLine::Skip;
    };
    let mut out = Vec::new();
    if let Some(choice) = v["choices"].get(0) {
        let d = &choice["delta"];
        if let Some(r) = d["reasoning_content"].as_str().filter(|s| !s.is_empty()) {
            out.push(Delta::Reasoning(r.to_string()));
        }
        if let Some(c) = d["content"].as_str().filter(|s| !s.is_empty()) {
            out.push(Delta::Text(c.to_string()));
        }
    }
    if let (Some(p), Some(c)) = (v["usage"]["prompt_tokens"].as_i64(), v["usage"]["completion_tokens"].as_i64()) {
        out.push(Delta::Usage { prompt: p, completion: c });
    }
    if out.is_empty() {
        SseLine::Skip
    } else {
        SseLine::Deltas(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_context_size_in_each_props_layout() {
        use serde_json::json;
        assert_eq!(n_ctx_in_props(&json!({"default_generation_settings": {"n_ctx": 32768}})), Some(32768));
        assert_eq!(n_ctx_in_props(&json!({"default_generation_settings": {"params": {"n_ctx": 16384}}})), Some(16384));
        assert_eq!(n_ctx_in_props(&json!({"n_ctx": 8192})), Some(8192));
        assert_eq!(n_ctx_in_props(&json!({"n_ctx_total": 98304, "total_slots": 3})), Some(32768));
        assert_eq!(n_ctx_in_props(&json!({"default_generation_settings": {"n_ctx": 0}})), None);
        assert_eq!(n_ctx_in_slots(&json!([{"id": 0, "n_ctx": 4096}])), Some(4096));
    }

    #[test]
    fn parses_content_reasoning_usage_and_done() {
        assert_eq!(
            parse_sse_line(r#"data: {"choices":[{"delta":{"content":"Hi"}}]}"#),
            SseLine::Deltas(vec![Delta::Text("Hi".into())])
        );
        assert_eq!(
            parse_sse_line(r#"data: {"choices":[{"delta":{"reasoning_content":"hmm"}}]}"#),
            SseLine::Deltas(vec![Delta::Reasoning("hmm".into())])
        );
        assert_eq!(
            parse_sse_line(r#"data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3}}"#),
            SseLine::Deltas(vec![Delta::Usage { prompt: 12, completion: 3 }])
        );
        assert_eq!(parse_sse_line("data: [DONE]"), SseLine::Done);
        assert_eq!(parse_sse_line(": keep-alive"), SseLine::Skip);
        assert_eq!(parse_sse_line(r#"data: {"choices":[{"delta":{"role":"assistant"}}]}"#), SseLine::Skip);
    }

    #[test]
    fn base_strips_v1() {
        assert_eq!(base("http://127.0.0.1:8080/v1/"), "http://127.0.0.1:8080");
        assert_eq!(base("http://box:8080"), "http://box:8080");
    }
}

/// Ask for a whole answer at once (no streaming to the browser), up to
/// `max_chars` of text. Used for chat summaries.
pub async fn complete(
    http: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    model: &str,
    messages: Vec<ChatMessage>,
    max_chars: usize,
) -> Result<String, AppError> {
    let (tx, mut rx) = mpsc::channel::<Delta>(256);
    let (http, base_url, api_key, model) = (http.clone(), base_url.to_string(), api_key.to_string(), model.to_string());
    let task = tokio::spawn(async move {
        stream_chat(&http, StreamRequest { base_url: &base_url, api_key: &api_key, model: &model, messages: &messages, temperature: Some(0.2), effort: Effort::Off }, &tx).await
    });
    let mut text = String::new();
    while let Some(d) = rx.recv().await {
        if let Delta::Text(t) = d {
            text.push_str(&t);
            if text.len() > max_chars {
                break;
            }
        }
    }
    drop(rx);
    task.await.map_err(anyhow::Error::from)??;
    Ok(text.trim().to_string())
}
