//! Other model APIs, offered in chats alongside the home server: Ollama or
//! LM Studio on another computer, OpenCode, OpenRouter, or anything else that
//! speaks the OpenAI chat API.
//!
//! OpenCode and OpenRouter are known by name: Quill uses their real addresses,
//! reads each model's size, prices and thinking levels, sends OpenCode's
//! session header, and shows what they report about spending and allowances.
//!
//! Only chats use them. Background jobs (summaries, memory notes, the kids'
//! safety check) always stay on the home server.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};
use std::collections::HashMap;
use std::time::Duration;

use crate::{
    llm, secret,
    util::{new_id, now},
};

/// The room one chat gets when the API doesn't say how big its models are.
pub const DEFAULT_CTX: i64 = 32_768;

/// OpenCode's pay-as-you-go address, and its Go plan's.
pub const OPENCODE: &str = "https://opencode.ai/inference";
pub const OPENCODE_GO: &str = "https://opencode.ai/inference/go";
const OPENCODE_CONSOLE: &str = "https://opencode.ai/console/api";
pub const OPENROUTER: &str = "https://openrouter.ai/api/v1";

/// For testing against a stand-in: QUILL_OPENCODE_ORIGIN and
/// QUILL_OPENROUTER_ORIGIN replace "https://opencode.ai" and
/// "https://openrouter.ai" in the fixed addresses.
fn at(url: &str) -> String {
    for (origin, var) in [("https://opencode.ai", "QUILL_OPENCODE_ORIGIN"), ("https://openrouter.ai", "QUILL_OPENROUTER_ORIGIN")] {
        if let Some(rest) = url.strip_prefix(origin) {
            if let Ok(o) = std::env::var(var) {
                if !o.trim().is_empty() {
                    return format!("{}{rest}", o.trim().trim_end_matches('/'));
                }
            }
        }
    }
    url.to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// Anything OpenAI-compatible: Ollama, LM Studio, vLLM, a gateway...
    Openai,
    Opencode,
    Openrouter,
}

impl Kind {
    pub fn parse(s: &str) -> Kind {
        match s {
            "opencode" => Kind::Opencode,
            "openrouter" => Kind::Openrouter,
            _ => Kind::Openai,
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Openai => "openai",
            Kind::Opencode => "opencode",
            Kind::Openrouter => "openrouter",
        }
    }
}

#[derive(Debug, Clone, FromRow)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub base_url: String,
    /// Sealed.
    pub api_key: String,
    pub models: String,
    pub ctx: Option<i64>,
    #[allow(dead_code)]
    pub created_at: i64,
    pub kind: String,
    /// Sealed. OpenCode: a key that may read the workspace's usage.
    pub usage_key: String,
    pub kid_daily_tokens: Option<i64>,
    pub model_info: String,
}

/// What the API said about one model.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct ModelInfo {
    /// The API's own display name ("Claude Sonnet 5.5"), kept when an API is saved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ctx: Option<i64>,
    /// US dollars per million tokens.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_price: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_price: Option<f64>,
    /// Thinking levels the model takes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<String>,
}

/// What the app sees: never the keys.
#[derive(Debug, Serialize)]
pub struct View {
    pub id: String,
    pub name: String,
    pub kind: Kind,
    pub base_url: String,
    pub models: Vec<String>,
    pub model_info: HashMap<String, ModelInfo>,
    pub ctx: Option<i64>,
    pub has_key: bool,
    pub has_usage_key: bool,
    pub kid_daily_tokens: Option<i64>,
    /// On this network (a home computer), not out on the internet.
    pub local: bool,
    /// OpenCode: on the Go plan.
    pub go: bool,
}

impl Provider {
    pub fn kind(&self) -> Kind {
        Kind::parse(&self.kind)
    }

    pub fn models(&self) -> Vec<String> {
        serde_json::from_str(&self.models).unwrap_or_default()
    }

    pub fn info(&self) -> HashMap<String, ModelInfo> {
        serde_json::from_str(&self.model_info).unwrap_or_default()
    }

    pub fn key(&self) -> String {
        open(&self.api_key)
    }

    pub fn usage_key(&self) -> String {
        open(&self.usage_key)
    }

    pub fn is_go(&self) -> bool {
        self.kind() == Kind::Opencode && self.base_url.trim_end_matches('/').ends_with("/go")
    }

    /// Where `/chat/completions` lives.
    pub fn api_root(&self) -> String {
        api_root(self.kind(), &self.base_url)
    }

    pub fn view(&self) -> View {
        View {
            id: self.id.clone(),
            name: self.name.clone(),
            kind: self.kind(),
            base_url: self.base_url.clone(),
            models: self.models(),
            model_info: self.info(),
            ctx: self.ctx,
            has_key: !self.api_key.is_empty(),
            has_usage_key: !self.usage_key.is_empty(),
            kid_daily_tokens: self.kid_daily_tokens,
            local: self.kind() == Kind::Openai && is_local(&self.base_url),
            go: self.is_go(),
        }
    }
}

fn open(sealed: &str) -> String {
    if sealed.is_empty() { String::new() } else { secret::open(sealed).unwrap_or_default() }
}

/// OpenCode serves every text model on its OpenAI chat API under `/openai/v1`;
/// other APIs are stored at their API root already.
pub fn api_root(kind: Kind, base_url: &str) -> String {
    let b = base_url.trim_end_matches('/');
    match kind {
        Kind::Opencode => format!("{b}/openai/v1"),
        _ => b.to_string(),
    }
}

fn models_url(kind: Kind, base_url: &str) -> String {
    let b = base_url.trim_end_matches('/');
    match kind {
        Kind::Opencode => format!("{b}/v1/models"),
        _ => format!("{b}/models"),
    }
}

pub async fn list(db: &SqlitePool) -> sqlx::Result<Vec<Provider>> {
    sqlx::query_as("SELECT * FROM providers ORDER BY name COLLATE NOCASE").fetch_all(db).await
}

pub async fn get(db: &SqlitePool, id: &str) -> sqlx::Result<Option<Provider>> {
    sqlx::query_as("SELECT * FROM providers WHERE id = ?").bind(id).fetch_optional(db).await
}

/// Where a chat's replies go when it uses another API.
#[derive(Debug, Clone)]
pub struct Target {
    pub provider_id: String,
    pub name: String,
    pub endpoint: llm::Endpoint,
    pub ctx: i64,
    pub kid_daily_tokens: Option<i64>,
    pub kind: Kind,
    /// On this network (a home computer), not out on the internet.
    pub local: bool,
    /// The API's display name for the model ("DeepSeek V4"), if it gave one.
    pub model_name: Option<String>,
    /// What the API said about the model.
    pub info: ModelInfo,
}

impl Target {
    /// How the model is served, for its instructions.
    pub fn serving(&self) -> crate::prompts::Serving {
        crate::prompts::Serving::Api {
            provider: self.name.clone(),
            kind: self.kind,
            model: self.endpoint.model.clone(),
            model_name: self.model_name.clone(),
            local: self.local,
            ctx: Some(self.ctx),
            thinks: !self.info.efforts.is_empty(),
        }
    }
}

/// The room one chat gets: what you set, but never more than the model takes;
/// what the API says; or a safe default.
pub fn chat_room(set: Option<i64>, model: Option<i64>) -> i64 {
    match (set, model) {
        (Some(a), Some(b)) => a.min(b),
        (a, b) => a.or(b).unwrap_or(DEFAULT_CTX),
    }
}

/// Splits "<provider id>:<model id>". Model ids may hold ':' themselves
/// (Ollama's "llama3:8b"), so only the first one counts.
pub fn split_ref(r: &str) -> Option<(&str, &str)> {
    r.split_once(':').filter(|(p, m)| !p.is_empty() && !m.is_empty())
}

/// OpenCode routes a conversation by a stable session id (Go requires one).
pub fn session_id(chat_id: &str) -> String {
    format!("ses_{}", chat_id.replace('-', ""))
}

/// The API and model a chat's `model_ref` points at, if it still exists.
/// When the saved details don't say how big the model is (it was added by
/// hand, or the API has added sizes since), asks the API again, at most once
/// an hour per API, and keeps what it says.
pub async fn resolve(db: &SqlitePool, http: &reqwest::Client, model_ref: &str, chat_id: &str) -> Option<Target> {
    let (pid, model) = split_ref(model_ref)?;
    let mut p = get(db, pid).await.ok().flatten()?;
    if !p.models().iter().any(|m| m == model) {
        return None;
    }
    if p.info().get(model).is_none_or(|i| i.ctx.is_none()) {
        if let Some(fresh) = refresh_info(db, http, &p).await {
            p.model_info = fresh;
        }
    }
    let info = p.info().remove(model).unwrap_or_default();
    llm::remember_levels(model, &info.efforts);
    let headers = match p.kind() {
        Kind::Opencode => vec![("x-opencode-session".to_string(), session_id(chat_id))],
        Kind::Openrouter => vec![("X-Title".to_string(), "Quill".to_string())],
        Kind::Openai => vec![],
    };
    Some(Target {
        provider_id: p.id.clone(),
        name: p.name.clone(),
        endpoint: llm::Endpoint { base_url: p.api_root(), api_key: p.key(), model: model.to_string(), plain: true, headers },
        ctx: chat_room(p.ctx, info.ctx),
        kid_daily_tokens: p.kid_daily_tokens,
        kind: p.kind(),
        local: p.kind() == Kind::Openai && is_local(&p.base_url),
        model_name: info.name.clone(),
        info,
    })
}

/// When each API's model details were last asked for.
static REFRESHED: std::sync::LazyLock<std::sync::Mutex<HashMap<String, std::time::Instant>>> = std::sync::LazyLock::new(Default::default);

/// Asks the API for its models again and saves what it says about the ones
/// this API offers. Returns the new details, or None when it wasn't asked
/// (asked within the hour) or couldn't answer.
async fn refresh_info(db: &SqlitePool, http: &reqwest::Client, p: &Provider) -> Option<String> {
    {
        let mut seen = REFRESHED.lock().unwrap_or_else(|e| e.into_inner());
        if seen.get(&p.id).is_some_and(|at| at.elapsed() < Duration::from_secs(3600)) {
            return None;
        }
        seen.insert(p.id.clone(), std::time::Instant::now());
    }
    let list = fetch_models(http, p.kind(), &p.base_url, &p.key()).await.ok()?;
    let fresh = merge_info(&p.model_info, &p.models(), list);
    if fresh != p.model_info {
        let _ = sqlx::query("UPDATE providers SET model_info = ? WHERE id = ?").bind(&fresh).bind(&p.id).execute(db).await;
        tracing::info!(provider = %p.name, "providers: refreshed model details");
    }
    Some(fresh)
}

/// Folds a fresh models list into the saved details, keeping only offered
/// models and what was known before for any the API no longer describes.
pub fn merge_info(old: &str, offered: &[String], list: Vec<Offered>) -> String {
    let mut known: HashMap<String, ModelInfo> = serde_json::from_str(old).unwrap_or_default();
    for o in list {
        known.insert(o.id, ModelInfo { name: o.name, ..o.info });
    }
    known.retain(|k, _| offered.contains(k));
    serde_json::to_string(&known).unwrap_or_else(|_| "{}".into())
}

/// Tidies an address: no trailing slash, `http://` when none is given, and
/// `/v1` when it's a bare host (most APIs live there). OpenCode and
/// OpenRouter have fixed addresses.
pub fn clean_url(kind: Kind, url: &str) -> Result<String, String> {
    match kind {
        Kind::Opencode => {
            let u = url.trim().trim_end_matches('/');
            return Ok(at(if u.ends_with("/go") { OPENCODE_GO } else { OPENCODE }));
        }
        Kind::Openrouter => return Ok(at(OPENROUTER)),
        Kind::Openai => {}
    }
    let url = url.trim().trim_end_matches('/');
    if url.is_empty() {
        return Err("Add the API's address.".into());
    }
    let url = if url.contains("://") { url.to_string() } else { format!("http://{url}") };
    let parsed = reqwest::Url::parse(&url).map_err(|_| "That address doesn't look right.".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("The address should start with http:// or https://".into());
    }
    let url = url.trim_end_matches("/chat/completions").trim_end_matches('/').to_string();
    Ok(if parsed.path().trim_matches('/').is_empty() { format!("{url}/v1") } else { url })
}

/// Is the API on this network? Cloud APIs see what's sent to them, so the app
/// says so next to them.
pub fn is_local(url: &str) -> bool {
    let Ok(u) = reqwest::Url::parse(url) else { return false };
    let Some(host) = u.host_str() else { return false };
    let host = host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
        Ok(std::net::IpAddr::V6(ip)) => ip.is_loopback() || (ip.segments()[0] & 0xfe00) == 0xfc00,
        Err(_) => host == "localhost" || !host.contains('.') || [".local", ".lan", ".home", ".internal", ".home.arpa", ".localhost"].iter().any(|s| host.ends_with(s)),
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct Offered {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(flatten)]
    pub info: ModelInfo,
}

/// The chat models an API offers, from its models list.
pub async fn fetch_models(http: &reqwest::Client, kind: Kind, base_url: &str, api_key: &str) -> Result<Vec<Offered>, String> {
    let r = llm::with_key(http.get(models_url(kind, base_url)), api_key)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| if e.is_timeout() { "The API took too long to answer.".to_string() } else { "Can't reach that address.".to_string() })?;
    let status = r.status();
    if status == 401 || status == 403 {
        return Err("The API didn't accept the key.".into());
    }
    if !status.is_success() {
        return Err(format!("The API answered {}. Check the address.", status.as_u16()));
    }
    let v: Value = r.json().await.map_err(|_| "That address didn't answer like a model API.".to_string())?;
    Ok(parse_models(&v))
}

fn parse_models(v: &Value) -> Vec<Offered> {
    let list = v["data"].as_array().or(v["models"].as_array()).cloned().unwrap_or_default();
    let mut out: Vec<Offered> = list
        .iter()
        // OpenCode also lists image, speech and embedding models.
        .filter(|m| m["type"].as_str().is_none_or(|t| t == "chat"))
        .filter_map(|m| {
            let id = m["id"].as_str().or(m["name"].as_str())?.to_string();
            let ctx = m["limit"]["context"]
                .as_i64()
                .or_else(|| ["context_length", "context_window", "max_context_length"].iter().find_map(|k| m[*k].as_i64()))
                .filter(|n| *n > 0);
            // OpenCode: dollars per million tokens. OpenRouter: dollars per token, as text.
            let per_m = |v: &Value| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()));
            let (input_price, output_price) = if m["cost"]["text"].is_object() {
                (per_m(&m["cost"]["text"]["input"]["price"]), per_m(&m["cost"]["text"]["output"]["price"]))
            } else if m["pricing"].is_object() {
                (per_m(&m["pricing"]["prompt"]).map(|p| p * 1e6), per_m(&m["pricing"]["completion"]).map(|p| p * 1e6))
            } else {
                (None, None)
            };
            let efforts = m["capabilities"]["reasoning"]["effort"]
                .as_array()
                .map(|a| a.iter().filter_map(|e| e.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            let name = m["name"].as_str().filter(|n| *n != id).map(str::to_string);
            Some(Offered { id, name, info: ModelInfo { name: None, ctx, input_price, output_price, efforts } })
        })
        .collect();
    out.sort_by_key(|a| a.id.to_lowercase());
    out.dedup_by(|a, b| a.id == b.id);
    out
}

// ---------- what Quill counts ----------

/// Record one reply from another API.
pub async fn record(db: &SqlitePool, t: &Target, user_id: &str, chat_id: &str, sp: &llm::Spend) {
    let day = crate::limits::local_day(db, 0).await;
    let _ = sqlx::query(
        "INSERT INTO api_usage (id, provider_id, user_id, chat_id, model, day, input_tokens, output_tokens, cost_usd, list_cost_usd, billing, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(new_id())
    .bind(&t.provider_id)
    .bind(user_id)
    .bind(chat_id)
    .bind(&t.endpoint.model)
    .bind(day)
    .bind(sp.prompt)
    .bind(sp.completion)
    .bind(sp.cost)
    .bind(sp.list_cost.or(sp.cost))
    .bind(&sp.billing)
    .bind(now())
    .execute(db)
    .await;
}

/// Tokens a person has used on an API today.
pub async fn used_today(db: &SqlitePool, provider_id: &str, user_id: &str) -> i64 {
    let day = crate::limits::local_day(db, 0).await;
    sqlx::query_scalar("SELECT COALESCE(SUM(input_tokens + output_tokens), 0) FROM api_usage WHERE provider_id = ? AND user_id = ? AND day = ?")
        .bind(provider_id)
        .bind(user_id)
        .bind(day)
        .fetch_one(db)
        .await
        .unwrap_or(0)
}

/// One person's use of one API today: replies, tokens and what it cost.
pub async fn mine_today(db: &SqlitePool, provider_id: &str, user_id: &str) -> (i64, i64, f64, f64) {
    let day = crate::limits::local_day(db, 0).await;
    sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(input_tokens + output_tokens), 0), COALESCE(SUM(cost_usd), 0.0), COALESCE(SUM(list_cost_usd), 0.0) \
         FROM api_usage WHERE provider_id = ? AND user_id = ? AND day = ?",
    )
    .bind(provider_id)
    .bind(user_id)
    .bind(day)
    .fetch_one(db)
    .await
    .unwrap_or((0, 0, 0.0, 0.0))
}

/// OpenCode Go's allowance, asked for at most once a minute per API so the
/// chat window can show it without calling OpenCode on every reply.
static GO_CACHE: std::sync::LazyLock<std::sync::Mutex<HashMap<String, (std::time::Instant, Value)>>> =
    std::sync::LazyLock::new(Default::default);

pub async fn go_allowance_cached(http: &reqwest::Client, p: &Provider) -> Value {
    if let Some((at, v)) = GO_CACHE.lock().unwrap().get(&p.id) {
        if at.elapsed() < Duration::from_secs(60) {
            return v.clone();
        }
    }
    let v = opencode_go_usage(http, &p.key()).await;
    GO_CACHE.lock().unwrap().insert(p.id.clone(), (std::time::Instant::now(), v.clone()));
    v
}

#[derive(Debug, Serialize, FromRow)]
pub struct UsageRow {
    pub provider_id: String,
    pub user_id: String,
    pub display_name: Option<String>,
    pub replies: i64,
    pub tokens: i64,
    pub cost_usd: Option<f64>,
    pub list_cost_usd: Option<f64>,
}

/// Quill's own count since `days_ago` days back (0 = today), per API and person.
pub async fn usage_since(db: &SqlitePool, days_ago: i64) -> sqlx::Result<Vec<UsageRow>> {
    let from = crate::limits::local_day(db, days_ago).await;
    sqlx::query_as(
        "SELECT a.provider_id, a.user_id, u.display_name, COUNT(*) AS replies, \
                SUM(a.input_tokens + a.output_tokens) AS tokens, SUM(a.cost_usd) AS cost_usd, SUM(a.list_cost_usd) AS list_cost_usd \
         FROM api_usage a LEFT JOIN users u ON u.id = a.user_id \
         WHERE a.day >= ? GROUP BY a.provider_id, a.user_id ORDER BY tokens DESC",
    )
    .bind(from)
    .fetch_all(db)
    .await
}

// ---------- what the API reports ----------

/// Live numbers from the API itself, when it has any.
pub async fn live(http: &reqwest::Client, p: &Provider) -> Value {
    match p.kind() {
        Kind::Opencode => {
            let mut out = json!({ "kind": "opencode", "go": p.is_go() });
            if p.is_go() {
                out["allowance"] = opencode_go_usage(http, &p.key()).await;
            }
            let key = p.usage_key();
            if !key.is_empty() {
                out["workspace"] = opencode_workspace(http, &key).await;
            }
            out
        }
        Kind::Openrouter => json!({ "kind": "openrouter", "key": openrouter_key(http, &p.key()).await }),
        Kind::Openai => json!({ "kind": "openai" }),
    }
}

async fn get_json(http: &reqwest::Client, url: &str, key: &str) -> Result<Value, String> {
    let r = llm::with_key(http.get(url), key).timeout(Duration::from_secs(15)).send().await.map_err(|_| "Can't reach the API.".to_string())?;
    let status = r.status().as_u16();
    let text = r.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(api_error(status, &text));
    }
    serde_json::from_str(&text).map_err(|_| "The API sent something Quill couldn't read.".to_string())
}

fn api_error(status: u16, body: &str) -> String {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let msg = v["error"]["message"].as_str().or(v["error"].as_str()).unwrap_or("");
    match status {
        401 => "The API didn't accept the key.".into(),
        403 if msg.is_empty() => "That key isn't allowed to read this.".into(),
        429 => "The API asked Quill to slow down. Try again in a minute.".into(),
        _ if !msg.is_empty() => msg.chars().take(200).collect(),
        _ => format!("The API answered {status}."),
    }
}

/// OpenCode Go: how much of the 5-hour, weekly and monthly allowance is used.
async fn opencode_go_usage(http: &reqwest::Client, key: &str) -> Value {
    match get_json(http, &format!("{}/v1/usage", at(OPENCODE_GO)), key).await {
        Ok(v) => {
            let meter = |k: &str| {
                let m = &v["usage"][k];
                json!({ "percent": m["percent"].as_i64(), "status": m["status"].as_str(), "resets_at": m["resetsAt"].as_str() })
            };
            json!({ "ok": true, "rolling": meter("rolling"), "weekly": meter("weekly"), "monthly": meter("monthly") })
        }
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

/// OpenCode: the workspace's spending over the last 30 days, from its usage
/// export (needs a key with Usage > Read).
async fn opencode_workspace(http: &reqwest::Client, key: &str) -> Value {
    let r = match llm::with_key(http.get(format!("{}/v2/usage/export?range=30d", at(OPENCODE_CONSOLE))), key).timeout(Duration::from_secs(20)).send().await {
        Ok(r) => r,
        Err(_) => return json!({ "ok": false, "error": "Can't reach OpenCode." }),
    };
    let status = r.status().as_u16();
    let text = r.text().await.unwrap_or_default();
    if status == 403 {
        return json!({ "ok": false, "error": "That key can't read usage. Give it Usage > Read, or use an owner's or admin's key." });
    }
    if status == 503 {
        return json!({ "ok": false, "error": "OpenCode is still adding up today's usage. Try again in a minute." });
    }
    if !(200..300).contains(&status) {
        return json!({ "ok": false, "error": api_error(status, &text) });
    }
    let rows = parse_usage_csv(&text);
    let today = utc_day(0);
    let week = utc_day(6);
    let sum = |from: &str| rows.iter().filter(|r| r.day.as_str() >= from).map(|r| r.cost_usd).sum::<f64>();
    let mut by_person: HashMap<String, f64> = HashMap::new();
    let mut by_model: HashMap<String, f64> = HashMap::new();
    for r in &rows {
        *by_person.entry(if r.user_name.is_empty() { r.user_id.clone() } else { r.user_name.clone() }).or_default() += r.cost_usd;
        *by_model.entry(r.model.clone()).or_default() += r.cost_usd;
    }
    let top = |m: HashMap<String, f64>| {
        let mut v: Vec<(String, f64)> = m.into_iter().collect();
        v.sort_by(|a, b| b.1.total_cmp(&a.1));
        v.into_iter().take(8).map(|(name, cost)| json!({ "name": name, "cost_usd": cost })).collect::<Vec<_>>()
    };
    json!({
        "ok": true,
        "today_usd": sum(&today),
        "week_usd": sum(&week),
        "month_usd": sum(""),
        "requests": rows.iter().map(|r| r.requests).sum::<i64>(),
        "by_person": top(by_person),
        "by_model": top(by_model),
    })
}

#[derive(Debug, PartialEq)]
struct ExportRow {
    day: String,
    user_id: String,
    user_name: String,
    model: String,
    requests: i64,
    cost_usd: f64,
}

/// OpenCode's usage export: a header line, then one row per day, person and
/// model. Columns are found by name, so new ones don't break it.
fn parse_usage_csv(text: &str) -> Vec<ExportRow> {
    let mut lines = text.lines().map(|l| l.trim_end_matches('\r')).filter(|l| !l.is_empty());
    let Some(head) = lines.next() else { return vec![] };
    let cols: Vec<&str> = head.split(',').collect();
    let at = |name: &str| cols.iter().position(|c| *c == name);
    let (Some(day), Some(uid), Some(model), Some(cost)) = (at("day"), at("user_id"), at("model"), at("cost_usd")) else { return vec![] };
    let (uname, reqs) = (at("user_name"), at("requests"));
    lines
        .filter_map(|l| {
            let f = split_csv(l);
            let get = |i: usize| f.get(i).map(|s| s.trim_start_matches('\'').to_string()).unwrap_or_default();
            Some(ExportRow {
                day: get(day),
                user_id: get(uid),
                user_name: uname.map(get).unwrap_or_default(),
                model: get(model),
                requests: reqs.and_then(|i| get(i).parse().ok()).unwrap_or(0),
                cost_usd: get(cost).parse().ok()?,
            })
        })
        .collect()
}

/// One CSV line, with quoted fields.
fn split_csv(line: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                cur.push('"');
                chars.next();
            }
            '"' => quoted = !quoted,
            ',' if !quoted => out.push(std::mem::take(&mut cur)),
            c => cur.push(c),
        }
    }
    out.push(cur);
    out
}

/// OpenCode's export counts UTC days.
fn utc_day(days_ago: i64) -> String {
    let t = jiff::Timestamp::from_second(now() - days_ago * 86_400).unwrap_or_else(|_| jiff::Timestamp::now());
    t.to_zoned(jiff::tz::TimeZone::UTC).date().to_string()
}

/// OpenRouter: what this key has spent, and its limit.
async fn openrouter_key(http: &reqwest::Client, key: &str) -> Value {
    match get_json(http, &format!("{}/key", at(OPENROUTER)), key).await {
        Ok(v) => {
            let d = &v["data"];
            json!({
                "ok": true,
                "usage_usd": d["usage"].as_f64(),
                "today_usd": d["usage_daily"].as_f64(),
                "week_usd": d["usage_weekly"].as_f64(),
                "month_usd": d["usage_monthly"].as_f64(),
                "limit_usd": d["limit"].as_f64(),
                "remaining_usd": d["limit_remaining"].as_f64(),
                "free_tier": d["is_free_tier"].as_bool(),
            })
        }
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_addresses() {
        assert_eq!(clean_url(Kind::Openai, "192.168.1.20:11434").unwrap(), "http://192.168.1.20:11434/v1");
        assert_eq!(clean_url(Kind::Openai, "https://openrouter.ai/api/v1/chat/completions").unwrap(), "https://openrouter.ai/api/v1");
        assert_eq!(clean_url(Kind::Openai, "http://localhost:1234").unwrap(), "http://localhost:1234/v1");
        assert!(clean_url(Kind::Openai, "").is_err());
        assert!(clean_url(Kind::Openai, "ftp://x.com").is_err());
        assert_eq!(clean_url(Kind::Opencode, "").unwrap(), OPENCODE);
        assert_eq!(clean_url(Kind::Opencode, "https://opencode.ai/inference/go/").unwrap(), OPENCODE_GO);
        assert_eq!(clean_url(Kind::Openrouter, "whatever").unwrap(), OPENROUTER);
    }

    #[test]
    fn opencode_chats_go_to_its_openai_api() {
        assert_eq!(api_root(Kind::Opencode, OPENCODE), "https://opencode.ai/inference/openai/v1");
        assert_eq!(api_root(Kind::Opencode, OPENCODE_GO), "https://opencode.ai/inference/go/openai/v1");
        assert_eq!(models_url(Kind::Opencode, OPENCODE_GO), "https://opencode.ai/inference/go/v1/models");
        assert_eq!(models_url(Kind::Openrouter, OPENROUTER), "https://openrouter.ai/api/v1/models");
        assert_eq!(session_id("01a2-77ff"), "ses_01a277ff");
    }

    #[test]
    fn knows_home_from_cloud() {
        assert!(is_local("http://192.168.1.20:11434/v1"));
        assert!(is_local("http://localhost:1234/v1"));
        assert!(is_local("http://gpu-box:8080/v1"));
        assert!(is_local("http://studio.local:1234/v1"));
        assert!(!is_local(OPENCODE));
        assert!(!is_local("https://8.8.8.8/v1"));
    }

    #[test]
    fn chat_room_never_beats_the_model() {
        assert_eq!(chat_room(None, Some(1_000_000)), 1_000_000);
        assert_eq!(chat_room(Some(65_536), Some(1_000_000)), 65_536);
        assert_eq!(chat_room(Some(200_000), Some(128_000)), 128_000, "a size set too big is capped");
        assert_eq!(chat_room(Some(8_192), None), 8_192);
        assert_eq!(chat_room(None, None), DEFAULT_CTX);
    }

    #[test]
    fn merges_fresh_model_details() {
        let old = r#"{"a":{"name":"A","ctx":1000},"gone":{"ctx":5}}"#;
        let list = vec![Offered { id: "b".into(), name: Some("B".into()), info: ModelInfo { ctx: Some(64_000), ..Default::default() } }];
        let m: HashMap<String, ModelInfo> = serde_json::from_str(&merge_info(old, &["a".into(), "b".into()], list)).unwrap();
        assert_eq!(m["a"].ctx, Some(1000), "kept when the API no longer says");
        assert_eq!((m["b"].ctx, m["b"].name.as_deref()), (Some(64_000), Some("B")));
        assert!(!m.contains_key("gone"));
    }

    #[test]
    fn splits_refs_at_the_first_colon() {
        assert_eq!(split_ref("p1:llama3:8b"), Some(("p1", "llama3:8b")));
        assert_eq!(split_ref("p1:anthropic/claude"), Some(("p1", "anthropic/claude")));
        assert_eq!(split_ref("nothing"), None);
        assert_eq!(split_ref(":m"), None);
    }

    #[test]
    fn reads_plain_model_lists() {
        let v = json!({"data": [{"id": "b-model"}, {"id": "a-model", "context_length": 200000}, {"id": "b-model"}]});
        let m = parse_models(&v);
        assert_eq!(m.iter().map(|o| o.id.as_str()).collect::<Vec<_>>(), ["a-model", "b-model"]);
        assert_eq!(m[0].info.ctx, Some(200000));
    }

    #[test]
    fn reads_opencode_model_details() {
        let v = json!({"object": "list", "data": [
            {"id": "claude-sonnet-5-5", "name": "Claude Sonnet 5.5", "type": "chat", "limit": {"context": 1000000, "output": 128000},
             "cost": {"text": {"input": {"price": 2, "cache": {"read": 0.1}}, "output": {"price": 10}}},
             "capabilities": {"reasoning": {"supported": true, "effort": ["low", "medium", "high", "xhigh", "max"]}}},
            {"id": "gpt-image", "type": "image"}
        ]});
        let m = parse_models(&v);
        assert_eq!(m.len(), 1, "image models aren't offered in chats");
        assert_eq!(m[0].name.as_deref(), Some("Claude Sonnet 5.5"));
        assert_eq!(m[0].info, ModelInfo { name: None, ctx: Some(1000000), input_price: Some(2.0), output_price: Some(10.0), efforts: vec!["low".into(), "medium".into(), "high".into(), "xhigh".into(), "max".into()] });
    }

    #[test]
    fn reads_openrouter_prices() {
        let v = json!({"data": [{"id": "x/y", "context_length": 8000, "pricing": {"prompt": "0.000003", "completion": "0.000015"}}]});
        let m = parse_models(&v);
        assert!((m[0].info.input_price.unwrap() - 3.0).abs() < 1e-9);
        assert!((m[0].info.output_price.unwrap() - 15.0).abs() < 1e-9);
    }

    #[test]
    fn reads_the_opencode_usage_export() {
        let csv = "day,user_type,user_id,user_name,provider,model,requests,input_tokens,output_tokens,cache_read_tokens,cache_write_5m_tokens,cache_write_1h_tokens,cost_micro_cents,cost_usd\r\n\
                   2026-11-24,service_account,svcacct_1,CI Pipeline,opencode,claude-sonnet-5-5,412,1830211,96402,5120330,210044,0,1512334800,15.123348\r\n\
                   2026-11-24,member,user_2,\"Ada, L\",opencode,claude-haiku-5-5,57,402118,31877,880012,0,0,214500000,2.145\r\n";
        let rows = parse_usage_csv(csv);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1].user_name, "Ada, L");
        assert_eq!(rows[0].requests, 412);
        assert!((rows[0].cost_usd - 15.123348).abs() < 1e-9);
        assert!(parse_usage_csv("").is_empty());
    }
}
