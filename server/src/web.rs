use axum::Router;
use tower_http::services::{ServeDir, ServeFile};

use crate::config::Config;

/// Serves the built web app. Unknown paths get the SPA shell so client-side
/// routes like `/c/123` work on reload. Without a build, the API still runs
/// (use `pnpm dev` in `web/` during development).
pub fn router(cfg: &Config) -> Router {
    let shell = cfg.web_dir.join("_shell.html");
    if !shell.exists() {
        tracing::warn!(
            "no web build at {} — API only. Run `pnpm build` in web/ or set QUILL_WEB_DIR.",
            cfg.web_dir.display()
        );
        return Router::new();
    }
    Router::new().fallback_service(ServeDir::new(&cfg.web_dir).fallback(ServeFile::new(shell)))
}
