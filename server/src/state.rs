use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use sqlx::SqlitePool;

use crate::{code, config::Config, slots::Slots, store, updates};

pub struct Approval {
    pub user_id: String,
    pub chat_id: String,
    /// (allow, always allow this tool)
    pub tx: tokio::sync::oneshot::Sender<(bool, bool)>,
}

#[derive(Clone)]
pub struct AppState {
    pub cfg: Arc<Config>,
    pub db: SqlitePool,
    pub http: reqwest::Client,
    pub slots: Arc<Slots>,
    pub login_limiter: Arc<LoginLimiter>,
    pub updates: Arc<updates::Cache>,
    pub code: Arc<code::Runner>,
    /// Connector steps waiting for the person's yes or no, by approval id.
    pub approvals: Arc<Mutex<HashMap<String, Approval>>>,
    /// MeshChats: a radio is configured, and the codes that link radios to people.
    pub mesh_on: bool,
    pub mesh_codes: Arc<crate::mesh::LinkCodes>,
    /// What the mesh radio is doing, for the admin page.
    pub mesh_status: Arc<std::sync::Mutex<crate::mesh::settings::RadioStatus>>,
    /// What the model server last said one chat can hold: (address, size, when).
    ctx_seen: Arc<Mutex<Option<(String, Option<i64>, Instant)>>>,
}

impl AppState {
    pub async fn new(cfg: Arc<Config>, db: SqlitePool) -> anyhow::Result<Self> {
        let model = store::model_settings(&db, &cfg).await?;
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            // llama-server closes idle connections after ~5s; drop ours first
            // so a message never goes down a line the server already hung up.
            .pool_idle_timeout(Duration::from_secs(4))
            .tcp_nodelay(true)
            .build()?;
        let mesh_on = cfg.mesh_device.is_some();
        Ok(Self {
            slots: Arc::new(Slots::new(model.parallel as usize)),
            cfg,
            db,
            http,
            login_limiter: Arc::new(LoginLimiter::default()),
            updates: Arc::new(updates::Cache::default()),
            code: Arc::new(code::Runner::new()),
            approvals: Arc::new(Mutex::new(HashMap::new())),
            mesh_on,
            mesh_codes: Arc::default(),
            mesh_status: Arc::default(),
            ctx_seen: Arc::new(Mutex::new(None)),
        })
    }

    /// Tokens one chat can hold: the admin's setting if there is one,
    /// otherwise what llama-server reports (asked at most every few minutes).
    pub async fn per_slot(&self, m: &store::ModelSettings) -> Option<i64> {
        if let Some(c) = m.ctx_size {
            return Some(c / m.parallel.max(1));
        }
        if let Some((url, size, at)) = self.ctx_seen.lock().unwrap().clone() {
            let fresh = if size.is_some() { Duration::from_secs(600) } else { Duration::from_secs(60) };
            if url == m.base_url && at.elapsed() < fresh {
                return size;
            }
        }
        let size = crate::llm::ctx_per_slot(&self.http, &m.base_url, &m.api_key, &m.model).await;
        *self.ctx_seen.lock().unwrap() = Some((m.base_url.clone(), size, Instant::now()));
        size
    }
}

/// Slows down password guessing: 5 wrong tries per username locks it for a minute.
#[derive(Default)]
pub struct LoginLimiter {
    tries: Mutex<HashMap<String, (u32, Instant)>>,
}

impl LoginLimiter {
    const MAX: u32 = 5;
    const WINDOW: Duration = Duration::from_secs(60);

    pub fn is_locked(&self, username: &str) -> bool {
        let map = self.tries.lock().unwrap();
        matches!(map.get(&username.to_lowercase()),
            Some((n, at)) if *n >= Self::MAX && at.elapsed() < Self::WINDOW)
    }

    pub fn failed(&self, username: &str) {
        let mut map = self.tries.lock().unwrap();
        let e = map.entry(username.to_lowercase()).or_insert((0, Instant::now()));
        if e.1.elapsed() >= Self::WINDOW {
            *e = (0, Instant::now());
        }
        e.0 += 1;
        e.1 = Instant::now();
    }

    pub fn succeeded(&self, username: &str) {
        self.tries.lock().unwrap().remove(&username.to_lowercase());
    }
}
