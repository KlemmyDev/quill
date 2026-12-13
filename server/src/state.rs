use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use sqlx::SqlitePool;

use crate::{config::Config, slots::Slots, store, updates};

#[derive(Clone)]
pub struct AppState {
    pub cfg: Arc<Config>,
    pub db: SqlitePool,
    pub http: reqwest::Client,
    pub slots: Arc<Slots>,
    pub login_limiter: Arc<LoginLimiter>,
    pub updates: Arc<updates::Cache>,
}

impl AppState {
    pub async fn new(cfg: Arc<Config>, db: SqlitePool) -> anyhow::Result<Self> {
        let model = store::model_settings(&db, &cfg).await?;
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .pool_idle_timeout(Duration::from_secs(90))
            .tcp_nodelay(true)
            .build()?;
        Ok(Self {
            slots: Arc::new(Slots::new(model.parallel as usize)),
            cfg,
            db,
            http,
            login_limiter: Arc::new(LoginLimiter::default()),
            updates: Arc::new(updates::Cache::default()),
        })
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
