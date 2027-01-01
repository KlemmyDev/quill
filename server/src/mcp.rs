//! A small Model Context Protocol client: enough to list a server's tools
//! and call one. Two transports: an address on the network (streamable
//! HTTP, JSON or SSE replies) and a command run on the home server (stdio).
//! Each operation opens its own short session, which keeps things simple and
//! survives the server restarting between calls.

use std::{collections::HashMap, process::Stdio, time::Duration};

use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

const TIMEOUT: Duration = Duration::from_secs(60);
/// Each picture costs the model up to 1,600 tokens.
const MAX_PICTURES: usize = 4;

fn init_params() -> Value {
    json!({
        "protocolVersion": "2025-06-18",
        "capabilities": {},
        "clientInfo": { "name": "quill", "version": env!("CARGO_PKG_VERSION") },
    })
}

/// Run one request (after the handshake) and return its `result`.
pub async fn http(
    client: &reqwest::Client,
    url: &str,
    headers: &HashMap<String, String>,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let mut session: Option<String> = None;
    let post = |body: Value, session: Option<String>| {
        let mut r = client
            .post(url)
            .timeout(TIMEOUT)
            .header("accept", "application/json, text/event-stream")
            .header("content-type", "application/json")
            .header("mcp-protocol-version", "2025-06-18");
        for (k, v) in headers {
            r = r.header(k.as_str(), v.as_str());
        }
        if let Some(s) = session {
            r = r.header("mcp-session-id", s);
        }
        r.json(&body).send()
    };
    let resp = post(json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": init_params() }), None)
        .await
        .map_err(|e| reach(&e))?;
    if let Some(s) = resp.headers().get("mcp-session-id").and_then(|v| v.to_str().ok()) {
        session = Some(s.to_string());
    }
    read_http(resp, 1).await?;
    let _ = post(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), session.clone()).await;
    let resp = post(json!({ "jsonrpc": "2.0", "id": 2, "method": method, "params": params }), session.clone())
        .await
        .map_err(|e| reach(&e))?;
    let out = read_http(resp, 2).await;
    if let Some(s) = session {
        // Polite goodbye; servers that don't support it just say 405.
        let mut r = client.delete(url).timeout(Duration::from_secs(5)).header("mcp-session-id", s);
        for (k, v) in headers {
            r = r.header(k.as_str(), v.as_str());
        }
        let _ = r.send().await;
    }
    out
}

fn reach(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        "The connector took too long to answer.".into()
    } else {
        "Couldn't reach the connector's address.".into()
    }
}

async fn read_http(resp: reqwest::Response, id: i64) -> Result<Value, String> {
    let status = resp.status();
    if status.as_u16() == 401 || status.as_u16() == 403 {
        return Err("The connector didn't accept its key.".into());
    }
    if !status.is_success() {
        return Err(format!("The connector answered with an error ({status})."));
    }
    let sse = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|t| t.contains("text/event-stream"));
    let body = resp.text().await.map_err(|_| "The connector's answer was cut off.".to_string())?;
    let msgs: Vec<Value> = if sse {
        body.lines()
            .filter_map(|l| l.strip_prefix("data:"))
            .filter_map(|d| serde_json::from_str(d.trim()).ok())
            .collect()
    } else {
        match serde_json::from_str::<Value>(&body) {
            Ok(Value::Array(a)) => a,
            Ok(v) => vec![v],
            Err(_) => return Err("The connector's answer wasn't MCP.".into()),
        }
    };
    pick(msgs.into_iter(), id)
}

fn pick(msgs: impl Iterator<Item = Value>, id: i64) -> Result<Value, String> {
    for m in msgs {
        if m["id"].as_i64() != Some(id) {
            continue;
        }
        if let Some(e) = m.get("error") {
            return Err(e["message"].as_str().unwrap_or("The connector reported an error.").to_string());
        }
        return Ok(m["result"].clone());
    }
    Err("The connector didn't answer the request.".into())
}

/// Start the command, do the handshake, run one request, then stop it.
pub async fn stdio(command: &str, args: &[String], env: &HashMap<String, String>, method: &str, params: Value) -> Result<Value, String> {
    let mut child = Command::new(command)
        .args(args)
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Couldn't start {command}: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let mut lines = BufReader::new(child.stdout.take().ok_or("no stdout")?).lines();
    let work = async {
        let line = |v: Value| format!("{v}\n");
        stdin.write_all(line(json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": init_params() })).as_bytes()).await.map_err(|e| e.to_string())?;
        wait_for(&mut lines, 1).await?;
        stdin.write_all(line(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).as_bytes()).await.map_err(|e| e.to_string())?;
        stdin.write_all(line(json!({ "jsonrpc": "2.0", "id": 2, "method": method, "params": params })).as_bytes()).await.map_err(|e| e.to_string())?;
        wait_for(&mut lines, 2).await
    };
    let out = tokio::time::timeout(TIMEOUT, work).await.unwrap_or_else(|_| Err("The connector took too long to answer.".into()));
    let _ = child.kill().await;
    out
}

async fn wait_for<R: tokio::io::AsyncBufRead + Unpin>(lines: &mut tokio::io::Lines<R>, id: i64) -> Result<Value, String> {
    while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if v["id"].as_i64() == Some(id) && v.get("method").is_none() {
            return pick(std::iter::once(v), id);
        }
    }
    Err("The connector stopped before answering.".into())
}

/// A tool result's text, and whether the tool said it failed.
pub fn result_text(r: &Value) -> (String, bool) {
    let mut out = String::new();
    for c in r["content"].as_array().into_iter().flatten() {
        match c["type"].as_str() {
            Some("text") => {
                out.push_str(c["text"].as_str().unwrap_or(""));
                out.push('\n');
            }
            Some(t) => out.push_str(&format!("[{t} content]\n")),
            None => {}
        }
    }
    if out.is_empty() {
        if let Some(s) = r.get("structuredContent") {
            out = s.to_string();
        }
    }
    (out.trim_end().to_string(), r["isError"].as_bool().unwrap_or(false))
}

/// The pictures in a tool result, in order. Ones that aren't readable are
/// left out, and so is anything past the first few.
pub fn result_pictures(r: &Value) -> Vec<Vec<u8>> {
    use base64::Engine;
    r["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|c| c["type"] == "image")
        .filter_map(|c| base64::engine::general_purpose::STANDARD.decode(c["data"].as_str()?).ok())
        .filter(|b| !b.is_empty() && b.len() <= crate::files::MAX_BYTES)
        .take(MAX_PICTURES)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_right_reply() {
        let msgs = vec![
            json!({"jsonrpc":"2.0","method":"notifications/progress"}),
            json!({"jsonrpc":"2.0","id":1,"result":{"a":1}}),
            json!({"jsonrpc":"2.0","id":2,"result":{"tools":[]}}),
        ];
        assert_eq!(pick(msgs.clone().into_iter(), 2).unwrap(), json!({"tools":[]}));
        let err = vec![json!({"jsonrpc":"2.0","id":2,"error":{"code":-1,"message":"nope"}})];
        assert_eq!(pick(err.into_iter(), 2).unwrap_err(), "nope");
    }

    #[test]
    fn reads_tool_text() {
        let r = json!({"content":[{"type":"text","text":"hello"},{"type":"image","data":"x"}],"isError":true});
        assert_eq!(result_text(&r), ("hello\n[image content]".to_string(), true));
    }

    #[test]
    fn reads_tool_pictures() {
        let pic = |d: &str| json!({"type":"image","mimeType":"image/jpeg","data":d});
        let r = json!({"content":[{"type":"text","text":"now"}, pic("aGk="), pic("not base64!"), pic("")]});
        assert_eq!(result_pictures(&r), vec![b"hi".to_vec()]);
        assert_eq!(result_pictures(&json!({"content": vec![pic("aGk="); 9]})).len(), MAX_PICTURES);
        assert!(result_pictures(&json!({})).is_empty());
    }

    #[tokio::test]
    async fn talks_to_a_stdio_server() {
        // A tiny MCP server in Python: answers initialize and tools/list.
        let py = r#"
import sys, json
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m: continue
    r = {"protocolVersion":"2025-06-18","capabilities":{},"serverInfo":{"name":"t"}} if m["method"]=="initialize" else {"tools":[{"name":"ping","description":"Ping","inputSchema":{"type":"object"}}]}
    print(json.dumps({"jsonrpc":"2.0","id":m["id"],"result":r}), flush=True)
"#;
        let out = stdio("python3", &["-c".into(), py.into()], &HashMap::new(), "tools/list", json!({})).await.unwrap();
        assert_eq!(out["tools"][0]["name"], "ping");
    }
}
