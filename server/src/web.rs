use axum::{
    extract::Request,
    http::{header, HeaderValue},
    middleware::{self, Next},
    response::Response,
    Router,
};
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
    Router::new()
        .fallback_service(ServeDir::new(&cfg.web_dir).fallback(ServeFile::new(shell)))
        .layer(middleware::from_fn(cache_rules))
}

/// Built files under /assets have the content's hash in their names, so they
/// can be kept forever. Everything else (the page itself, icons, the
/// manifest) is checked with the server each time, so phones pick up an
/// update straight away instead of showing the old version.
async fn cache_rules(req: Request, next: Next) -> Response {
    let hashed = req.uri().path().starts_with("/assets/");
    let mut res = next.run(req).await;
    if res.status().is_success() {
        let value = if hashed { "public, max-age=31536000, immutable" } else { "no-cache" };
        res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(value));
    }
    res
}
