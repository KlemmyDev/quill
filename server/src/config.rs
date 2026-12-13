use std::{net::SocketAddr, path::PathBuf, sync::Arc};

use anyhow::Context;

/// Process settings, read once at start from environment variables.
/// Everything the family changes at runtime (model address, how many chats at
/// once) lives in the database instead, so it survives restarts and moves.
#[derive(Debug, Clone)]
pub struct Config {
    /// Address to listen on. Default 0.0.0.0:8787 (nginx terminates HTTPS in front).
    pub bind: SocketAddr,
    /// The one folder that holds everything: database, per-person folders.
    pub data_dir: PathBuf,
    /// Built web app (TanStack Start SPA output). Served at `/` when present.
    pub web_dir: PathBuf,
    /// Mark the session cookie `Secure`. Turn on when nginx serves HTTPS.
    pub cookie_secure: bool,
    /// Default llama.cpp address offered during setup.
    pub default_model_url: String,
    /// API key for that address, if llama-server uses `--api-key`.
    pub default_model_api_key: String,
    /// GitHub repository updates come from.
    pub repo: String,
    /// install.sh's folder (/opt/quill). Unset: worked out from the binary's path.
    pub install_dir: Option<PathBuf>,
    /// The root updater's systemd path unit; its presence means updates can
    /// be installed from the app.
    pub updater_unit: PathBuf,
    /// A GitHub OAuth app's client id, for "Connect GitHub" device sign-in.
    /// Without one, people paste a personal access token instead.
    pub github_client_id: Option<String>,
    /// A MeshCore companion radio on USB serial, e.g.
    /// /dev/serial/by-id/usb-…  Unset: MeshChats is off.
    pub mesh_device: Option<PathBuf>,
    /// While MeshChats is being built: DMs from this public key (hex, at least
    /// its first 12 characters) are echoed back. Others are only logged.
    pub mesh_echo_key: Option<String>,
}

impl Config {
    pub fn from_env() -> anyhow::Result<Arc<Self>> {
        let bind = env("QUILL_BIND", "0.0.0.0:8787")
            .parse()
            .context("QUILL_BIND must look like 0.0.0.0:8787")?;
        Ok(Arc::new(Self {
            bind,
            data_dir: PathBuf::from(env("QUILL_DATA", "./quill-data")),
            web_dir: PathBuf::from(env("QUILL_WEB_DIR", "./web/dist/client")),
            cookie_secure: matches!(
                env("QUILL_COOKIE_SECURE", "false").to_ascii_lowercase().as_str(),
                "1" | "true" | "yes"
            ),
            default_model_url: env("QUILL_MODEL_URL", "http://127.0.0.1:8080"),
            default_model_api_key: env("QUILL_MODEL_API_KEY", "").trim().to_string(),
            repo: env("QUILL_REPO", "KlemmyDev/quill"),
            install_dir: std::env::var("QUILL_INSTALL_DIR").ok().filter(|s| !s.is_empty()).map(PathBuf::from),
            updater_unit: PathBuf::from(env("QUILL_UPDATER_UNIT", "/etc/systemd/system/quill-updater.path")),
            github_client_id: std::env::var("QUILL_GITHUB_CLIENT_ID").ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
            mesh_device: std::env::var("QUILL_MESH_DEVICE").ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).map(PathBuf::from),
            mesh_echo_key: std::env::var("QUILL_MESH_ECHO_KEY").ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        }))
    }
}

fn env(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_string())
}
