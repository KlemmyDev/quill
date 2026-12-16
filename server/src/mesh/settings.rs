//! The admin's MeshChats settings, kept in the `settings` table, and what the
//! radio is doing right now.

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::store;

/// Defaults for answer parts per person per day.
pub const DAILY_PARTS: i64 = 60;
pub const KID_DAILY_PARTS: i64 = 20;
/// The most the admin can allow per day.
pub const MAX_DAILY_PARTS: i64 = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct MeshSettings {
    /// Off: Quill ignores every DM (the radio stays connected).
    pub enabled: bool,
    /// Answer parts a grown-up can be sent per day.
    pub daily_parts: i64,
    /// The same for kids.
    pub kid_daily_parts: i64,
}

impl Default for MeshSettings {
    fn default() -> Self {
        Self { enabled: true, daily_parts: DAILY_PARTS, kid_daily_parts: KID_DAILY_PARTS }
    }
}

async fn number(db: &SqlitePool, key: &str, default: i64) -> sqlx::Result<i64> {
    Ok(store::get_setting(db, key).await?.and_then(|v| v.parse().ok()).unwrap_or(default))
}

impl MeshSettings {
    pub async fn load(db: &SqlitePool) -> sqlx::Result<Self> {
        let d = Self::default();
        Ok(Self {
            enabled: number(db, "mesh.enabled", 1).await? != 0,
            daily_parts: number(db, "mesh.daily_parts", d.daily_parts).await?,
            kid_daily_parts: number(db, "mesh.kid_daily_parts", d.kid_daily_parts).await?,
        })
    }

    pub async fn save(&self, db: &SqlitePool) -> sqlx::Result<()> {
        store::set_setting(db, "mesh.enabled", if self.enabled { "1" } else { "0" }).await?;
        store::set_setting(db, "mesh.daily_parts", &self.daily_parts.to_string()).await?;
        store::set_setting(db, "mesh.kid_daily_parts", &self.kid_daily_parts.to_string()).await
    }

    /// The day's cap for someone, by whether they're a kid.
    pub fn daily_for(&self, kid: bool) -> i64 {
        if kid { self.kid_daily_parts } else { self.daily_parts }
    }
}

/// What the radio is doing, for the admin page.
#[derive(Debug, Clone, Default, Serialize)]
pub struct RadioStatus {
    pub connected: bool,
    pub name: Option<String>,
    pub public_key: Option<String>,
    /// Why it isn't connected, in the radio thread's words.
    pub problem: Option<String>,
    /// When it last changed, Unix seconds.
    pub since: Option<i64>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    #[tokio::test]
    async fn settings_default_and_round_trip() {
        let db = db::open_memory().await;
        assert_eq!(MeshSettings::load(&db).await.unwrap(), MeshSettings::default());
        let s = MeshSettings { enabled: false, daily_parts: 10, kid_daily_parts: 3 };
        s.save(&db).await.unwrap();
        assert_eq!(MeshSettings::load(&db).await.unwrap(), s);
        assert_eq!((s.daily_for(false), s.daily_for(true)), (10, 3));
    }
}
