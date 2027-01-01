//! Connectors: tools Quill can use for someone. Any MCP server (an address
//! on the network or a command on the home server), plus built-in GitHub and
//! Proxmox connectors that need no extra software.
//!
//! Every tool has a group (look, change, danger) and a policy (allow, ask,
//! off). The owner decides the policy; people a connector is shared with only
//! ever get its Look tools.

use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};

use crate::{mcp, secret, store::User, util::now};

#[derive(Debug, Clone, FromRow)]
pub struct Connector {
    pub id: String,
    pub user_id: String,
    pub kind: String,
    pub name: String,
    pub config: String,
    pub secret: Option<String>,
    pub tools: String,
    pub policy: String,
    pub shared: String,
    /// People who want it on in their new chats.
    pub auto_on: String,
    pub status: String,
    pub error: Option<String>,
    pub last_used: Option<i64>,
    #[allow(dead_code)]
    pub created_at: i64,
    #[allow(dead_code)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolDef {
    pub name: String,
    pub description: String,
    pub schema: Value,
    /// look | change | danger
    pub group: String,
}

impl Connector {
    pub fn config(&self) -> Value {
        serde_json::from_str(&self.config).unwrap_or(json!({}))
    }
    pub fn secret(&self) -> Value {
        self.secret.as_deref().and_then(secret::open).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(json!({}))
    }
    pub fn tools(&self) -> Vec<ToolDef> {
        serde_json::from_str(&self.tools).unwrap_or_default()
    }
    pub fn policy(&self) -> HashMap<String, String> {
        serde_json::from_str(&self.policy).unwrap_or_default()
    }
    pub fn shared(&self) -> Vec<String> {
        serde_json::from_str(&self.shared).unwrap_or_default()
    }
    /// Whether this person wants it switched on in their new chats.
    pub fn auto_on_for(&self, user_id: &str) -> bool {
        serde_json::from_str::<Vec<String>>(&self.auto_on).unwrap_or_default().iter().any(|u| u == user_id)
    }
    /// allow | ask | off for one tool, for this person.
    pub fn rule_for(&self, user_id: &str, t: &ToolDef) -> &'static str {
        if user_id != self.user_id && t.group != "look" {
            return "off";
        }
        match self.policy().get(&t.name).map(String::as_str) {
            Some("allow") => "allow",
            Some("ask") => "ask",
            Some("off") => "off",
            _ => default_rule(&t.group),
        }
    }
    /// Whether its owner lets models outside the home see its pictures.
    pub fn cloud_pictures(&self) -> bool {
        self.config()["cloud_pictures"] == true
    }
    /// A short "where it is" line: the address, command or account.
    pub fn place(&self) -> String {
        let c = self.config();
        match self.kind.as_str() {
            "github" => c["login"].as_str().unwrap_or("GitHub").to_string(),
            "mcp_stdio" => c["command"].as_str().unwrap_or("").to_string(),
            _ => c["url"]
                .as_str()
                .unwrap_or("")
                .trim_start_matches("https://")
                .trim_start_matches("http://")
                .trim_end_matches('/')
                .to_string(),
        }
    }
}

pub fn default_rule(group: &str) -> &'static str {
    match group {
        "look" => "allow",
        "danger" => "off",
        _ => "ask",
    }
}

pub async fn get(db: &SqlitePool, id: &str) -> sqlx::Result<Option<Connector>> {
    sqlx::query_as("SELECT * FROM connectors WHERE id = ?").bind(id).fetch_optional(db).await
}

/// Connectors this person may use: their own, then ones shared with them.
pub async fn usable(db: &SqlitePool, user: &User) -> sqlx::Result<Vec<Connector>> {
    let all: Vec<Connector> = sqlx::query_as("SELECT * FROM connectors ORDER BY created_at").fetch_all(db).await?;
    Ok(all.into_iter().filter(|c| c.user_id == user.id || c.shared().contains(&user.id)).collect())
}

pub async fn log(db: &SqlitePool, c: &Connector, user_id: &str, tool: &str, summary: &str, outcome: &str, chat_id: Option<&str>) {
    let _ = sqlx::query("INSERT INTO connector_log (connector_id, user_id, tool, summary, outcome, chat_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(&c.id)
        .bind(user_id)
        .bind(tool)
        .bind(summary)
        .bind(outcome)
        .bind(chat_id)
        .bind(now())
        .execute(db)
        .await;
    if matches!(outcome, "ran" | "allowed") {
        let _ = sqlx::query("UPDATE connectors SET last_used = ? WHERE id = ?").bind(now()).bind(&c.id).execute(db).await;
    }
}

fn headers_of(secret: &Value) -> HashMap<String, String> {
    secret["headers"]
        .as_object()
        .map(|o| o.iter().filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string()))).collect())
        .unwrap_or_default()
}

fn env_of(secret: &Value) -> HashMap<String, String> {
    let mut env: HashMap<String, String> = secret["env"]
        .as_object()
        .map(|o| o.iter().filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string()))).collect())
        .unwrap_or_default();
    // Commands need a PATH to find node, python and friends.
    env.entry("PATH".into()).or_insert_with(|| std::env::var("PATH").unwrap_or_else(|_| "/usr/local/bin:/usr/bin:/bin".into()));
    env.entry("HOME".into()).or_insert_with(|| std::env::var("HOME").unwrap_or_else(|_| "/tmp".into()));
    env
}

/// Most pages of tools read from one MCP server.
const MAX_TOOL_PAGES: usize = 20;

/// Which tools appeared and which went away between two lists, by name.
pub fn tool_changes(before: &[ToolDef], after: &[ToolDef]) -> (Vec<String>, Vec<String>) {
    let added = after.iter().filter(|t| !before.iter().any(|b| b.name == t.name)).map(|t| t.name.clone()).collect();
    let removed = before.iter().filter(|b| !after.iter().any(|t| t.name == b.name)).map(|b| b.name.clone()).collect();
    (added, removed)
}

/// Ask the connector what it can do. Also checks the address and key work.
pub async fn discover(http: &reqwest::Client, kind: &str, config: &Value, secret: &Value) -> Result<(Vec<ToolDef>, Value), String> {
    match kind {
        "github" => github::discover(http, secret).await,
        "proxmox" => proxmox::discover(config, secret).await.map(|t| (t, json!({}))),
        "mcp_http" | "mcp_stdio" => {
            // Servers may list their tools a page at a time (`nextCursor`).
            let mut raw: Vec<Value> = vec![];
            let mut cursor: Option<String> = None;
            for _ in 0..MAX_TOOL_PAGES {
                let params = cursor.as_ref().map(|c| json!({ "cursor": c })).unwrap_or_else(|| json!({}));
                let r = mcp_call(http, kind, config, secret, "tools/list", params).await?;
                raw.extend(r["tools"].as_array().into_iter().flatten().cloned());
                cursor = r["nextCursor"].as_str().filter(|c| !c.is_empty()).map(String::from);
                if cursor.is_none() {
                    break;
                }
            }
            let tools = raw
                .iter()
                .filter_map(|t| {
                    let a = &t["annotations"];
                    let group = if a["readOnlyHint"].as_bool() == Some(true) {
                        "look"
                    } else if a["destructiveHint"].as_bool() == Some(true) {
                        "danger"
                    } else {
                        "change"
                    };
                    Some(ToolDef {
                        name: t["name"].as_str()?.to_string(),
                        description: t["description"].as_str().unwrap_or("").chars().take(400).collect(),
                        schema: t.get("inputSchema").cloned().unwrap_or(json!({ "type": "object" })),
                        group: group.into(),
                    })
                })
                .collect();
            Ok((tools, json!({})))
        }
        _ => Err("Unknown kind of connector.".into()),
    }
}

async fn mcp_call(http: &reqwest::Client, kind: &str, config: &Value, secret: &Value, method: &str, params: Value) -> Result<Value, String> {
    if kind == "mcp_http" {
        let url = config["url"].as_str().unwrap_or("");
        mcp::http(http, url, &headers_of(secret), method, params).await
    } else {
        let cmd = config["command"].as_str().unwrap_or("");
        let args: Vec<String> = config["args"].as_array().into_iter().flatten().filter_map(|a| a.as_str().map(String::from)).collect();
        mcp::stdio(cmd, &args, &env_of(secret), method, params).await
    }
}

/// Run one tool. The text goes back to the model, capped so it fits.
pub async fn call(http: &reqwest::Client, c: &Connector, tool: &str, args: &Value) -> Result<String, String> {
    call_with_pictures(http, c, tool, args).await.map(|(text, _)| text)
}

/// The same, with any pictures an MCP tool sent back. Whoever calls this
/// decides whether the model may see them.
pub async fn call_with_pictures(http: &reqwest::Client, c: &Connector, tool: &str, args: &Value) -> Result<(String, Vec<Vec<u8>>), String> {
    let (config, secret) = (c.config(), c.secret());
    let mut pictures = vec![];
    let out = match c.kind.as_str() {
        "github" => github::call(http, &secret, tool, args).await,
        "proxmox" => proxmox::call(&config, &secret, tool, args).await,
        "folders" => crate::folders::call_any(&config, tool, args).await,
        _ => {
            let r = mcp_call(http, &c.kind, &config, &secret, "tools/call", json!({ "name": tool, "arguments": args })).await?;
            let (text, failed) = mcp::result_text(&r);
            if failed {
                Err(if text.is_empty() { "The tool reported an error.".into() } else { text })
            } else {
                pictures = mcp::result_pictures(&r);
                Ok(text)
            }
        }
    }?;
    const CAP: usize = 8000;
    let text = if out.len() > CAP {
        let mut cut = CAP;
        while !out.is_char_boundary(cut) {
            cut -= 1;
        }
        format!("{}\n… (cut short)", &out[..cut])
    } else {
        out
    };
    Ok((text, pictures))
}

/// A short line for approvals and the activity log: "shutdown_guest · vmid 112".
pub fn summary(tool: &str, args: &Value) -> String {
    let bits: Vec<String> = args
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, v)| !v.is_object() && !v.is_array())
        .take(3)
        .map(|(k, v)| {
            let v = v.as_str().map(String::from).unwrap_or_else(|| v.to_string());
            let v: String = v.chars().take(60).collect();
            format!("{k} {v}")
        })
        .collect();
    if bits.is_empty() {
        tool.to_string()
    } else {
        format!("{tool} · {}", bits.join(", "))
    }
}

fn obj(props: Value, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": props, "required": required })
}

fn tool(name: &str, description: &str, group: &str, schema: Value) -> ToolDef {
    ToolDef { name: name.into(), description: description.into(), schema, group: group.into() }
}

fn short(v: &Value) -> String {
    serde_json::to_string(v).unwrap_or_default()
}

pub mod github {
    use super::*;

    const API: &str = "https://api.github.com";

    fn req(http: &reqwest::Client, method: reqwest::Method, path: &str, token: &str) -> reqwest::RequestBuilder {
        http.request(method, format!("{API}{path}"))
            .timeout(Duration::from_secs(30))
            .header("authorization", format!("Bearer {token}"))
            .header("accept", "application/vnd.github+json")
            .header("user-agent", "quill-home")
            .header("x-github-api-version", "2022-11-28")
    }

    async fn send(r: reqwest::RequestBuilder) -> Result<Value, String> {
        let resp = r.send().await.map_err(|_| "Couldn't reach GitHub.".to_string())?;
        let status = resp.status();
        let v: Value = resp.json().await.unwrap_or(Value::Null);
        match status.as_u16() {
            200..=299 => Ok(v),
            401 => Err("GitHub didn't accept the token. Connect GitHub again.".into()),
            403 | 404 => Err(v["message"].as_str().map(|m| format!("GitHub: {m}")).unwrap_or_else(|| "GitHub said no.".into())),
            _ => Err(format!("GitHub answered {status}: {}", v["message"].as_str().unwrap_or(""))),
        }
    }

    pub fn tools() -> Vec<ToolDef> {
        let repo = json!({ "type": "string", "description": "owner/name" });
        vec![
            tool("list_repos", "Your repositories, most recently updated first", "look", obj(json!({}), &[])),
            tool("read_file", "Read a file from a repository", "look", obj(json!({ "repo": repo, "path": { "type": "string" }, "ref": { "type": "string", "description": "branch or commit (optional)" } }), &["repo", "path"])),
            tool("list_issues", "Open issues in a repository", "look", obj(json!({ "repo": repo, "state": { "type": "string", "enum": ["open", "closed", "all"] } }), &["repo"])),
            tool("list_pull_requests", "Pull requests in a repository", "look", obj(json!({ "repo": repo, "state": { "type": "string", "enum": ["open", "closed", "all"] } }), &["repo"])),
            tool("search_code", "Search code on GitHub (add repo:owner/name to narrow it)", "look", obj(json!({ "query": { "type": "string" } }), &["query"])),
            tool("create_issue", "Open a new issue", "change", obj(json!({ "repo": repo, "title": { "type": "string" }, "body": { "type": "string" } }), &["repo", "title"])),
            tool("comment", "Comment on an issue or pull request", "change", obj(json!({ "repo": repo, "number": { "type": "integer" }, "body": { "type": "string" } }), &["repo", "number", "body"])),
        ]
    }

    pub async fn discover(http: &reqwest::Client, secret: &Value) -> Result<(Vec<ToolDef>, Value), String> {
        let token = secret["token"].as_str().unwrap_or("");
        let me = send(req(http, reqwest::Method::GET, "/user", token)).await?;
        Ok((tools(), json!({ "login": me["login"] })))
    }

    fn repo_of(args: &Value) -> Result<String, String> {
        let r = args["repo"].as_str().unwrap_or("").trim().trim_start_matches("https://github.com/");
        if r.split('/').count() == 2 && !r.contains("..") {
            Ok(r.to_string())
        } else {
            Err("Give the repository as owner/name.".into())
        }
    }

    pub async fn call(http: &reqwest::Client, secret: &Value, tool: &str, args: &Value) -> Result<String, String> {
        use reqwest::Method as M;
        let t = secret["token"].as_str().unwrap_or("");
        let state = args["state"].as_str().unwrap_or("open");
        let v = match tool {
            "list_repos" => {
                let v = send(req(http, M::GET, "/user/repos?per_page=50&sort=updated", t)).await?;
                json!(v.as_array().into_iter().flatten().map(|r| json!({ "repo": r["full_name"], "private": r["private"], "description": r["description"], "updated": r["updated_at"] })).collect::<Vec<_>>())
            }
            "read_file" => {
                let repo = repo_of(args)?;
                let path = args["path"].as_str().unwrap_or("").trim_start_matches('/');
                let mut url = format!("/repos/{repo}/contents/{path}");
                if let Some(r) = args["ref"].as_str().filter(|r| !r.is_empty()) {
                    url.push_str(&format!("?ref={r}"));
                }
                let v = send(req(http, M::GET, &url, t)).await?;
                if let Some(list) = v.as_array() {
                    return Ok(list.iter().map(|e| format!("{} ({})", e["path"].as_str().unwrap_or(""), e["type"].as_str().unwrap_or(""))).collect::<Vec<_>>().join("\n"));
                }
                use base64::Engine;
                let b64: String = v["content"].as_str().unwrap_or("").split_whitespace().collect();
                let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|_| "That file couldn't be read.".to_string())?;
                return String::from_utf8(bytes).map_err(|_| "That file isn't text.".into());
            }
            "list_issues" => {
                let repo = repo_of(args)?;
                let v = send(req(http, M::GET, &format!("/repos/{repo}/issues?state={state}&per_page=30"), t)).await?;
                json!(v.as_array().into_iter().flatten().filter(|i| i.get("pull_request").is_none()).map(|i| json!({ "number": i["number"], "title": i["title"], "state": i["state"], "by": i["user"]["login"], "comments": i["comments"] })).collect::<Vec<_>>())
            }
            "list_pull_requests" => {
                let repo = repo_of(args)?;
                let v = send(req(http, M::GET, &format!("/repos/{repo}/pulls?state={state}&per_page=30"), t)).await?;
                json!(v.as_array().into_iter().flatten().map(|p| json!({ "number": p["number"], "title": p["title"], "state": p["state"], "by": p["user"]["login"], "branch": p["head"]["ref"] })).collect::<Vec<_>>())
            }
            "search_code" => {
                let q = args["query"].as_str().unwrap_or("");
                let v = send(req(http, M::GET, "/search/code", t).query(&[("q", q), ("per_page", "20")])).await?;
                json!(v["items"].as_array().into_iter().flatten().map(|i| json!({ "repo": i["repository"]["full_name"], "path": i["path"] })).collect::<Vec<_>>())
            }
            "create_issue" => {
                let repo = repo_of(args)?;
                let v = send(req(http, M::POST, &format!("/repos/{repo}/issues"), t).json(&json!({ "title": args["title"], "body": args["body"] }))).await?;
                json!({ "number": v["number"], "url": v["html_url"] })
            }
            "comment" => {
                let repo = repo_of(args)?;
                let n = args["number"].as_i64().ok_or("Which issue number?")?;
                let v = send(req(http, M::POST, &format!("/repos/{repo}/issues/{n}/comments"), t).json(&json!({ "body": args["body"] }))).await?;
                json!({ "url": v["html_url"] })
            }
            _ => return Err(format!("GitHub has no tool called {tool}.")),
        };
        Ok(short(&v))
    }

    /// Device sign-in, step 1: GitHub gives a code for the person to type.
    pub async fn device_start(http: &reqwest::Client, client_id: &str) -> Result<Value, String> {
        let v: Value = http
            .post("https://github.com/login/device/code")
            .header("accept", "application/json")
            .form(&[("client_id", client_id), ("scope", "repo read:user")])
            .send()
            .await
            .map_err(|_| "Couldn't reach GitHub.".to_string())?
            .json()
            .await
            .map_err(|_| "GitHub's answer didn't make sense.".to_string())?;
        if v.get("device_code").is_none() {
            return Err(v["error_description"].as_str().unwrap_or("GitHub refused to start a sign-in.").to_string());
        }
        Ok(v)
    }

    /// Step 2: ask whether the person has approved yet. Ok(None) = not yet.
    pub async fn device_poll(http: &reqwest::Client, client_id: &str, device_code: &str) -> Result<Option<String>, String> {
        let v: Value = http
            .post("https://github.com/login/oauth/access_token")
            .header("accept", "application/json")
            .form(&[("client_id", client_id), ("device_code", device_code), ("grant_type", "urn:ietf:params:oauth:grant-type:device_code")])
            .send()
            .await
            .map_err(|_| "Couldn't reach GitHub.".to_string())?
            .json()
            .await
            .map_err(|_| "GitHub's answer didn't make sense.".to_string())?;
        if let Some(t) = v["access_token"].as_str() {
            return Ok(Some(t.to_string()));
        }
        match v["error"].as_str() {
            Some("authorization_pending") | Some("slow_down") => Ok(None),
            Some("expired_token") => Err("The code ran out of time. Start again.".into()),
            Some("access_denied") => Err("The sign-in was cancelled on GitHub.".into()),
            _ => Err(v["error_description"].as_str().unwrap_or("GitHub sign-in failed.").to_string()),
        }
    }
}

pub mod proxmox {
    use super::*;

    fn client(config: &Value) -> Result<reqwest::Client, String> {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(5))
            // Proxmox ships with its own self-signed certificate.
            .danger_accept_invalid_certs(config["insecure"].as_bool().unwrap_or(true))
            .build()
            .map_err(|e| e.to_string())
    }

    async fn api(config: &Value, secret: &Value, method: reqwest::Method, path: &str, form: &[(&str, &str)]) -> Result<Value, String> {
        let base = config["url"].as_str().unwrap_or("").trim_end_matches('/');
        let auth = format!("PVEAPIToken={}={}", config["token_id"].as_str().unwrap_or(""), secret["secret"].as_str().unwrap_or(""));
        let mut r = client(config)?.request(method, format!("{base}/api2/json{path}")).header("authorization", auth);
        if !form.is_empty() {
            r = r.form(form);
        }
        let resp = r.send().await.map_err(|e| {
            if e.is_connect() || e.is_timeout() {
                "Couldn't reach Proxmox at that address.".to_string()
            } else {
                format!("Couldn't talk to Proxmox: {e}")
            }
        })?;
        let status = resp.status();
        if status.as_u16() == 401 {
            return Err("Proxmox didn't accept the API token.".into());
        }
        let v: Value = resp.json().await.unwrap_or(Value::Null);
        if !status.is_success() {
            return Err(format!("Proxmox said: {}", v["message"].as_str().or(v["errors"].to_string().as_str().into()).unwrap_or(status.as_str())));
        }
        Ok(v["data"].clone())
    }

    pub fn tools() -> Vec<ToolDef> {
        let vmid = json!({ "type": "integer", "description": "VM or container ID, like 112" });
        vec![
            tool("list_nodes", "Nodes and how busy they are", "look", obj(json!({}), &[])),
            tool("list_guests", "All VMs and containers with CPU, memory and status", "look", obj(json!({}), &[])),
            tool("guest_status", "CPU, memory and uptime for one VM or container", "look", obj(json!({ "vmid": vmid }), &["vmid"])),
            tool("list_backups", "Recent backup jobs and whether they worked", "look", obj(json!({}), &[])),
            tool("start_guest", "Start a VM or container", "change", obj(json!({ "vmid": vmid }), &["vmid"])),
            tool("shutdown_guest", "Shut a VM or container down cleanly", "change", obj(json!({ "vmid": vmid }), &["vmid"])),
            tool("reboot_guest", "Restart a VM or container", "change", obj(json!({ "vmid": vmid }), &["vmid"])),
            tool("snapshot_guest", "Take a snapshot of a VM or container", "change", obj(json!({ "vmid": vmid, "name": { "type": "string", "description": "letters, numbers, - and _" } }), &["vmid", "name"])),
            tool("stop_guest", "Force a VM or container off, like pulling the plug", "danger", obj(json!({ "vmid": vmid }), &["vmid"])),
        ]
    }

    pub async fn discover(config: &Value, secret: &Value) -> Result<Vec<ToolDef>, String> {
        api(config, secret, reqwest::Method::GET, "/version", &[]).await?;
        Ok(tools())
    }

    fn gb(v: &Value) -> f64 {
        (v.as_f64().unwrap_or(0.0) / 1e9 * 10.0).round() / 10.0
    }

    async fn find(config: &Value, secret: &Value, vmid: i64) -> Result<Value, String> {
        let all = api(config, secret, reqwest::Method::GET, "/cluster/resources?type=vm", &[]).await?;
        all.as_array()
            .into_iter()
            .flatten()
            .find(|g| g["vmid"].as_i64() == Some(vmid))
            .cloned()
            .ok_or_else(|| format!("There's no VM or container {vmid}."))
    }

    fn guest_json(g: &Value) -> Value {
        json!({
            "vmid": g["vmid"], "name": g["name"], "type": if g["type"] == "lxc" { "container" } else { "VM" },
            "node": g["node"], "status": g["status"],
            "cpu_cores_used": (g["cpu"].as_f64().unwrap_or(0.0) * g["maxcpu"].as_f64().unwrap_or(0.0) * 10.0).round() / 10.0,
            "cores": g["maxcpu"], "memory_gb": gb(&g["mem"]), "memory_max_gb": gb(&g["maxmem"]),
            "uptime_hours": g["uptime"].as_i64().unwrap_or(0) / 3600,
        })
    }

    pub async fn call(config: &Value, secret: &Value, tool: &str, args: &Value) -> Result<String, String> {
        use reqwest::Method as M;
        let v = match tool {
            "list_nodes" => {
                let v = api(config, secret, M::GET, "/nodes", &[]).await?;
                json!(v.as_array().into_iter().flatten().map(|n| json!({
                    "node": n["node"], "status": n["status"],
                    "cpu_percent": (n["cpu"].as_f64().unwrap_or(0.0) * 100.0).round(),
                    "memory_gb": gb(&n["mem"]), "memory_max_gb": gb(&n["maxmem"]),
                    "uptime_hours": n["uptime"].as_i64().unwrap_or(0) / 3600,
                })).collect::<Vec<_>>())
            }
            "list_guests" => {
                let v = api(config, secret, M::GET, "/cluster/resources?type=vm", &[]).await?;
                let mut list: Vec<Value> = v.as_array().into_iter().flatten().map(guest_json).collect();
                list.sort_by(|a, b| b["cpu_cores_used"].as_f64().partial_cmp(&a["cpu_cores_used"].as_f64()).unwrap_or(std::cmp::Ordering::Equal));
                json!(list)
            }
            "guest_status" => guest_json(&find(config, secret, args["vmid"].as_i64().ok_or("Which VM ID?")?).await?),
            "list_backups" => {
                let v = api(config, secret, M::GET, "/cluster/tasks", &[]).await?;
                json!(v.as_array().into_iter().flatten().filter(|t| t["type"] == "vzdump").take(15).map(|t| json!({
                    "node": t["node"], "guest": t["id"], "started": t["starttime"], "ended": t["endtime"], "result": t["status"],
                })).collect::<Vec<_>>())
            }
            "start_guest" | "shutdown_guest" | "reboot_guest" | "stop_guest" | "snapshot_guest" => {
                let g = find(config, secret, args["vmid"].as_i64().ok_or("Which VM ID?")?).await?;
                let kind = if g["type"] == "lxc" { "lxc" } else { "qemu" };
                let base = format!("/nodes/{}/{kind}/{}", g["node"].as_str().unwrap_or(""), g["vmid"]);
                let task = if tool == "snapshot_guest" {
                    let name = args["name"].as_str().unwrap_or("");
                    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') || !name.starts_with(|c: char| c.is_ascii_alphabetic()) {
                        return Err("Snapshot names start with a letter and use only letters, numbers, - and _.".into());
                    }
                    api(config, secret, M::POST, &format!("{base}/snapshot"), &[("snapname", name)]).await?
                } else {
                    let action = tool.trim_end_matches("_guest");
                    api(config, secret, M::POST, &format!("{base}/status/{action}"), &[]).await?
                };
                json!({ "ok": true, "guest": g["name"], "task": task })
            }
            _ => return Err(format!("Proxmox has no tool called {tool}.")),
        };
        Ok(short(&v))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn(policy: &str, shared: &str) -> Connector {
        Connector {
            id: "c".into(),
            user_id: "dad".into(),
            kind: "proxmox".into(),
            name: "Proxmox".into(),
            config: "{}".into(),
            secret: None,
            tools: serde_json::to_string(&proxmox::tools()).unwrap(),
            policy: policy.into(),
            shared: shared.into(),
            auto_on: "[\"kid\"]".into(),
            status: "ok".into(),
            error: None,
            last_used: None,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn pictures_stay_home_unless_allowed() {
        let mut c = conn("{}", "[]");
        assert!(!c.cloud_pictures());
        c.config = json!({"url": "http://x", "cloud_pictures": true}).to_string();
        assert!(c.cloud_pictures());
    }

    #[test]
    fn rules_follow_groups_policy_and_sharing() {
        let c = conn(r#"{"shutdown_guest":"allow","list_guests":"ask"}"#, r#"["mom"]"#);
        let t = |n: &str| c.tools().into_iter().find(|t| t.name == n).unwrap();
        assert_eq!(c.rule_for("dad", &t("list_nodes")), "allow"); // look default
        assert_eq!(c.rule_for("dad", &t("start_guest")), "ask"); // change default
        assert_eq!(c.rule_for("dad", &t("stop_guest")), "off"); // danger default
        assert_eq!(c.rule_for("dad", &t("shutdown_guest")), "allow"); // owner's choice
        assert_eq!(c.rule_for("dad", &t("list_guests")), "ask");
        // Shared people: look tools follow the owner's rule, nothing else ever.
        assert_eq!(c.rule_for("mom", &t("list_guests")), "ask");
        assert_eq!(c.rule_for("mom", &t("shutdown_guest")), "off");
    }

    #[test]
    fn auto_on_is_per_person() {
        let c = conn("{}", r#"["kid"]"#);
        assert!(c.auto_on_for("kid"));
        assert!(!c.auto_on_for("dad"));
        let bad = Connector { auto_on: "not json".into(), ..c };
        assert!(!bad.auto_on_for("kid"));
    }

    #[test]
    fn summaries_are_short() {
        assert_eq!(summary("shutdown_guest", &json!({ "vmid": 112 })), "shutdown_guest · vmid 112");
        assert_eq!(summary("list_nodes", &json!({})), "list_nodes");
    }

    #[tokio::test]
    async fn reads_every_page_of_tools() {
        // An MCP server that lists its tools two pages at a time, like an app
        // that grew a third tool (Outpost's food lookup).
        let py = r#"
import sys, json
pages = {None: ([{"name":"search_books"},{"name":"read_article"}], "p2"), "p2": ([{"name":"search_food","annotations":{"readOnlyHint":True}}], None)}
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m: continue
    if m["method"] == "initialize":
        r = {"protocolVersion":"2025-06-18","capabilities":{},"serverInfo":{"name":"t"}}
    else:
        tools, nxt = pages[(m.get("params") or {}).get("cursor")]
        r = {"tools": tools, **({"nextCursor": nxt} if nxt else {})}
    print(json.dumps({"jsonrpc":"2.0","id":m["id"],"result":r}), flush=True)
"#;
        let config = json!({ "command": "python3", "args": ["-c", py] });
        let (tools, _) = discover(&reqwest::Client::new(), "mcp_stdio", &config, &json!({})).await.unwrap();
        let names: Vec<&str> = tools.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, ["search_books", "read_article", "search_food"]);
        assert_eq!(tools[2].group, "look");
        let (added, removed) = tool_changes(&tools[..2], &tools);
        assert_eq!((added, removed), (vec!["search_food".to_string()], vec![]));
        let (added, removed) = tool_changes(&tools, &tools[1..]);
        assert_eq!((added, removed), (vec![], vec!["search_books".to_string()]));
    }
}
