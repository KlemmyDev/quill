//! When kids can use Quill: allowed hours and a daily allowance, separately
//! for school days (Monday to Friday) and weekends.
//!
//! Time counts while a kid is chatting: each message adds the gap since their
//! last one, up to 5 minutes, and a fresh start counts 2 minutes. So reading a
//! long answer counts, but leaving the iPad on the table doesn't. Days and
//! hours follow the household's time zone (set in setup, from the browser).

use jiff::{civil, tz::TimeZone, Timestamp, Zoned};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::{store, util::now};

const PAUSE: i64 = 300;
const FRESH_START: i64 = 120;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Window {
    /// "16:00"
    pub from: String,
    /// "19:30"
    pub until: String,
    /// Minutes allowed per day; 0 means no daily cap.
    pub minutes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Limits {
    pub on: bool,
    pub school: Window,
    pub weekend: Window,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            on: true,
            school: Window { from: "16:00".into(), until: "19:30".into(), minutes: 60 },
            weekend: Window { from: "09:00".into(), until: "19:30".into(), minutes: 120 },
        }
    }
}

fn parse_hm(s: &str) -> Option<civil::Time> {
    let (h, m) = s.split_once(':')?;
    civil::Time::new(h.parse().ok()?, m.parse().ok()?, 0, 0).ok()
}

impl Limits {
    pub fn validate(&self) -> Result<(), String> {
        for (label, w) in [("School days", &self.school), ("Weekends", &self.weekend)] {
            let (Some(a), Some(b)) = (parse_hm(&w.from), parse_hm(&w.until)) else {
                return Err(format!("{label}: times should look like 16:00."));
            };
            if a >= b {
                return Err(format!("{label}: the start time needs to be before the end time."));
            }
            if !(0..=24 * 60).contains(&w.minutes) {
                return Err(format!("{label}: the daily limit should be between 0 and 24 hours."));
            }
        }
        Ok(())
    }
}

pub async fn get(db: &SqlitePool, user_id: &str) -> Limits {
    store::get_setting(db, &format!("limits:{user_id}"))
        .await
        .ok()
        .flatten()
        .and_then(|v| serde_json::from_str(&v).ok())
        .unwrap_or_default()
}

pub async fn set(db: &SqlitePool, user_id: &str, l: &Limits) -> sqlx::Result<()> {
    store::set_setting(db, &format!("limits:{user_id}"), &serde_json::to_string(l).unwrap_or_default()).await
}

pub async fn time_zone(db: &SqlitePool) -> TimeZone {
    store::get_setting(db, "timezone")
        .await
        .ok()
        .flatten()
        .and_then(|name| TimeZone::get(&name).ok())
        .unwrap_or_else(|| TimeZone::try_system().unwrap_or(TimeZone::UTC))
}

/// Only valid IANA names, e.g. "Australia/Brisbane".
pub fn valid_time_zone(name: &str) -> bool {
    TimeZone::get(name).is_ok()
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Status {
    /// Whether the kid can chat right now.
    pub open: bool,
    /// When they can chat again, in words: "at 4pm", "tomorrow at 4pm".
    pub back: Option<String>,
    /// Minutes left today, when there's a daily cap.
    pub minutes_left: Option<i64>,
    /// Minutes used today.
    pub minutes_used: i64,
}

fn window_for(l: &Limits, day: civil::Date) -> &Window {
    match day.weekday() {
        jiff::civil::Weekday::Saturday | jiff::civil::Weekday::Sunday => &l.weekend,
        _ => &l.school,
    }
}

fn say_time(t: civil::Time) -> String {
    let (h, m) = (t.hour(), t.minute());
    let suffix = if h < 12 { "am" } else { "pm" };
    let h12 = match h % 12 {
        0 => 12,
        x => x,
    };
    if m == 0 { format!("{h12}{suffix}") } else { format!("{h12}:{m:02}{suffix}") }
}

/// Decide whether the kid can chat at `now`, given what they've used today.
/// `granted_until` is the end of extra time a parent gave (a Unix time):
/// until then the kid can chat whatever the hours say.
pub fn status_at(l: &Limits, now: &Zoned, used_seconds: i64, extra_minutes: i64, granted_until: i64) -> Status {
    let minutes_used = used_seconds / 60;
    if !l.on {
        return Status { open: true, back: None, minutes_left: None, minutes_used };
    }
    let left_of_grant = granted_until - now.timestamp().as_second();
    if left_of_grant > 0 {
        return Status { open: true, back: None, minutes_left: Some((left_of_grant + 59) / 60), minutes_used };
    }
    let today = now.date();
    let w = window_for(l, today);
    let (from, until) = (parse_hm(&w.from).unwrap_or(civil::Time::MIN), parse_hm(&w.until).unwrap_or(civil::Time::MAX));
    let t = now.time();
    let cap = (w.minutes > 0).then_some(w.minutes + extra_minutes);
    let left = cap.map(|c| (c - minutes_used).max(0));

    let next_open = |after_today: bool| -> String {
        let day = if after_today { today.tomorrow().unwrap_or(today) } else { today };
        let start = parse_hm(&window_for(l, day).from).unwrap_or(civil::Time::MIN);
        if after_today { format!("tomorrow at {}", say_time(start)) } else { format!("at {}", say_time(start)) }
    };

    if t < from {
        return Status { open: false, back: Some(next_open(false)), minutes_left: left, minutes_used };
    }
    if t >= until || left == Some(0) {
        return Status { open: false, back: Some(next_open(true)), minutes_left: left, minutes_used };
    }
    Status { open: true, back: None, minutes_left: left, minutes_used }
}

async fn today_row(db: &SqlitePool, user_id: &str, day: &str) -> (i64, i64, i64) {
    sqlx::query_as::<_, (i64, i64, i64)>("SELECT seconds, last_at, extra FROM kid_time WHERE user_id = ? AND day = ?")
        .bind(user_id)
        .bind(day)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
        .unwrap_or((0, 0, 0))
}

/// The family's local date `days_ago` days back, as YYYY-MM-DD.
pub async fn local_day(db: &SqlitePool, days_ago: i64) -> String {
    let today = now_in(&time_zone(db).await).date();
    today.checked_sub(jiff::Span::new().days(days_ago)).unwrap_or(today).to_string()
}

fn now_in(tz: &TimeZone) -> Zoned {
    Timestamp::from_second(now()).unwrap_or_else(|_| Timestamp::now()).to_zoned(tz.clone())
}

pub async fn status(db: &SqlitePool, user_id: &str) -> Status {
    let tz = time_zone(db).await;
    let now = now_in(&tz);
    let (seconds, _, extra) = today_row(db, user_id, &now.date().to_string()).await;
    status_at(&get(db, user_id).await, &now, seconds, extra, granted_until(db, user_id).await)
}

/// Count a message towards today's time.
pub async fn record(db: &SqlitePool, user_id: &str) -> sqlx::Result<()> {
    let tz = time_zone(db).await;
    let day = now_in(&tz).date().to_string();
    let t = now();
    let (_, last_at, _) = today_row(db, user_id, &day).await;
    let add = if last_at > 0 && t - last_at <= PAUSE { t - last_at } else { FRESH_START };
    sqlx::query(
        "INSERT INTO kid_time (user_id, day, seconds, last_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, day) DO UPDATE SET seconds = seconds + excluded.seconds, last_at = excluded.last_at",
    )
    .bind(user_id)
    .bind(&day)
    .bind(add)
    .bind(t)
    .execute(db)
    .await?;
    Ok(())
}

async fn granted_until(db: &SqlitePool, user_id: &str) -> i64 {
    store::get_setting(db, &format!("granted_until:{user_id}")).await.ok().flatten().and_then(|v| v.parse().ok()).unwrap_or(0)
}

/// A parent gives extra minutes, starting now (or added to time already given).
pub async fn add_extra(db: &SqlitePool, user_id: &str, minutes: i64) -> sqlx::Result<()> {
    let until = granted_until(db, user_id).await.max(now()) + minutes * 60;
    store::set_setting(db, &format!("granted_until:{user_id}"), &until.to_string()).await?;
    let tz = time_zone(db).await;
    let day = now_in(&tz).date().to_string();
    sqlx::query(
        "INSERT INTO kid_time (user_id, day, seconds, last_at, extra) VALUES (?, ?, 0, 0, ?)
         ON CONFLICT(user_id, day) DO UPDATE SET extra = extra + excluded.extra",
    )
    .bind(user_id)
    .bind(&day)
    .bind(minutes)
    .execute(db)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(date: &str, time: &str) -> Zoned {
        format!("{date}T{time}[Australia/Brisbane]").parse().unwrap()
    }

    #[test]
    fn school_day_hours() {
        let l = Limits::default();
        // 2026-12-14 is a Monday.
        let s = status_at(&l, &at("2026-12-14", "15:00"), 0, 0, 0);
        assert!(!s.open);
        assert_eq!(s.back.as_deref(), Some("at 4pm"));
        assert!(status_at(&l, &at("2026-12-14", "16:30"), 0, 0, 0).open);
        let late = status_at(&l, &at("2026-12-14", "19:45"), 0, 0, 0);
        assert_eq!(late.back.as_deref(), Some("tomorrow at 4pm"));
    }

    #[test]
    fn friday_evening_points_to_the_weekend_start() {
        let l = Limits::default();
        let s = status_at(&l, &at("2026-12-18", "20:00"), 0, 0, 0);
        assert_eq!(s.back.as_deref(), Some("tomorrow at 9am"));
    }

    #[test]
    fn daily_allowance_and_extra_time() {
        let l = Limits::default();
        let used = 60 * 60;
        let s = status_at(&l, &at("2026-12-14", "17:00"), used, 0, 0);
        assert!(!s.open);
        assert_eq!(s.minutes_left, Some(0));
        let s = status_at(&l, &at("2026-12-14", "17:00"), used, 15, 0);
        assert!(s.open);
        assert_eq!(s.minutes_left, Some(15));
    }

    #[test]
    fn extra_time_opens_after_hours() {
        let l = Limits::default();
        let late = at("2026-12-14", "20:00");
        let until = late.timestamp().as_second() + 15 * 60;
        let s = status_at(&l, &late, 0, 0, until);
        assert!(s.open);
        assert_eq!(s.minutes_left, Some(15));
        let later = at("2026-12-14", "20:16");
        assert!(!status_at(&l, &later, 0, 0, until).open);
    }

    #[test]
    fn off_means_always_open() {
        let l = Limits { on: false, ..Limits::default() };
        assert!(status_at(&l, &at("2026-12-14", "03:00"), 99_999, 0, 0).open);
    }

    #[test]
    fn rejects_bad_windows() {
        let mut l = Limits::default();
        l.school.from = "20:00".into();
        assert!(l.validate().is_err());
        l.school.from = "4pm".into();
        assert!(l.validate().is_err());
        assert!(Limits::default().validate().is_ok());
    }
}

/// The last 7 days, today included: seconds used and seconds allowed.
pub async fn week(db: &SqlitePool, user_id: &str) -> (i64, i64) {
    let tz = time_zone(db).await;
    let today = now_in(&tz).date();
    let l = get(db, user_id).await;
    let (mut used, mut allowed) = (0i64, 0i64);
    let mut day = today;
    for _ in 0..7 {
        used += today_row(db, user_id, &day.to_string()).await.0;
        let w = window_for(&l, day);
        allowed += if w.minutes > 0 {
            w.minutes * 60
        } else {
            // No daily cap: the allowed hours are the limit.
            match (parse_hm(&w.from), parse_hm(&w.until)) {
                (Some(a), Some(b)) => (b - a).get_seconds().max(0),
                _ => 0,
            }
        };
        day = day.yesterday().unwrap_or(day);
    }
    (used, if l.on { allowed } else { 0 })
}
