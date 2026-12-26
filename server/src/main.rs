//! Quill gateway.
//!
//! One process on the model computer. It owns accounts, roles, chats and the
//! per-person data folders, and streams replies from llama.cpp's
//! OpenAI-compatible API to the browser over server-sent events.

mod artifacts;
mod backup;
mod bench;
mod builds;
mod code;
mod connectors;
mod mcp;
mod secret;
mod auth;
mod care;
mod compact;
mod config;
mod db;
mod error;
mod files;
mod folders;
mod github_app;
mod helper;
mod limits;
mod llm;
mod providers;
mod memory;
mod mesh;
mod prompts;
mod push;
pub mod routes;
mod routing;
mod skills;
mod slots;
mod state;
mod store;
mod updates;
mod util;
mod web;
mod worker;

use anyhow::Context;
use tracing_subscriber::EnvFilter;

use crate::{config::Config, state::AppState};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("quill=info,tower_http=warn")),
        )
        .init();

    // The desktop app's Mac helper for a home Quill (see helper.rs).
    if std::env::args().nth(1).as_deref() == Some("helper") {
        return helper::run().await;
    }

    // The separate coding container (see worker.rs).
    match std::env::args().nth(1).as_deref() {
        Some("worker") => return worker::run().await,
        Some("worker-task") => return worker::task().await,
        _ => {}
    }

    let cfg = Config::from_env()?;
    util::started();
    std::fs::create_dir_all(cfg.data_dir.join("users"))
        .with_context(|| format!("creating data folder {}", cfg.data_dir.display()))?;

    // A moving file or backup waiting to be restored goes in before the database opens.
    backup::restore_if_waiting(&cfg.data_dir).context("restoring restore.zip")?;
    let pool = db::open(&cfg.data_dir.join("quill.db")).await?;
    secret::init(&cfg.data_dir)?;
    let state = AppState::new(cfg.clone(), pool).await?;
    code::recover(&state.db).await;
    // Files uploaded but never sent are removed after a day.
    let sweep = state.clone();
    tokio::spawn(async move {
        loop {
            if let Ok(rows) = files::take_orphans(&sweep.db).await {
                for (id, username) in rows {
                    let _ = tokio::fs::remove_file(files::path(&sweep.cfg.data_dir, &username, &id)).await;
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
        }
    });
    tokio::spawn(routes::updates_auto_loop(state.clone()));
    tokio::spawn(memory::dedupe_all(state.cfg.data_dir.clone()));
    tokio::spawn(backup::nightly(state.db.clone(), state.cfg.data_dir.clone()));
    if let Some(device) = cfg.mesh_device.clone() {
        mesh::start(state.clone(), device);
    }
    let app = routes::router(state.clone()).merge(web::router(&cfg));

    let listener = tokio::net::TcpListener::bind(cfg.bind)
        .await
        .with_context(|| format!("binding {}", cfg.bind))?;
    tracing::info!(
        "Quill is listening on http://{} (data in {})",
        cfg.bind,
        cfg.data_dir.display()
    );

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut s) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! { _ = ctrl_c => {}, _ = terminate => {} }
    tracing::info!("shutting down");
}
