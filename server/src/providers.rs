//! Other model APIs, offered in chats alongside the home server: Ollama or
//! LM Studio on another computer, or a cloud API such as OpenCode Zen or
//! OpenRouter. Anything that speaks the OpenAI chat API works.
//!
//! Only chats use them. Background jobs (summaries, memory notes, the kids'
//! safety check) always stay on the home server.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, SqlitePool};
use std::time::Duration;

use crate::{llm, secret};

/// The room one chat gets when the API doesn't say how big its models are.
pub const DEFAULT_CTX: i64 = 32_768;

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
}

/// What the app sees: never the key.
#[derive(Debug, Serialize)]
pub struct View {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub models: Vec<String>,
    pub ctx: Option<i64>,
    pub has_key: bool,
    /// On this network (a home computer), not out on the internet.
    pub local: bool,
}

impl Provider {
    pub fn models(&self) -> Vec<String> {
        serde_json::from_str(&self.models).unwrap_or_default()
    }

    pub fn key(&self) -> String {
        if self.api_key.is_empty() { String::new() } else { secret::open(&self.api_key).unwrap_or_default() }
    }

    pub fn view(&self) -> View {
        View {
            id: self.id.clone(),
            name: self.name.clone(),
            base_url: self.base_url.clone(),
            models: self.models(),
            ctx: self.ctx,
            has_key: !self.api_key.is_empty(),
            local: is_local(&self.base_url),
        }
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
    pub endpoint: llm::Endpoint,
    pub ctx: i64,
}

/// Splits "<provider id>:<model id>". Model ids may hold ':' themselves
/// (Ollama's "llama3:8b"), so only the first one counts.
pub fn split_ref(r: &str) -> Option<(&str, &str)> {
    r.split_once(':').filter(|(p, m)| !p.is_empty() && !m.is_empty())
}

/// The API and model a chat's `model_ref` points at, if it still exists.
pub async fn resolve(db: &SqlitePool, model_ref: &str) -> Option<Target> {
    let (pid, model) = split_ref(model_ref)?;
    let p = get(db, pid).await.ok().flatten()?;
    if !p.models().iter().any(|m| m == model) {
        return None;
    }
    Some(Target {
        endpoint: llm::Endpoint { base_url: p.base_url.clone(), api_key: p.key(), model: model.to_string(), plain: true },
        ctx: p.ctx.unwrap_or(DEFAULT_CTX),
    })
}

/// Tidies an address: no trailing slash, `http://` when none is given, and
/// `/v1` when it's a bare host (most APIs live there).
pub fn clean_url(url: &str) -> Result<String, String> {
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
    /// Context size, when the API says (OpenRouter does).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ctx: Option<i64>,
}

/// The models an API offers, from its `/models` list.
pub async fn fetch_models(http: &reqwest::Client, base_url: &str, api_key: &str) -> Result<Vec<Offered>, String> {
    let r = llm::with_key(http.get(format!("{base_url}/models")), api_key)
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
        .filter_map(|m| {
            let id = m["id"].as_str().or(m["name"].as_str())?.to_string();
            let ctx = ["context_length", "context_window", "max_context_length"].iter().find_map(|k| m[*k].as_i64()).filter(|n| *n > 0);
            Some(Offered { id, ctx })
        })
        .collect();
    out.sort_by_key(|a| a.id.to_lowercase());
    out.dedup_by(|a, b| a.id == b.id);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn cleans_addresses() {
        assert_eq!(clean_url("192.168.1.20:11434").unwrap(), "http://192.168.1.20:11434/v1");
        assert_eq!(clean_url("https://opencode.ai/zen/v1/").unwrap(), "https://opencode.ai/zen/v1");
        assert_eq!(clean_url("https://openrouter.ai/api/v1/chat/completions").unwrap(), "https://openrouter.ai/api/v1");
        assert_eq!(clean_url("http://localhost:1234").unwrap(), "http://localhost:1234/v1");
        assert!(clean_url("").is_err());
        assert!(clean_url("ftp://x.com").is_err());
    }

    #[test]
    fn knows_home_from_cloud() {
        assert!(is_local("http://192.168.1.20:11434/v1"));
        assert!(is_local("http://localhost:1234/v1"));
        assert!(is_local("http://gpu-box:8080/v1"));
        assert!(is_local("http://studio.local:1234/v1"));
        assert!(!is_local("https://opencode.ai/zen/v1"));
        assert!(!is_local("https://8.8.8.8/v1"));
    }

    #[test]
    fn splits_refs_at_the_first_colon() {
        assert_eq!(split_ref("p1:llama3:8b"), Some(("p1", "llama3:8b")));
        assert_eq!(split_ref("p1:anthropic/claude"), Some(("p1", "anthropic/claude")));
        assert_eq!(split_ref("nothing"), None);
        assert_eq!(split_ref(":m"), None);
    }

    #[test]
    fn reads_model_lists() {
        let v = json!({"data": [{"id": "b-model"}, {"id": "a-model", "context_length": 200000}, {"id": "b-model"}]});
        assert_eq!(parse_models(&v), vec![Offered { id: "a-model".into(), ctx: Some(200000) }, Offered { id: "b-model".into(), ctx: None }]);
    }
}
