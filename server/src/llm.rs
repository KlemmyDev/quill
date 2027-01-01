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

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
    /// Pictures sent with the message, as data URLs. They go to llama-server
    /// as OpenAI-style `image_url` parts, which needs a vision model
    /// (llama-server's `--mmproj`).
    #[serde(skip)]
    pub images: Vec<Image>,
}

#[derive(Debug, Clone)]
pub struct Image {
    pub url: String,
    /// About how many tokens the model spends on it.
    pub tokens: usize,
}

impl ChatMessage {
    pub fn new(role: impl Into<String>, content: impl Into<String>) -> Self {
        ChatMessage { role: role.into(), content: content.into(), images: vec![] }
    }

    /// Tokens the pictures take, on top of the text.
    pub fn image_tokens(&self) -> usize {
        self.images.iter().map(|i| i.tokens).sum()
    }
}

impl Serialize for ChatMessage {
    fn serialize<S: serde::Serializer>(&self, ser: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut m = ser.serialize_map(Some(2))?;
        m.serialize_entry("role", &self.role)?;
        if self.images.is_empty() {
            m.serialize_entry("content", &self.content)?;
        } else {
            // Pictures first, then the words: what vision models are trained on.
            let mut parts: Vec<Value> = self.images.iter().map(|i| json!({ "type": "image_url", "image_url": { "url": i.url } })).collect();
            parts.push(json!({ "type": "text", "text": self.content }));
            m.serialize_entry("content", &parts)?;
        }
        m.end()
    }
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

/// Where to send a chat: the home llama.cpp server, or another
/// OpenAI-compatible API (`plain`), whose address already ends at its API
/// root (such as `https://opencode.ai/zen/v1`).
#[derive(Debug, Clone, Default)]
pub struct Endpoint {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub plain: bool,
    /// Extra headers the API wants, such as OpenCode's `x-opencode-session`.
    pub headers: Vec<(String, String)>,
    /// The longest reply to ask for, when the model's limit is known.
    pub max_tokens: Option<i64>,
}

fn chat_url(base_url: &str, plain: bool) -> String {
    if plain { format!("{}/chat/completions", base_url.trim_end_matches('/')) } else { format!("{}/v1/chat/completions", base(base_url)) }
}

/// Adds `Authorization: Bearer <key>` when llama-server was started with
/// `--api-key`. An empty key sends nothing.
pub fn with_key(rb: reqwest::RequestBuilder, api_key: &str) -> reqwest::RequestBuilder {
    if api_key.is_empty() { rb } else { rb.bearer_auth(api_key) }
}

fn with_headers(rb: reqwest::RequestBuilder, headers: &[(String, String)]) -> reqwest::RequestBuilder {
    headers.iter().fold(rb, |rb, (k, v)| rb.header(k.as_str(), v.as_str()))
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

/// Whether the model can look at pictures, from llama-server's `/props`
/// (`modalities.vision`, in builds from mid-2025 on). None when the server
/// doesn't say: an older build, or a proxy that doesn't pass `/props` on.
pub async fn sees_pictures(http: &reqwest::Client, base_url: &str, api_key: &str, model: &str) -> Option<bool> {
    let b = base(base_url);
    let m = urlencoding(model);
    let mut paths = vec!["/props".to_string()];
    if !model.is_empty() {
        paths.push(format!("/props?model={m}"));
        paths.push(format!("/upstream/{m}/props"));
    }
    for path in paths {
        let Ok(r) = with_key(http.get(format!("{b}{path}")), api_key).timeout(Duration::from_secs(4)).send().await else { continue };
        if !r.status().is_success() {
            continue;
        }
        if let Some(v) = r.json::<Value>().await.ok().as_ref().and_then(vision_in_props) {
            return Some(v);
        }
    }
    None
}

fn vision_in_props(v: &Value) -> Option<bool> {
    v["modalities"]["vision"].as_bool()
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
/// What one reply used, as the API reported it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Spend {
    pub prompt: i64,
    pub completion: i64,
    /// US dollars charged (OpenCode, OpenRouter report it).
    pub cost: Option<f64>,
    /// US dollars at the model's list price (OpenCode).
    pub list_cost: Option<f64>,
    /// OpenCode's billing source: free, balance, go, go-plus, byok.
    pub billing: Option<String>,
}

fn spend_of(v: &Value) -> Option<Spend> {
    let u = &v["usage"];
    Some(Spend {
        prompt: u["prompt_tokens"].as_i64()?,
        completion: u["completion_tokens"].as_i64()?,
        cost: u["cost"].as_f64(),
        list_cost: u["opencode"]["list_cost"].as_f64(),
        billing: u["opencode"]["billing_source"].as_str().map(str::to_string),
    })
}

#[derive(Debug)]
pub enum Delta {
    Text(String),
    Reasoning(String),
    Usage(Spend),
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

/// Thinking levels, least to most.
const LEVELS_IN_ORDER: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/// The thinking levels each model's template said it takes, learnt from its
/// errors, so later replies don't fail first.
static LEVELS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, Vec<String>>>> =
    std::sync::LazyLock::new(Default::default);

fn set_level(body: &mut Value, level: &str) {
    if body.get("chat_template_kwargs").is_some() {
        body["chat_template_kwargs"] = json!({ "enable_thinking": true, "reasoning_effort": level });
    }
    body["reasoning_effort"] = json!(level);
}

/// The thinking levels a model takes, when its API lists them up front
/// (OpenCode does), so the first reply doesn't have to fail to find out.
pub fn remember_levels(model: &str, levels: &[String]) {
    let known: Vec<String> = levels.iter().filter(|l| LEVELS_IN_ORDER.contains(&l.as_str())).cloned().collect();
    if !known.is_empty() {
        LEVELS.lock().unwrap_or_else(|p| p.into_inner()).insert(model.to_string(), known);
    }
}

/// The level to send this model, given the one wanted.
fn known_level(model: &str, wanted: &str) -> String {
    match LEVELS.lock().unwrap_or_else(|p| p.into_inner()).get(model) {
        Some(levels) => closest_level(wanted, levels),
        None => wanted.to_string(),
    }
}

/// The levels a "reasoning effort isn't supported" error lists, if it is one.
fn accepted_levels(error: &str) -> Option<Vec<String>> {
    let lower = error.to_lowercase();
    let at = lower.find("reasoning_effort").or_else(|| lower.find("reasoning effort"))?;
    let rest = &lower[at..];
    let at = rest.find("support")?;
    // The levels named after "supported", not the one that was refused.
    let after = &rest[at..];
    let levels: Vec<String> = after
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| LEVELS_IN_ORDER.contains(w))
        .fold(vec![], |mut v: Vec<String>, w| {
            if !v.iter().any(|x| x == w) {
                v.push(w.to_string());
            }
            v
        });
    (!levels.is_empty()).then_some(levels)
}

/// The accepted level nearest the wanted one; a tie goes to the deeper one.
fn closest_level(wanted: &str, levels: &[String]) -> String {
    let rank = |l: &str| LEVELS_IN_ORDER.iter().position(|x| *x == l).unwrap_or(3) as i32;
    let w = rank(wanted);
    levels
        .iter()
        .filter(|l| rank(l) > 0) // never turn thinking off by accident
        .min_by_key(|l| ((rank(l) - w).abs(), -rank(l)))
        .or_else(|| levels.first())
        .cloned()
        .unwrap_or_else(|| wanted.to_string())
}

pub struct StreamRequest<'a> {
    pub base_url: &'a str,
    /// llama-server's `--api-key`; empty when it has none.
    pub api_key: &'a str,
    pub model: &'a str,
    pub messages: &'a [ChatMessage],
    pub temperature: Option<f32>,
    pub effort: Effort,
    /// Another OpenAI-compatible API, not llama.cpp: leave out llama.cpp's
    /// own fields, which strict APIs refuse.
    pub plain: bool,
    pub headers: &'a [(String, String)],
    /// The longest reply to ask for; None leaves it to the API.
    pub max_tokens: Option<i64>,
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
    });
    if !req.plain {
        // Lets llama-server reuse the cached start of the conversation.
        body["cache_prompt"] = json!(true);
    }
    if !req.model.is_empty() {
        body["model"] = json!(req.model);
    }
    if let Some(t) = req.temperature {
        body["temperature"] = json!(t);
    }
    if let Some(n) = req.max_tokens {
        body["max_tokens"] = json!(n);
    }
    // llama-server hands chat_template_kwargs to the model's template: Qwen
    // reads enable_thinking; templates that know reasoning_effort use that.
    match req.effort {
        Effort::Auto => {}
        // Other APIs: thinking levels go in the standard field; "off" has no
        // standard spelling, so it's left to the model.
        Effort::Off if req.plain => {}
        e if req.plain => {
            let wanted = match e { Effort::Low => "low", Effort::High => "high", _ => "medium" };
            body["reasoning_effort"] = json!(known_level(req.model, wanted));
        }
        Effort::Off => body["chat_template_kwargs"] = json!({ "enable_thinking": false }),
        e => {
            let wanted = match e { Effort::Low => "low", Effort::High => "high", _ => "medium" };
            body["chat_template_kwargs"] = json!({});
            set_level(&mut body, &known_level(req.model, wanted));
        }
    }
    let mut level_fixed = false;

    // The first message after a quiet spell often meets a model that is
    // loading, waking from sleep or restarting, or a connection the server
    // already closed. Keep trying for a while before giving up.
    let started = std::time::Instant::now();
    let mut attempt = 0u32;
    let mut told = false;
    let resp = 'request: loop {
    let resp = loop {
        attempt += 1;
        let sent = with_headers(with_key(http.post(chat_url(req.base_url, req.plain)), req.api_key), req.headers).json(&body).send().await;
        // Another API asking Quill to slow down for a moment: wait as asked
        // and try again (twice at most). A long wait means a used-up
        // allowance, which waiting won't fix.
        if let Ok(r) = &sent {
            if req.plain && r.status() == reqwest::StatusCode::TOO_MANY_REQUESTS && attempt <= 2 {
                if let Some(wait) = rate_wait(r.headers().get("retry-after").and_then(|v| v.to_str().ok()), attempt) {
                    tracing::info!(attempt, ?wait, "model: the API asked to slow down; trying again");
                    if tx.is_closed() {
                        return Ok(());
                    }
                    tokio::time::sleep(wait).await;
                    continue;
                }
            }
        }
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
                            AppError::Upstream(upstream_message(status, &text, req.plain))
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
        // The model's template takes other thinking levels than the one
        // sent: remember the ones it names, and ask again once with the
        // closest of them.
        if !level_fixed {
            if let (Some(sent), Some(mut levels)) = (body["reasoning_effort"].as_str().map(str::to_string), accepted_levels(&text)) {
                levels.retain(|l| *l != sent); // in case the refused one is named too
                let level = closest_level(&sent, &levels);
                if level != sent {
                    tracing::info!("model: reasoning effort {sent} isn't supported, using {level}");
                    LEVELS.lock().unwrap_or_else(|p| p.into_inner()).insert(req.model.to_string(), levels);
                    set_level(&mut body, &level);
                    level_fixed = true;
                    attempt = 0;
                    continue 'request;
                }
            }
        }
        // Another API that doesn't take a thinking level at all: ask again
        // without one.
        if req.plain && status.is_client_error() && body.get("reasoning_effort").is_some() && text.to_lowercase().contains("reasoning") {
            if let Some(o) = body.as_object_mut() {
                o.remove("reasoning_effort");
            }
            tracing::info!("model: this API doesn't take a reasoning effort; asking without one");
            attempt = 0;
            continue 'request;
        }
        tracing::warn!("model returned {status}: {text}");
        return Err(AppError::Upstream(upstream_message(status.as_u16(), &text, req.plain)));
    }
    break resp;
    };

    let mut stream = resp.bytes_stream();
    let mut buf = BytesMut::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| AppError::Upstream("The model stopped part-way through.".into()))?;
        buf.extend_from_slice(&chunk);
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line = buf.split_to(pos + 1);
            let line = std::str::from_utf8(&line).unwrap_or("").trim();
            if line.contains("\"timings\"") {
                note_timings(line);
            }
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

/// How long to wait before asking again after a 429, if it's worth it: what
/// Retry-After says when that's 20 seconds or less, else 2 seconds the first
/// time it doesn't say.
fn rate_wait(retry_after: Option<&str>, attempt: u32) -> Option<Duration> {
    match retry_after.map(|v| v.trim().parse::<f64>()) {
        Some(Ok(secs)) if (0.0..=20.0).contains(&secs) => Some(Duration::from_secs_f64(secs.max(0.5))),
        Some(_) => None,
        None => (attempt == 1).then(|| Duration::from_secs(2)),
    }
}

/// Words APIs use when an allowance or balance is used up, not just busy.
fn used_up(body: &str) -> bool {
    let b = body.to_lowercase();
    ["quota", "usage limit", "limit reached", "limit exceeded", "allowance", "insufficient", "credit", "balance", "billing", "subscription", "exceeded your"]
        .iter()
        .any(|w| b.contains(w))
}

/// A message people can act on. `plain`: another API (OpenCode, OpenRouter...),
/// not the home server, so the advice differs.
fn upstream_message(status: u16, body: &str, plain: bool) -> String {
    if plain {
        let lower = body.to_lowercase();
        let why = server_reason(body).map(|w| format!(" It said: {w}")).unwrap_or_default();
        return if lower.contains("context") && (lower.contains("exceed") || lower.contains("too long") || lower.contains("maximum")) {
            "This chat is too long for this model. Start a new chat, or pick a model with more room.".into()
        } else if lower.contains("image") && (lower.contains("not supported") || lower.contains("does not support") || lower.contains("vision")) {
            "This model can't look at pictures. Pick one that can in the message box.".into()
        } else if status == 401 || (status == 403 && !used_up(body)) {
            "The API didn't accept Quill's key. An admin can fix it in Settings → Other models.".into()
        } else if status == 402 || ((status == 429 || status == 403) && used_up(body)) {
            format!("This API's allowance or credit is used up for now.{why} Pick Home server in the message box to keep chatting.")
        } else if status == 429 {
            "The API is busy and asked Quill to slow down. Try again in a minute, or pick Home server in the message box.".into()
        } else if status >= 500 {
            format!("The API is having trouble right now.{why} Try again soon, or pick Home server in the message box.")
        } else {
            format!("The API couldn't answer that.{why}")
        };
    }
    if body.contains("exceed") && body.contains("context") {
        "This chat is too long for the model's memory. Start a new chat.".into()
    } else if body.contains("image") && (body.contains("not supported") || body.contains("mmproj") || body.contains("multimodal")) {
        "The model can't look at pictures. An admin can switch to one that can in Settings → Model and server.".into()
    } else if status == 401 {
        "The model server didn't accept Quill's API key. An admin can fix it in Model settings.".into()
    } else if status == 503 {
        "The model is still loading. Try again in a moment.".into()
    } else {
        match server_reason(body) {
            Some(why) => format!("The model couldn't answer that. Its server said: {why}"),
            None => "The model couldn't answer that.".into(),
        }
    }
}

/// The model server's own short reason, from `{"error": {"message": ...}}`
/// or plain text, cut to one line.
fn server_reason(body: &str) -> Option<String> {
    let v: Option<serde_json::Value> = serde_json::from_str(body).ok();
    let text = match &v {
        Some(v) => v["error"]["message"].as_str().or(v["error"].as_str()).or(v["message"].as_str())?.to_string(),
        None => body.to_string(),
    };
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    let mut out: String = line.chars().take(160).collect();
    if line.chars().count() > 160 {
        out.push('…');
    }
    Some(out)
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

// ---------- Server stats ----------
//
// What the admin's model page shows about the machine running llama.cpp.
// Everything comes from llama-server's own HTTP API, so it is the same on
// Windows, macOS and Linux and needs nothing installed there. Each part is
// best effort: `/slots` can be turned off (`--no-slots`), `/metrics` needs
// `--metrics`, and proxies may answer none of them.

/// Speeds llama-server reported with the last finished reply.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Timings {
    /// Reading the prompt, tokens per second.
    pub prompt_tps: Option<f64>,
    /// Writing the answer, tokens per second.
    pub gen_tps: Option<f64>,
    pub prompt_n: Option<i64>,
    pub gen_n: Option<i64>,
    /// Prompt tokens reused from the cache instead of read again.
    pub cached_n: Option<i64>,
    /// Unix seconds.
    pub at: i64,
}

static LAST_TIMINGS: std::sync::Mutex<Option<Timings>> = std::sync::Mutex::new(None);

fn note_timings(line: &str) {
    let Some(data) = line.strip_prefix("data:").map(str::trim) else { return };
    let Ok(v) = serde_json::from_str::<Value>(data) else { return };
    if let Some(t) = timings_of(&v["timings"]) {
        *LAST_TIMINGS.lock().unwrap() = Some(t);
    }
}

fn timings_of(t: &Value) -> Option<Timings> {
    let gen_tps = t["predicted_per_second"].as_f64().filter(|x| x.is_finite() && *x > 0.0);
    let prompt_tps = t["prompt_per_second"].as_f64().filter(|x| x.is_finite() && *x > 0.0);
    if gen_tps.is_none() && prompt_tps.is_none() {
        return None;
    }
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    Some(Timings {
        prompt_tps,
        gen_tps,
        prompt_n: t["prompt_n"].as_i64(),
        gen_n: t["predicted_n"].as_i64(),
        cached_n: t["cache_n"].as_i64(),
        at,
    })
}

#[derive(Debug, Serialize, Default)]
pub struct ModelMeta {
    pub id: String,
    /// Size of the weights in bytes: roughly what they take in VRAM (or
    /// unified memory on a Mac) when fully offloaded, before the context.
    pub size_bytes: Option<i64>,
    pub n_params: Option<i64>,
    /// The longest context the model was trained for.
    pub n_ctx_train: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct SlotStat {
    pub id: i64,
    pub busy: bool,
    pub n_ctx: Option<i64>,
    /// Tokens written so far in the reply this slot is working on.
    pub decoded: Option<i64>,
}

#[derive(Debug, Serialize, Default, PartialEq)]
pub struct Metrics {
    pub prompt_tps: Option<f64>,
    pub gen_tps: Option<f64>,
    pub prompt_tokens_total: Option<f64>,
    pub gen_tokens_total: Option<f64>,
    pub requests_processing: Option<f64>,
    pub requests_deferred: Option<f64>,
    /// 0..1, older builds only.
    pub kv_cache_usage: Option<f64>,
    pub kv_cache_tokens: Option<f64>,
}

#[derive(Debug, Serialize, Default)]
pub struct ServerStats {
    pub reachable: bool,
    pub error: Option<String>,
    pub model: Option<ModelMeta>,
    /// llama.cpp's build, e.g. "b6123-abc1234".
    pub build: Option<String>,
    pub ctx_per_slot: Option<i64>,
    /// Whether the loaded model can look at pictures (None: not known).
    pub vision: Option<bool>,
    /// None when the server doesn't share them (`--no-slots`, or a proxy).
    pub slots: Option<Vec<SlotStat>>,
    /// None unless llama-server runs with `--metrics`.
    pub metrics: Option<Metrics>,
    pub last_reply: Option<Timings>,
}

pub async fn server_stats(http: &reqwest::Client, base_url: &str, api_key: &str) -> ServerStats {
    let b = base(base_url);
    let get = |path: &str| {
        with_key(http.get(format!("{b}{path}")), api_key).timeout(Duration::from_secs(4)).send()
    };
    let (models, props, slots, metrics) = tokio::join!(get("/v1/models"), get("/props"), get("/slots"), get("/metrics"));
    let mut out = ServerStats { last_reply: LAST_TIMINGS.lock().unwrap().clone(), ..Default::default() };
    match models {
        Ok(r) if r.status().is_success() => {
            out.reachable = true;
            if let Ok(v) = r.json::<Value>().await {
                out.model = model_meta(&v);
            }
        }
        Ok(r) if r.status() == reqwest::StatusCode::UNAUTHORIZED => {
            out.error = Some("The model server didn't accept Quill's API key.".into());
            return out;
        }
        Ok(r) => {
            out.error = Some(format!("The model server answered with {}.", r.status()));
            return out;
        }
        Err(_) => {
            out.error = Some("Can't reach the model server.".into());
            return out;
        }
    }
    if let Ok(r) = props {
        if r.status().is_success() {
            if let Ok(v) = r.json::<Value>().await {
                out.ctx_per_slot = n_ctx_in_props(&v);
                out.vision = vision_in_props(&v);
                out.build = v["build_info"].as_str().filter(|s| !s.is_empty()).map(String::from);
            }
        }
    }
    if let Ok(r) = slots {
        if r.status().is_success() {
            if let Ok(v) = r.json::<Value>().await {
                out.slots = slots_of(&v);
            }
        }
    }
    if let Ok(r) = metrics {
        if r.status().is_success() {
            if let Ok(t) = r.text().await {
                out.metrics = parse_metrics(&t);
            }
        }
    }
    out
}

fn model_meta(v: &Value) -> Option<ModelMeta> {
    v["data"].get(0).map(one_meta)
}

fn one_meta(m: &Value) -> ModelMeta {
    let meta = &m["meta"];
    ModelMeta {
        id: m["id"].as_str().unwrap_or_default().to_string(),
        size_bytes: positive(&meta["size"]),
        n_params: positive(&meta["n_params"]),
        n_ctx_train: positive(&meta["n_ctx_train"]),
    }
}

/// Every model the server lists. llama-swap and llama.cpp's router list
/// several; a plain llama-server lists the one it loaded.
pub async fn list_models(http: &reqwest::Client, base_url: &str, api_key: &str) -> Vec<ModelMeta> {
    let url = format!("{}/v1/models", base(base_url));
    let Ok(r) = with_key(http.get(url), api_key).timeout(Duration::from_secs(5)).send().await else { return vec![] };
    let Ok(v) = r.json::<Value>().await else { return vec![] };
    v["data"].as_array().map(|a| a.iter().map(one_meta).collect()).unwrap_or_default()
}

fn slots_of(v: &Value) -> Option<Vec<SlotStat>> {
    let a = v.as_array()?;
    Some(
        a.iter()
            .enumerate()
            .map(|(i, s)| SlotStat {
                id: s["id"].as_i64().unwrap_or(i as i64),
                // Newer builds say is_processing; older ones state (0 idle, 1 busy).
                busy: s["is_processing"].as_bool().unwrap_or_else(|| s["state"].as_i64().unwrap_or(0) != 0),
                n_ctx: positive(&s["n_ctx"]),
                decoded: s["next_token"]["n_decoded"].as_i64().or_else(|| s["n_decoded"].as_i64()),
            })
            .collect(),
    )
}

/// Reads llama-server's Prometheus text (`llamacpp:name value`).
pub fn parse_metrics(text: &str) -> Option<Metrics> {
    let mut m = Metrics::default();
    let mut any = false;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut parts = line.split_whitespace();
        let (Some(name), Some(val)) = (parts.next(), parts.next()) else { continue };
        let Some(name) = name.strip_prefix("llamacpp:") else { continue };
        let name = name.split('{').next().unwrap_or(name);
        let Ok(x) = val.parse::<f64>() else { continue };
        if !x.is_finite() {
            continue;
        }
        let slot = match name {
            "prompt_tokens_seconds" => &mut m.prompt_tps,
            "predicted_tokens_seconds" => &mut m.gen_tps,
            "prompt_tokens_total" => &mut m.prompt_tokens_total,
            "tokens_predicted_total" => &mut m.gen_tokens_total,
            "requests_processing" => &mut m.requests_processing,
            "requests_deferred" => &mut m.requests_deferred,
            "kv_cache_usage_ratio" => &mut m.kv_cache_usage,
            "kv_cache_tokens" => &mut m.kv_cache_tokens,
            _ => continue,
        };
        *slot = Some(x);
        any = true;
    }
    any.then_some(m)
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
    if let Some(sp) = spend_of(&v) {
        out.push(Delta::Usage(sp));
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
    fn reads_llama_server_metrics() {
        let text = "# HELP llamacpp:prompt_tokens_total Number of prompt tokens processed.\n\
                    # TYPE llamacpp:prompt_tokens_total counter\n\
                    llamacpp:prompt_tokens_total 1200\n\
                    llamacpp:predicted_tokens_seconds 42.5\n\
                    llamacpp:requests_processing 1\n\
                    llamacpp:kv_cache_usage_ratio 0.25\n\
                    other_metric 3\n";
        let m = parse_metrics(text).unwrap();
        assert_eq!(m.prompt_tokens_total, Some(1200.0));
        assert_eq!(m.gen_tps, Some(42.5));
        assert_eq!(m.requests_processing, Some(1.0));
        assert_eq!(m.kv_cache_usage, Some(0.25));
        assert_eq!(m.prompt_tps, None);
        assert_eq!(parse_metrics("not metrics"), None);
    }

    #[test]
    fn reads_slots_and_model_meta_from_old_and_new_builds() {
        let s = slots_of(&json!([
            {"id": 0, "n_ctx": 8192, "is_processing": true, "next_token": {"n_decoded": 57}},
            {"id": 1, "n_ctx": 8192, "state": 0}
        ])).unwrap();
        assert!(s[0].busy && !s[1].busy);
        assert_eq!(s[0].decoded, Some(57));
        let m = model_meta(&json!({"data": [{"id": "qwen", "meta": {"size": 19_000_000_000i64, "n_params": 32_000_000_000i64, "n_ctx_train": 40960}}]})).unwrap();
        assert_eq!((m.size_bytes, m.n_ctx_train), (Some(19_000_000_000), Some(40960)));
        let t = timings_of(&json!({"prompt_n": 10, "prompt_per_second": 900.0, "predicted_n": 50, "predicted_per_second": 38.2, "cache_n": 4})).unwrap();
        assert_eq!((t.gen_tps, t.cached_n), (Some(38.2), Some(4)));
        assert!(timings_of(&json!({})).is_none());
    }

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
    fn pictures_go_as_image_parts() {
        let plain = ChatMessage::new("user", "hi");
        assert_eq!(serde_json::to_value(&plain).unwrap(), json!({"role": "user", "content": "hi"}));
        let mut m = ChatMessage::new("user", "What's this?");
        m.images.push(Image { url: "data:image/jpeg;base64,AAAA".into(), tokens: 256 });
        assert_eq!(
            serde_json::to_value(&m).unwrap(),
            json!({"role": "user", "content": [
                {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,AAAA"}},
                {"type": "text", "text": "What's this?"}
            ]})
        );
        assert_eq!(m.image_tokens(), 256);
        assert_eq!(vision_in_props(&json!({"modalities": {"vision": true, "audio": false}})), Some(true));
        assert_eq!(vision_in_props(&json!({"n_ctx": 4096})), None);
        assert!(upstream_message(500, "image input is not supported - hint: you may need to provide the mmproj", false).contains("pictures"));
    }

    #[test]
    fn picks_a_thinking_level_the_template_takes() {
        let err = r#"{"error":{"code":500,"message":"reasoning_effort 'medium' is not supported by this chat template. Supported: low, high, xhigh","type":"server_error"}}"#;
        let levels = accepted_levels(err).unwrap();
        assert_eq!(levels, ["low", "high", "xhigh"]);
        assert_eq!(closest_level("medium", &levels), "high");
        assert_eq!(closest_level("low", &levels), "low");
        assert_eq!(closest_level("high", &levels), "high");
        let said = "reasoning effort medium is not supported by the chat template, supported are low, high and xhigh";
        assert_eq!(accepted_levels(said).unwrap(), ["low", "high", "xhigh"]);
        assert_eq!(accepted_levels("Conversation roles must alternate"), None);
        assert_eq!(closest_level("medium", &["none".into(), "low".into()]), "low");
    }

    #[test]
    fn other_errors_pass_on_the_servers_reason() {
        let body = r#"{"error":{"code":500,"message":"Conversation roles must alternate user/assistant/user/assistant/...","type":"server_error"}}"#;
        assert_eq!(
            upstream_message(500, body, false),
            "The model couldn't answer that. Its server said: Conversation roles must alternate user/assistant/user/assistant/..."
        );
        assert_eq!(upstream_message(500, "", false), "The model couldn't answer that.");
        assert!(upstream_message(400, &"x".repeat(500), false).ends_with('…'));
    }

    #[test]
    fn api_errors_say_what_to_do() {
        let go = r#"{"error":{"message":"Rolling usage limit reached. Resets in 2h."}}"#;
        let m = upstream_message(429, go, true);
        assert!(m.contains("used up") && m.contains("Resets in 2h") && m.contains("Home server"));
        assert!(upstream_message(429, "slow down", true).contains("busy"));
        assert!(upstream_message(402, "", true).contains("used up"));
        assert!(upstream_message(401, "", true).contains("Other models"));
        assert!(upstream_message(400, "This model's maximum context length is 128000 tokens", true).contains("too long"));
        assert!(upstream_message(503, "", true).contains("trouble"));
        assert!(!upstream_message(503, "", true).contains("loading"), "not the home server's message");
    }

    #[test]
    fn waits_only_when_worth_it() {
        assert_eq!(rate_wait(Some("3"), 1), Some(Duration::from_secs(3)));
        assert_eq!(rate_wait(Some("7200"), 1), None, "a used-up allowance");
        assert_eq!(rate_wait(None, 1), Some(Duration::from_secs(2)));
        assert_eq!(rate_wait(None, 2), None);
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
            SseLine::Deltas(vec![Delta::Usage(Spend { prompt: 12, completion: 3, ..Default::default() })])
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
    let ep = Endpoint { base_url: base_url.into(), api_key: api_key.into(), model: model.into(), ..Default::default() };
    Ok(complete_at(http, ep, messages, max_chars).await?.0)
}

/// The same, from any API, with what it used when the API says.
pub async fn complete_at(http: &reqwest::Client, ep: Endpoint, messages: Vec<ChatMessage>, max_chars: usize) -> Result<(String, Option<Spend>), AppError> {
    let (tx, mut rx) = mpsc::channel::<Delta>(256);
    let http = http.clone();
    let task = tokio::spawn(async move {
        stream_chat(&http, StreamRequest { base_url: &ep.base_url, api_key: &ep.api_key, model: &ep.model, messages: &messages, temperature: Some(0.2), effort: Effort::Off, plain: ep.plain, headers: &ep.headers, max_tokens: ep.max_tokens }, &tx).await
    });
    let (mut text, mut spend) = (String::new(), None);
    while let Some(d) = rx.recv().await {
        match d {
            Delta::Text(t) => {
                text.push_str(&t);
                if text.len() > max_chars {
                    break;
                }
            }
            Delta::Usage(u) => spend = Some(u),
            _ => {}
        }
    }
    drop(rx);
    task.await.map_err(anyhow::Error::from)??;
    Ok((text.trim().to_string(), spend))
}

// ---------- Tool calls (Code mode) ----------

/// One tool the model asked to use.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub args: Value,
}

/// One model turn in a tool-using conversation.
#[derive(Debug, Default)]
pub struct ToolTurn {
    pub content: String,
    pub reasoning: String,
    pub calls: Vec<ToolCall>,
    pub prompt_tokens: Option<i64>,
    pub spend: Option<Spend>,
    /// The tool calls came back written in the text, not as real tool calls:
    /// llama-server is probably running without `--jinja`.
    pub via_text: bool,
}

/// Ask the model for one step, offering `tools` (OpenAI format). Messages are
/// raw JSON so assistant tool calls and tool results can go back in.
///
/// llama-server needs `--jinja` for real tool calls. Without it, Qwen models
/// often write `<tool_call>{...}</tool_call>` in the text instead, so that is
/// understood too.
pub async fn chat_tools(http: &reqwest::Client, ep: &Endpoint, messages: &[Value], tools: &Value) -> Result<ToolTurn, AppError> {
    let (base_url, api_key, model) = (ep.base_url.as_str(), ep.api_key.as_str(), ep.model.as_str());
    let mut body = json!({
        "messages": messages,
        "tools": tools,
        "stream": false,
        "temperature": 0.2,
        "parallel_tool_calls": false,
    });
    if let Some(n) = ep.max_tokens {
        body["max_tokens"] = json!(n);
    }
    if !ep.plain {
        body["cache_prompt"] = json!(true);
    }
    if !model.is_empty() {
        body["model"] = json!(model);
    }
    let started = std::time::Instant::now();
    let mut attempt = 0u32;
    let resp = loop {
        attempt += 1;
        let sent = with_headers(with_key(http.post(chat_url(base_url, ep.plain)), api_key), &ep.headers)
            .timeout(Duration::from_secs(600))
            .json(&body)
            .send()
            .await;
        let again = match &sent {
            Ok(r) => matches!(r.status().as_u16(), 502..=504),
            Err(e) => !e.is_timeout(),
        };
        if !again || started.elapsed() > WAKE_WAIT {
            break sent.map_err(|e| {
                AppError::Upstream(if e.is_timeout() { "The model took too long on one step.".into() } else { "Can't reach the model right now.".into() })
            })?;
        }
        tokio::time::sleep(Duration::from_secs(u64::from(attempt.min(5)))).await;
    };
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        tracing::warn!("model returned {status} for a tool step: {}", text.chars().take(300).collect::<String>());
        if text.contains("tools") && (text.contains("jinja") || text.contains("not supported")) {
            return Err(AppError::Upstream("The model server can't use tools yet. Start llama-server with --jinja.".into()));
        }
        return Err(AppError::Upstream(upstream_message(status.as_u16(), &text, ep.plain)));
    }
    let v: Value = serde_json::from_str(&text).map_err(|_| AppError::Upstream("The model sent something Quill couldn't read.".into()))?;
    Ok(parse_tool_turn(&v))
}

fn parse_tool_turn(v: &Value) -> ToolTurn {
    let m = &v["choices"][0]["message"];
    let mut t = ToolTurn {
        content: m["content"].as_str().unwrap_or("").to_string(),
        reasoning: m["reasoning_content"].as_str().unwrap_or("").to_string(),
        prompt_tokens: v["usage"]["prompt_tokens"].as_i64(),
        spend: spend_of(v),
        ..Default::default()
    };
    if let Some(calls) = m["tool_calls"].as_array() {
        for (i, c) in calls.iter().enumerate() {
            let name = c["function"]["name"].as_str().unwrap_or("").to_string();
            let raw = &c["function"]["arguments"];
            let args = match raw {
                Value::String(s) => serde_json::from_str(s).unwrap_or(json!({})),
                Value::Object(_) => raw.clone(),
                _ => json!({}),
            };
            let id = c["id"].as_str().map(str::to_string).unwrap_or_else(|| format!("call_{i}"));
            if !name.is_empty() {
                t.calls.push(ToolCall { id, name, args });
            }
        }
    }
    if t.calls.is_empty() {
        let (rest, calls) = calls_in_text(&t.content);
        if !calls.is_empty() {
            t.content = rest;
            t.calls = calls;
            t.via_text = true;
        }
    }
    // Thinking that leaked into the text.
    if let Some(end) = t.content.find("</think>") {
        let (think, rest) = t.content.split_at(end);
        t.reasoning.push_str(think.trim_start_matches("<think>"));
        t.content = rest["</think>".len()..].to_string();
    }
    t.content = t.content.trim().to_string();
    t
}

/// `<tool_call>{"name": ..., "arguments": {...}}</tool_call>` written as text.
fn calls_in_text(text: &str) -> (String, Vec<ToolCall>) {
    let mut rest = String::new();
    let mut calls = vec![];
    let mut s = text;
    while let Some(a) = s.find("<tool_call>") {
        rest.push_str(&s[..a]);
        let after = &s[a + "<tool_call>".len()..];
        let Some(b) = after.find("</tool_call>") else { break };
        let inner = after[..b].trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
        if let Ok(v) = serde_json::from_str::<Value>(inner) {
            if let Some(name) = v["name"].as_str() {
                let args = match &v["arguments"] {
                    Value::String(x) => serde_json::from_str(x).unwrap_or(json!({})),
                    Value::Null => json!({}),
                    x => x.clone(),
                };
                calls.push(ToolCall { id: format!("call_{}", calls.len()), name: name.to_string(), args });
            }
        }
        s = &after[b + "</tool_call>".len()..];
    }
    if calls.is_empty() {
        return (text.to_string(), calls);
    }
    rest.push_str(s);
    (rest.trim().to_string(), calls)
}

#[cfg(test)]
mod tool_tests {
    use super::*;

    #[test]
    fn reads_native_tool_calls() {
        let v = json!({"choices":[{"message":{"content":"","tool_calls":[{"id":"a","type":"function","function":{"name":"read_file","arguments":"{\"path\":\"README.md\"}"}}]}}],"usage":{"prompt_tokens":120}});
        let t = parse_tool_turn(&v);
        assert_eq!(t.calls, vec![ToolCall { id: "a".into(), name: "read_file".into(), args: json!({"path":"README.md"}) }]);
        assert_eq!(t.prompt_tokens, Some(120));
    }

    #[test]
    fn reads_tool_calls_written_as_text() {
        let v = json!({"choices":[{"message":{"content":"<think>hmm</think>Let me look.\n<tool_call>\n{\"name\": \"list_files\", \"arguments\": {}}\n</tool_call>"}}]});
        let t = parse_tool_turn(&v);
        assert_eq!(t.calls.len(), 1);
        assert_eq!(t.calls[0].name, "list_files");
        assert_eq!(t.content, "Let me look.");
        assert_eq!(t.reasoning, "hmm");
        assert!(t.via_text);
    }
}
