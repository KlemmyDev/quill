use axum::{
    extract::DefaultBodyLimit,
    routing::{get, patch, post, put},
    Router,
};
use tower_http::trace::TraceLayer;

use crate::state::AppState;

mod artifacts;
mod auth;
mod chats;
mod files;
mod limits;
mod memory;
mod model;
mod setup;
mod sharing;
mod updates;
mod users;

pub use updates::auto_loop as updates_auto_loop;

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(model::health))
        // first-time setup
        .route("/setup/status", get(setup::status))
        .route("/setup/admin", post(setup::create_admin))
        .route("/setup/complete", post(setup::complete))
        // signing in
        .route("/auth/login", post(auth::login))
        .route("/auth/logout", post(auth::logout))
        .route("/auth/me", get(auth::me))
        .route("/auth/password", post(auth::change_password))
        .route("/auth/about", get(auth::get_about).put(auth::put_about))
        // memory notes
        .route("/memory", get(memory::list).post(memory::create))
        .route("/memory/auto", put(memory::set_auto))
        .route("/memory/preview", post(memory::preview))
        .route("/memory/{id}", put(memory::update).delete(memory::remove))
        // family accounts
        .route("/users", get(users::list).post(users::create))
        .route("/users/{id}", patch(users::update))
        .route("/users/{id}/reset-password", post(users::reset_password))
        // kids' time
        .route("/users/{id}/limits", get(limits::get).put(limits::put))
        .route("/users/{id}/extra-time", post(limits::extra))
        .route("/users/{id}/time-request", axum::routing::delete(limits::dismiss))
        .route("/limits/me", get(limits::mine))
        .route("/limits/ask", post(limits::ask))
        .route("/limits/requests", get(limits::requests))
        // files
        .route("/files", post(files::upload).layer(DefaultBodyLimit::max(crate::files::MAX_BYTES + 1024)))
        .route("/files/{id}", get(files::download))
        // model and status
        .route("/status", get(model::status))
        .route("/admin/model", get(model::get_settings).put(model::save_settings))
        .route("/admin/model/test", post(model::test))
        .route("/admin/model/stats", get(model::stats))
        .route("/admin/updates", get(updates::status).put(updates::save_prefs))
        .route("/admin/updates/check", post(updates::check))
        .route("/admin/updates/install", post(updates::install))
        .route("/admin/updates/rollback", post(updates::rollback))
        // chats
        .route("/artifacts", get(artifacts::list))
        .route("/artifacts/{id}", get(artifacts::get).patch(artifacts::update).delete(artifacts::delete))
        .route("/artifacts/{id}/v/{v}/frame", get(artifacts::frame))
        .route("/artifacts/{id}/share", put(sharing::share).delete(sharing::unshare))
        .route("/artifacts/{id}/share/approve", post(sharing::approve))
        .route("/artifacts/{id}/copy", post(sharing::copy))
        .route("/family", get(sharing::family))
        .route("/shelf", get(sharing::shelf))
        .route("/shelf/{id}", get(sharing::shelf_get))
        .route("/chats", get(chats::list).post(chats::create))
        .route("/chats/{id}", get(chats::get).patch(chats::update).delete(chats::delete))
        .route("/chats/{id}/messages", post(chats::send))
        .route("/chats/{id}/retry", post(chats::retry))
        .route("/chats/{id}/summarize", post(chats::summarize))
        .route("/chats/{id}/context", get(chats::context));

    Router::new()
        .nest("/api", api)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}
