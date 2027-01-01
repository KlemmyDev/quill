use axum::{
    extract::DefaultBodyLimit,
    routing::{get, patch, post, put},
    Router,
};
use tower_http::trace::TraceLayer;

use crate::state::AppState;

mod desktop;
mod helper;
mod apps;
mod artifacts;
mod auth;
mod builds;
pub mod chat_tools;
mod chats;
mod files;
mod limits;
mod memory;
mod mesh;
mod model;
mod providers;
mod skills;
mod tuning;
mod server;
mod push;
mod setup;
mod sharing;
mod code;
mod connectors;
mod find;
mod github;
mod voice;
mod kids;
mod updates;
mod users;

pub use updates::auto_loop as updates_auto_loop;
pub(crate) use chats::{generate_for_mesh, mesh_stop_bytes};

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(model::health))
        // first-time setup
        .route("/setup/status", get(setup::status))
        .route("/desktop", get(desktop::info).post(desktop::upload).layer(DefaultBodyLimit::disable()))
        .route("/desktop/download/{name}", get(desktop::download))
        .route("/setup/admin", post(setup::create_admin))
        .route("/setup/complete", post(setup::complete))
        .route("/setup/restore", post(server::setup_restore).layer(DefaultBodyLimit::disable()))
        // signing in
        .route("/auth/login", post(auth::login))
        .route("/auth/logout", post(auth::logout))
        .route("/auth/me", get(auth::me))
        .route("/push/key", get(push::key))
        .route("/push/subscribe", post(push::subscribe))
        .route("/push/unsubscribe", post(push::unsubscribe))
        .route("/push/presence", post(push::presence))
        .route("/push/test", post(push::test))
        .route("/mesh", get(mesh::get))
        .route("/mesh/code", post(mesh::code))
        .route("/mesh/links/{key}", axum::routing::delete(mesh::unlink))
        .route("/mesh/admin", get(mesh::admin_get).put(mesh::admin_put))
        .route("/mesh/admin/links/{key}", axum::routing::delete(mesh::admin_unlink))
        .route("/kids/{id}/mesh", get(mesh::kid_get).put(mesh::kid_put))
        .route("/kids/{id}/mesh/code", post(mesh::kid_code))
        .route("/kids/{id}/mesh/links/{key}", axum::routing::delete(mesh::kid_unlink))
        .route("/auth/password", post(auth::change_password))
        .route("/auth/about", get(auth::get_about).put(auth::put_about))
        // memory notes
        .route("/memory", get(memory::list).post(memory::create))
        .route("/memory/auto", put(memory::set_auto))
        .route("/memory/preview", post(memory::preview))
        .route("/memory/{id}", put(memory::update).delete(memory::remove))
        // other model APIs, offered in chats
        .route("/providers", get(providers::list).post(providers::create))
        .route("/providers/models", post(providers::models))
        .route("/providers/usage", get(providers::usage))
        .route("/providers/{id}/live", get(providers::live))
        .route("/providers/{id}/mine", get(providers::mine))
        .route("/providers/{id}", put(providers::update).delete(providers::remove))
        // family accounts
        .route("/users", get(users::list).post(users::create))
        .route("/users/{id}", patch(users::update))
        .route("/users/{id}/reset-password", post(users::reset_password))
        // kids' time
        .route("/users/{id}/limits", get(limits::get).put(limits::put))
        .route("/users/{id}/extra-time", post(limits::extra))
        .route("/users/{id}/time-request", axum::routing::delete(limits::dismiss))
        .route("/kids", get(kids::overview))
        .route("/kids/{id}/chats", get(kids::chats))
        .route("/kids/{id}/chats/{chat}", get(kids::read_chat))
        .route("/kids/{id}/notes", get(kids::notes).post(kids::add_note))
        .route("/kids/{id}/care", get(kids::get_care).put(kids::put_care))
        .route("/kids/notices/{id}/resolve", post(kids::resolve))
        .route("/notes/me", get(kids::my_notes))
        .route("/notes/{id}", post(kids::note_action))
        .route("/chats/reads", get(kids::my_reads))
        .route("/limits/me", get(limits::mine))
        .route("/limits/ask", post(limits::ask))
        .route("/limits/requests", get(limits::requests))
        // files
        .route("/files", post(files::upload).layer(DefaultBodyLimit::max(crate::files::MAX_BYTES + 1024)))
        .route("/files/{id}", get(files::download))
        // model and status
        .route("/status", get(model::status))
        .route("/voice", get(voice::get))
        .route("/admin/voice", get(voice::admin_get).put(voice::admin_save))
        .route("/transcribe", post(voice::transcribe).layer(DefaultBodyLimit::max(21 * 1024 * 1024)))
        .route("/admin/model", get(model::get_settings).put(model::save_settings))
        .route("/admin/model/test", post(model::test))
        .route("/admin/model/stats", get(model::stats))
        .route("/admin/model/models", get(model::models))
        .route("/admin/model/now", get(model::now))
        .route("/admin/model/history", get(model::history))
        .route("/admin/model/rollback", post(model::rollback))
        .route("/admin/routing", get(tuning::get_routing).put(tuning::save_routing))
        .route("/admin/bench", get(tuning::get_bench))
        .route("/admin/bench/questions", post(tuning::add_question))
        .route("/admin/bench/questions/{id}", axum::routing::delete(tuning::remove_question))
        .route("/admin/bench/run", post(tuning::run))
        .route("/admin/bench/stop", post(tuning::stop))
        .route("/admin/bench/vote", put(tuning::vote))
        .route("/admin/server", get(server::view))
        .route("/admin/server/address", axum::routing::put(server::set_address))
        .route("/admin/server/activity", get(server::activity))
        .route("/admin/server/backups", post(server::backup_now).put(server::set_plan))
        .route("/admin/server/backups/{name}", get(server::download).delete(server::remove))
        .route("/admin/skills", get(skills::list).post(skills::create))
        .route("/admin/skills/try", get(skills::try_it))
        .route("/admin/skills/{id}", axum::routing::put(skills::update).delete(skills::remove))
        .route("/admin/skills/{id}/on", axum::routing::put(skills::toggle))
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
        .route("/chats/{id}/approve", post(chat_tools::approve))
        .route("/apps/ask", post(apps::ask).layer(DefaultBodyLimit::max(apps::MAX_BODY)))
        .route("/admin/app-key", get(apps::key).post(apps::make_key).patch(apps::change_key).delete(apps::drop_key))
        .route("/apps/models", get(apps::models))
        .route("/connectors", get(connectors::list).post(connectors::create))
        .route("/connectors/github/device", post(connectors::github_start))
        .route("/connectors/wattsmypower/find", get(find::wattsmypower))
        .route("/connectors/outpost/find", get(find::outpost))
        .route("/connectors/github/device/{flow}", post(connectors::github_poll))
        .route("/connectors/{id}", get(connectors::get).patch(connectors::update).delete(connectors::delete))
        .route("/connectors/{id}/test", post(connectors::test))
        .route("/connectors/{id}/auto", put(connectors::set_auto_on))
        // websites and apps, by chatting
        .route("/builds", get(builds::list).post(builds::create))
        .route("/builds/{id}", get(builds::get).patch(builds::rename).delete(builds::delete))
        .route("/builds/{id}/undo", post(builds::undo))
        .route("/builds/{id}/share", post(builds::share).delete(builds::unshare))
        .route("/builds/{id}/share/approve", post(builds::approve))
        .route("/builds/{id}/changes", get(builds::changes))
        .route("/builds/{id}/review", post(builds::review))
        .route("/builds/{id}/again", post(builds::again))
        .route("/github", get(github::status))
        .route("/github/connect", post(github::connect))
        .route("/github/callback", get(github::callback))
        .route("/github/repos", get(github::repos))
        .route("/github/accounts/{id}", axum::routing::delete(github::disconnect))
        // the coding container
        .route("/worker", post(github::worker_setup).delete(github::worker_remove))
        .route("/worker/next", get(github::worker_next))
        .route("/worker/done", post(github::worker_done).layer(DefaultBodyLimit::max(crate::worker::MAX_BUNDLE * 3 / 2)))
        .route("/worker/source/{id}", get(github::worker_source))
        .route("/worker/binary", get(github::worker_binary))
        .route("/code/projects", get(code::projects).post(code::create_project))
        .route("/code/projects/{id}", get(code::get_project).patch(code::edit_project).delete(code::delete_project))
        .route("/code/projects/{id}/tasks", post(code::create_task))
        .route("/code/tasks", get(code::tasks))
        .route("/code/tasks/{id}", get(code::get_task))
        .route("/code/tasks/{id}/approve", post(code::approve))
        .route("/code/tasks/{id}/reply", post(code::reply))
        .route("/code/tasks/{id}/start", post(code::start))
        .route("/code/tasks/{id}/continue", post(code::carry_on))
        .route("/code/tasks/{id}/stop", post(code::stop))
        .route("/code/tasks/{id}/apply", post(code::apply))
        .route("/code/tasks/{id}/discard", post(code::discard))
        .route("/code/tasks/{id}/undo", post(code::undo))
        .route("/chats", get(chats::list).post(chats::create))
        .route("/chats/{id}", get(chats::get).patch(chats::update).delete(chats::delete))
        .route("/folder-commands", post(chats::commands))
        .route("/helper", get(helper::status))
        .route("/helper/next", get(helper::next))
        .route("/helper/done", post(helper::done))
        .route("/chats/{id}/changes", get(chats::changes))
        .route("/chats/{id}/commit", post(chats::commit))
        .route("/chats/{id}/undo-file", post(chats::undo_file))
        .route("/chats/{id}/messages", post(chats::send))
        .route("/chats/{id}/retry", post(chats::retry))
        .route("/chats/{id}/summarize", post(chats::summarize))
        .route("/chats/{id}/context", get(chats::context));

    Router::new()
        .nest("/api", api)
        .route("/preview/{key}", get(builds::preview_root))
        .route("/preview/{key}/", get(builds::preview_index))
        .route("/preview/{key}/{*path}", get(builds::preview))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}
