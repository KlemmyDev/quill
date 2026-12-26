//! Connectors inside a chat. When a chat has connectors switched on, the
//! reply runs as a short loop: the model may call a tool, Quill runs it (or
//! asks the person first), and the result goes back to the model, until it
//! answers in words. Each step shows in the chat as it happens.

use std::time::Duration;

use axum::response::sse::Event;
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot};

use super::chats::ev;
use crate::{
    connectors::{self, Connector, ToolDef},
    error::AppError,
    llm::{self, ChatMessage},
    state::{AppState, Approval},
    store::{self, User},
    util::new_id,
};

const MAX_ROUNDS: usize = 8;
const MAX_FOLDER_ROUNDS: usize = 40;
const APPROVAL_WAIT: Duration = Duration::from_secs(600);

/// A tool as the model sees it, and where it really lives.
pub struct Live {
    pub llm_name: String,
    pub connector: Connector,
    pub tool: ToolDef,
    pub rule: &'static str,
}

/// The connectors switched on in this chat that this person may use.
pub async fn live(s: &AppState, user: &User, chat_id: &str) -> Result<Vec<Live>, AppError> {
    let chat = store::own_chat(&s.db, &user.id, chat_id).await?;
    // A build chat has its project's tools and nothing else.
    if let Some(b) = crate::builds::of_chat(&s.db, chat_id).await? {
        return crate::builds::live(s, user, &b).await;
    }
    let on: Vec<String> = serde_json::from_str(&chat.tools).unwrap_or_default();
    let mut out = live_for(s, user, &on).await?;
    let folders = crate::folders::parse(&chat.folders);
    if !folders.is_empty() && user.role != store::Role::Kid && crate::folders::ready(s.cfg.desktop, &user.id) {
        let list: Vec<String> = folders.iter().map(|f| f.to_string_lossy().to_string()).collect();
        let notes: Vec<(String, String)> = crate::folders::exec(s.cfg.desktop, &user.id, crate::helper::Op::Notes { folders: list })
            .await
            .ok()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        let c = crate::folders::connector(&folders, &user.id, !s.cfg.desktop, &notes);
        let always: Vec<String> = serde_json::from_str(&chat.folder_allow).unwrap_or_default();
        for tool in crate::folders::tools() {
            let rule = if always.contains(&tool.name) { "allow" } else { crate::folders::mode_rule(&chat.folder_mode, &tool.group) };
            out.push(Live { llm_name: format!("files__{}", tool.name), connector: c.clone(), tool, rule });
        }
    }
    Ok(out)
}

/// Tools from the given connectors that this person may use (chats and code).
pub async fn live_for(s: &AppState, user: &User, on: &[String]) -> Result<Vec<Live>, AppError> {
    if on.is_empty() {
        return Ok(vec![]);
    }
    let mut out = vec![];
    let mut slugs: Vec<String> = vec![];
    for c in connectors::usable(&s.db, user).await? {
        if !on.contains(&c.id) || c.status != "ok" {
            continue;
        }
        let mut slug: String = c.name.to_lowercase().chars().map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '_' }).collect();
        slug = slug.trim_matches('_').chars().take(20).collect();
        if slug.is_empty() || slugs.contains(&slug) {
            slug = format!("{slug}{}", slugs.len() + 1);
        }
        slugs.push(slug.clone());
        for t in c.tools() {
            let rule = c.rule_for(&user.id, &t);
            if rule == "off" {
                continue;
            }
            let llm_name: String = format!("{slug}__{}", t.name).chars().take(64).collect();
            out.push(Live { llm_name, connector: c.clone(), tool: t, rule });
        }
    }
    Ok(out)
}

pub struct Outcome {
    pub text: String,
    pub reasoning: String,
    pub prompt_tokens: Option<i64>,
    /// What every step used together, as the API reported it.
    pub spend: Option<llm::Spend>,
    pub steps: Vec<Value>,
    pub stopped: bool,
}

/// The same, for a filtered list.
pub fn tool_specs_ref(live: &[&Live]) -> Value {
    Value::Array(
        live.iter()
            .map(|l| {
                json!({ "type": "function", "function": {
                    "name": l.llm_name,
                    "description": format!("[{}] {}", l.connector.name, l.tool.description),
                    "parameters": l.tool.schema,
                }})
            })
            .collect(),
    )
}

pub fn tool_specs(live: &[Live]) -> Value {
    Value::Array(
        live.iter()
            .map(|l| {
                json!({ "type": "function", "function": {
                    "name": l.llm_name,
                    "description": format!("[{}] {}", l.connector.name, l.tool.description),
                    "parameters": l.tool.schema,
                }})
            })
            .collect(),
    )
}

fn hint(live: &[Live]) -> String {
    if let Some(b) = live.iter().find(|l| l.connector.kind == "build") {
        return b.connector.config()["hint"].as_str().unwrap_or("").to_string();
    }
    let mut names: Vec<String> = live.iter().filter(|l| l.connector.kind != "folders").map(|l| l.connector.name.clone()).collect();
    names.dedup();
    let folders = live.iter().find(|l| l.connector.kind == "folders").map(|l| {
        let roots: Vec<std::path::PathBuf> = l.connector.config()["folders"].as_array().into_iter().flatten().filter_map(|v| v.as_str()).map(Into::into).collect();
        let notes: Vec<(String, String)> = serde_json::from_value(l.connector.config()["notes"].clone()).unwrap_or_default();
        crate::folders::hint(&roots, &notes)
    });
    if names.is_empty() {
        return folders.unwrap_or_default();
    }
    let base = format!(
        "You can use tools from these connectors: {}. Use a tool when the question is about those systems, \
         instead of guessing what they would say. Some tools check with the person first; if one is turned \
         down, say so and carry on without it. When you're done, answer in plain words, with a short table \
         when it helps. Never invent tool results.",
        names.join(", ")
    );
    match folders {
        Some(f) => format!("{base}\n\n{f}"),
        None => base,
    }
}

pub async fn run(s: &AppState, user: &User, chat_id: &str, ep: &llm::Endpoint, msgs: &[ChatMessage], live: &[Live], ctx: Option<usize>, tx: &mpsc::Sender<Event>) -> Result<Outcome, AppError> {
    let building = live.iter().any(|l| l.connector.kind == "build");
    let mut convo: Vec<Value> = msgs.iter().map(|m| serde_json::to_value(m).unwrap_or_default()).collect();
    if let Some(sys) = convo.first_mut().filter(|m| m["role"] == "system") {
        sys["content"] = json!(format!("{}\n\n{}", sys["content"].as_str().unwrap_or(""), hint(live)));
    }
    let specs = tool_specs(live);
    let mut steps: Vec<Value> = vec![];
    let mut out = Outcome { text: String::new(), reasoning: String::new(), prompt_tokens: None, spend: None, steps: vec![], stopped: false };
    // Work in folders takes many small steps (look, read, edit, test).
    let max_rounds = if building || live.iter().any(|l| l.connector.kind == "folders") { MAX_FOLDER_ROUNDS } else { MAX_ROUNDS };

    for round in 0..=max_rounds {
        if round == max_rounds {
            convo.push(json!({ "role": "system", "content": "That's enough tool use. Answer now with what you have." }));
        }
        if let (true, Some(n)) = (building, ctx) {
            crate::builds::trim(&mut convo, n);
        }
        let turn = llm::chat_tools(&s.http, ep, &convo, &specs).await?;
        out.prompt_tokens = turn.prompt_tokens.or(out.prompt_tokens);
        if let Some(sp) = &turn.spend {
            let t = out.spend.get_or_insert_with(Default::default);
            t.prompt += sp.prompt;
            t.completion += sp.completion;
            let add = |a: Option<f64>, b: Option<f64>| match (a, b) {
                (None, None) => None,
                (a, b) => Some(a.unwrap_or(0.0) + b.unwrap_or(0.0)),
            };
            t.cost = add(t.cost, sp.cost);
            t.list_cost = add(t.list_cost, sp.list_cost);
            t.billing = sp.billing.clone().or(t.billing.take());
        }
        if turn.calls.is_empty() || round == max_rounds {
            out.text = turn.content;
            out.reasoning = turn.reasoning;
            break;
        }
        let mut msg = json!({ "role": "assistant", "content": turn.content });
        msg["tool_calls"] = Value::Array(
            turn.calls
                .iter()
                .map(|c| json!({ "id": c.id, "type": "function", "function": { "name": c.name, "arguments": c.args.to_string() } }))
                .collect(),
        );
        convo.push(msg);
        for call in &turn.calls {
            let step_id = steps.len();
            let Some(l) = live.iter().find(|l| l.llm_name == call.name) else {
                convo.push(json!({ "role": "tool", "tool_call_id": call.id, "name": call.name, "content": "There's no tool with that name." }));
                continue;
            };
            let summary = if building { crate::builds::label(&l.tool.name, &call.args) } else { connectors::summary(&l.tool.name, &call.args) };
            let mut step = json!({
                "id": step_id, "connector": l.connector.name, "kind": l.connector.kind,
                "tool": l.tool.name, "summary": summary, "state": "running",
            });
            steps.push(step.clone());
            if tx.send(ev("step", &step)).await.is_err() {
                out.stopped = true;
                out.steps = steps;
                return Ok(out);
            }
            let mut allowed = l.rule == "allow";
            if l.rule == "ask" {
                step["state"] = json!("waiting");
                let _ = tx.send(ev("step", &step)).await;
                match ask(s, user, chat_id, l, &call.args, step_id, tx).await {
                    Some((yes, always)) => {
                        allowed = yes;
                        if yes && always && l.connector.kind == "folders" {
                            remember_folder_tool(s, user, chat_id, &l.tool.name).await;
                        } else if yes && always && l.connector.user_id == user.id {
                            let mut policy = l.connector.policy();
                            policy.insert(l.tool.name.clone(), "allow".into());
                            let _ = sqlx::query("UPDATE connectors SET policy = ? WHERE id = ?")
                                .bind(serde_json::to_string(&policy).unwrap())
                                .bind(&l.connector.id)
                                .execute(&s.db)
                                .await;
                        }
                    }
                    None => {
                        // Gave up waiting or left the chat.
                        step["state"] = json!("denied");
                        steps[step_id] = step;
                        out.stopped = tx.is_closed();
                        if out.stopped {
                            out.steps = steps;
                            return Ok(out);
                        }
                        convo.push(json!({ "role": "tool", "tool_call_id": call.id, "name": call.name, "content": "The person didn't answer, so it wasn't run." }));
                        continue;
                    }
                }
            }
            let content = if !allowed {
                step["state"] = json!("denied");
                connectors::log(&s.db, &l.connector, &user.id, &l.tool.name, &summary, "denied", Some(chat_id)).await;
                "The person said no, so this wasn't run.".to_string()
            } else {
                let ran = if building {
                    crate::builds::call(s, user, chat_id, &l.tool.name, &call.args).await
                } else {
                    connectors::call(&s.http, &l.connector, &l.tool.name, &call.args).await
                };
                match ran {
                    Ok(text) => {
                        step["state"] = json!("done");
                        step["preview"] = json!(text.chars().take(600).collect::<String>());
                        let outcome = if l.rule == "ask" { "allowed" } else { "ran" };
                        connectors::log(&s.db, &l.connector, &user.id, &l.tool.name, &summary, outcome, Some(chat_id)).await;
                        if text.is_empty() { "Done.".to_string() } else { text }
                    }
                    Err(e) => {
                        step["state"] = json!("failed");
                        step["preview"] = json!(e);
                        connectors::log(&s.db, &l.connector, &user.id, &l.tool.name, &summary, "failed", Some(chat_id)).await;
                        format!("That didn't work: {e}")
                    }
                }
            };
            steps[step_id] = step.clone();
            let _ = tx.send(ev("step", &step)).await;
            convo.push(json!({ "role": "tool", "tool_call_id": call.id, "name": call.name, "content": content }));
        }
    }
    out.steps = steps;
    Ok(out)
}

/// "Always allow" on a folder tool lasts for this chat only.
async fn remember_folder_tool(s: &AppState, user: &User, chat_id: &str, tool: &str) {
    let Ok(chat) = store::own_chat(&s.db, &user.id, chat_id).await else { return };
    let mut on: Vec<String> = serde_json::from_str(&chat.folder_allow).unwrap_or_default();
    if !on.iter().any(|t| t == tool) {
        on.push(tool.to_string());
        let _ = sqlx::query("UPDATE chats SET folder_allow = ? WHERE id = ?").bind(serde_json::to_string(&on).unwrap()).bind(chat_id).execute(&s.db).await;
    }
}

/// Show an approval card and wait for the answer.
async fn ask(s: &AppState, user: &User, chat_id: &str, l: &Live, args: &Value, step_id: usize, tx: &mpsc::Sender<Event>) -> Option<(bool, bool)> {
    let id = new_id();
    let (otx, orx) = oneshot::channel();
    s.approvals.lock().unwrap().insert(id.clone(), Approval { user_id: user.id.clone(), chat_id: chat_id.to_string(), tx: otx });
    let card = json!({
        "id": id, "step": step_id, "connector": l.connector.name, "kind": l.connector.kind,
        "tool": l.tool.name, "description": l.tool.description, "group": l.tool.group,
        "summary": connectors::summary(&l.tool.name, args), "args": args,
        "can_always": l.connector.user_id == user.id || l.connector.kind == "folders",
    });
    if tx.send(ev("approval", &card)).await.is_err() {
        s.approvals.lock().unwrap().remove(&id);
        return None;
    }
    let answer = tokio::select! {
        r = orx => r.ok(),
        _ = tx.closed() => None,
        _ = tokio::time::sleep(APPROVAL_WAIT) => None,
    };
    s.approvals.lock().unwrap().remove(&id);
    let _ = tx.send(ev("approved", &json!({ "id": id, "allow": answer.map(|a| a.0) }))).await;
    answer
}

/// Type the finished answer out in small pieces, like a streamed reply.
pub async fn type_out(text: &str, tx: &mpsc::Sender<Event>) -> bool {
    let mut piece = String::new();
    for ch in text.chars() {
        piece.push(ch);
        if piece.len() >= 14 && (ch == ' ' || ch == '\n') {
            if tx.send(ev("delta", &json!({ "text": piece }))).await.is_err() {
                return false;
            }
            piece.clear();
            tokio::time::sleep(Duration::from_millis(8)).await;
        }
    }
    piece.is_empty() || tx.send(ev("delta", &json!({ "text": piece }))).await.is_ok()
}

#[derive(serde::Deserialize)]
pub struct Answer {
    approval: String,
    allow: bool,
    #[serde(default)]
    always: bool,
}

/// The person's yes or no to a connector step waiting in their chat.
pub async fn approve(
    axum::extract::State(s): axum::extract::State<AppState>,
    crate::auth::ReadyUser(who): crate::auth::ReadyUser,
    axum::extract::Path(chat_id): axum::extract::Path<String>,
    axum::Json(b): axum::Json<Answer>,
) -> crate::error::AppResult<axum::Json<Value>> {
    let waiting = {
        let mut map = s.approvals.lock().unwrap();
        match map.get(&b.approval) {
            Some(a) if a.user_id == who.user.id && a.chat_id == chat_id => map.remove(&b.approval),
            _ => None,
        }
    };
    let a = waiting.ok_or_else(|| AppError::bad("gone", "That question has already been answered or timed out."))?;
    let _ = a.tx.send((b.allow, b.always));
    Ok(axum::Json(json!({ "ok": true })))
}
