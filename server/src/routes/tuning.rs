//! Admins: the Routing and Testing tabs of Model and server.

use axum::{
    extract::{Path, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    auth::ReadyUser,
    bench::{self, Question},
    error::{AppError, AppResult},
    llm,
    routing::{self, Routing},
    state::AppState,
    store,
    util::now,
};

async fn model_ids(s: &AppState) -> Vec<String> {
    let Ok(m) = store::model_settings(&s.db, &s.cfg).await else { return vec![] };
    llm::list_models(&s.http, &m.base_url, &m.api_key).await.into_iter().map(|x| x.id).collect()
}

#[derive(Serialize)]
pub struct Reason {
    reason: String,
    mode: String,
    n: i64,
}

#[derive(Serialize)]
pub struct RoutingView {
    routing: Routing,
    main_model: String,
    thinking: String,
    models: Vec<String>,
    /// Replies Auto sent each way in the last 7 days.
    quick: i64,
    think: i64,
    reasons: Vec<Reason>,
}

pub async fn get_routing(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<RoutingView>> {
    who.require_admin()?;
    let m = store::model_settings(&s.db, &s.cfg).await?;
    let since = now() - 7 * 86_400;
    let rows: Vec<(String, String, i64)> =
        sqlx::query_as("SELECT reason, mode, COUNT(*) FROM route_log WHERE at >= ? GROUP BY reason, mode ORDER BY COUNT(*) DESC")
            .bind(since)
            .fetch_all(&s.db)
            .await?;
    let count = |mode: &str| rows.iter().filter(|r| r.1 == mode).map(|r| r.2).sum();
    Ok(Json(RoutingView {
        routing: routing::get(&s.db).await,
        quick: count("quick"),
        think: count("think"),
        reasons: rows.into_iter().map(|(reason, mode, n)| Reason { reason, mode, n }).collect(),
        main_model: m.model,
        thinking: m.thinking,
        models: model_ids(&s).await,
    }))
}

pub async fn save_routing(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(mut r): Json<Routing>) -> AppResult<Json<Routing>> {
    who.require_admin()?;
    r.quick_model = r.quick_model.trim().to_string();
    r.think_model = r.think_model.trim().to_string();
    routing::save(&s.db, &r).await?;
    store::audit(&s.db, Some(&who.user.id), "model.routing", None, Some(&format!("auto={} quick={} think={}", r.auto, r.quick_model, r.think_model))).await;
    Ok(Json(r))
}

#[derive(Serialize)]
pub struct BenchView {
    questions: Vec<Question>,
    run: Option<bench::Run>,
    running: bool,
    main_model: String,
    models: Vec<String>,
}

pub async fn get_bench(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<BenchView>> {
    who.require_admin()?;
    let m = store::model_settings(&s.db, &s.cfg).await?;
    Ok(Json(BenchView {
        questions: bench::questions(&s.db).await,
        run: bench::last(&s.db).await,
        running: bench::running(),
        main_model: m.model,
        models: model_ids(&s).await,
    }))
}

#[derive(Deserialize)]
pub struct NewQuestion {
    text: String,
    kind: String,
    #[serde(default)]
    kid: bool,
}

pub async fn add_question(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<NewQuestion>) -> AppResult<Json<Vec<Question>>> {
    who.require_admin()?;
    let text = b.text.trim();
    if text.is_empty() || text.len() > 2_000 {
        return Err(AppError::bad("bad_question", "Write a question of up to 2,000 characters."));
    }
    if !["everyday", "homework", "artifact"].contains(&b.kind.as_str()) {
        return Err(AppError::bad("bad_kind", "Pick everyday, homework or artifact."));
    }
    let mut qs = bench::questions(&s.db).await;
    if qs.len() >= 40 {
        return Err(AppError::bad("too_many", "That's the most test questions Quill keeps (40). Remove one first."));
    }
    qs.push(Question { id: uuid::Uuid::now_v7().to_string(), text: text.to_string(), kind: b.kind, kid: b.kid, builtin: false });
    bench::save_questions(&s.db, &qs).await?;
    Ok(Json(qs))
}

pub async fn remove_question(State(s): State<AppState>, ReadyUser(who): ReadyUser, Path(id): Path<String>) -> AppResult<Json<Vec<Question>>> {
    who.require_admin()?;
    let mut qs = bench::questions(&s.db).await;
    qs.retain(|q| q.id != id);
    bench::save_questions(&s.db, &qs).await?;
    Ok(Json(qs))
}

#[derive(Deserialize)]
pub struct StartRun {
    /// The model being tried.
    model: String,
    /// Compared against. Left out: the main model.
    against: Option<String>,
}

pub async fn run(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<StartRun>) -> AppResult<Json<Value>> {
    who.require_admin()?;
    let model = b.model.trim().to_string();
    if model.is_empty() {
        return Err(AppError::bad("no_model", "Pick a model to try."));
    }
    let m = store::model_settings(&s.db, &s.cfg).await?;
    let against = b.against.map(|a| a.trim().to_string()).filter(|a| !a.is_empty()).unwrap_or(m.model);
    let qs = bench::questions(&s.db).await;
    if qs.is_empty() {
        return Err(AppError::bad("no_questions", "Add a test question first."));
    }
    if !bench::start(s.clone(), who.user.clone(), against.clone(), model.clone(), qs) {
        return Err(AppError::conflict("running", "A test is already running."));
    }
    store::audit(&s.db, Some(&who.user.id), "model.test", None, Some(&format!("{against} vs {model}"))).await;
    Ok(Json(json!({ "ok": true })))
}

pub async fn stop(ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    who.require_admin()?;
    bench::stop();
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct Vote {
    qid: String,
    vote: String,
}

pub async fn vote(State(s): State<AppState>, ReadyUser(who): ReadyUser, Json(b): Json<Vote>) -> AppResult<Json<Value>> {
    who.require_admin()?;
    if !["a", "b", "same"].contains(&b.vote.as_str()) {
        return Err(AppError::bad("bad_vote", "Vote a, b or same."));
    }
    if !bench::vote(&s.db, &b.qid, &b.vote).await {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}
