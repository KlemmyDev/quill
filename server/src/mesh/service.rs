//! What Quill does with a DM from the radio: link a radio to an account,
//! answer a linked family member, or ignore everyone else.
//!
//! [`route`] decides from the database alone (and is tested that way);
//! [`run`] carries it out, which for questions means the chat engine.
//! Long answers go out a few parts at a time ([`send_parts`]); the rest
//! waits in `mesh_pending` for MORE.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use rand::Rng;
use sqlx::SqlitePool;
use tokio::sync::mpsc::UnboundedReceiver;

use super::{
    courier::{Courier, Delivery},
    radio::{Dm, KeyPrefix, RadioEvent},
    settings::{MeshSettings, RadioStatus},
    shape,
};
use crate::{
    limits,
    prompts::Mesh,
    state::AppState,
    store::{self, NewMessage, User},
    util::{now, title_from},
};

/// How long a link code works.
pub const CODE_LIFETIME: Duration = Duration::from_secs(600);
/// Wrong or stale codes one radio may try per hour.
const CODE_TRIES: u32 = 5;
/// A radio's messages start a new chat after this long without one.
const NEW_CHAT_AFTER: i64 = 6 * 3600;

/// Parts sent on their own before waiting for MORE.
pub const AUTO_PARTS: usize = 3;
/// The same after LONG.
pub const LONG_PARTS: usize = 6;
/// How long held-back parts wait for MORE.
const PENDING_FOR: i64 = 24 * 3600;
/// Quiet between parts, leaving air for other nodes.
#[cfg(not(test))]
const GAP: Duration = Duration::from_secs(2);
#[cfg(test)]
const GAP: Duration = Duration::from_millis(1);

pub const HELP: &str = "Ask anything. MORE sends the rest of a long answer, STOP drops it, \
    LONG allows a longer one, NEW starts a fresh chat.";
const LIMIT_NOTE: &str = "That's today's mesh limit. The full answers are in the Quill app, and MORE works again tomorrow.";

/// Six-digit codes that link a radio to the account that asked for one.
#[derive(Default)]
pub struct LinkCodes {
    /// code -> (user id, when it was made)
    codes: Mutex<HashMap<String, (String, Instant)>>,
    /// radio -> (tries, since when)
    tries: Mutex<HashMap<KeyPrefix, (u32, Instant)>>,
    /// Unlinked radios that messaged Quill: radio -> (messages, last one).
    strangers: Mutex<HashMap<KeyPrefix, (u32, i64)>>,
}

/// An unlinked radio that has been messaging Quill, for the admin page.
#[derive(Debug, serde::Serialize)]
pub struct Stranger {
    pub key: String,
    pub messages: u32,
    pub last: i64,
}

impl LinkCodes {
    /// A fresh code for this person; any older one of theirs stops working.
    pub fn issue(&self, user_id: &str) -> String {
        let mut codes = self.codes.lock().unwrap();
        codes.retain(|_, (uid, at)| uid != user_id && at.elapsed() < CODE_LIFETIME);
        let mut rng = rand::thread_rng();
        loop {
            let code = format!("{:06}", rng.gen_range(0..1_000_000));
            if !codes.contains_key(&code) {
                codes.insert(code.clone(), (user_id.to_string(), Instant::now()));
                return code;
            }
        }
    }

    /// The account a code belongs to, if it's still good. Each code works once.
    fn redeem(&self, code: &str) -> Option<String> {
        let (uid, at) = self.codes.lock().unwrap().remove(code)?;
        (at.elapsed() < CODE_LIFETIME).then_some(uid)
    }

    /// Notes a DM from a radio that isn't linked.
    fn stranger(&self, from: KeyPrefix) {
        let mut all = self.strangers.lock().unwrap();
        let e = all.entry(from).or_insert((0, 0));
        e.0 += 1;
        e.1 = now();
        // Keep the list from growing without end on a busy mesh.
        if all.len() > 200 {
            if let Some(oldest) = all.iter().min_by_key(|(_, v)| v.1).map(|(k, _)| *k) {
                all.remove(&oldest);
            }
        }
    }

    /// Unlinked radios that messaged Quill, most recent first.
    pub fn strangers(&self) -> Vec<Stranger> {
        let mut out: Vec<Stranger> =
            self.strangers.lock().unwrap().iter().map(|(k, &(messages, last))| Stranger { key: hex::encode(k), messages, last }).collect();
        out.sort_by_key(|s| std::cmp::Reverse(s.last));
        out
    }

    /// Counts a try from this radio; false once it has used up its tries.
    fn allow_try(&self, from: KeyPrefix) -> bool {
        let mut tries = self.tries.lock().unwrap();
        let e = tries.entry(from).or_insert((0, Instant::now()));
        if e.1.elapsed() >= Duration::from_secs(3600) {
            *e = (0, Instant::now());
        }
        e.0 += 1;
        e.0 <= CODE_TRIES
    }
}

fn is_code(text: &str) -> bool {
    text.len() == 6 && text.bytes().all(|b| b.is_ascii_digit())
}

/// What a DM gets.
#[derive(Debug)]
pub enum Route {
    /// Not from a linked radio (or nothing to do): no reply at all.
    Ignore,
    /// A fixed reply, such as "Linked".
    Reply(String),
    /// A question, already saved to this chat: answer it with the model.
    /// `long`: they sent LONG, so the answer may use more parts.
    Answer { user: Box<User>, chat_id: String, long: bool },
    /// MORE: send the next held-back parts.
    More { user: Box<User> },
}

#[derive(sqlx::FromRow)]
struct Link {
    user_id: String,
    chat_id: Option<String>,
    long_next: bool,
}

/// The first word, if it's LONG, and the rest.
fn strip_long(text: &str) -> Option<&str> {
    let (word, rest) = text.split_once(char::is_whitespace).unwrap_or((text, ""));
    word.eq_ignore_ascii_case("LONG").then(|| rest.trim())
}

pub async fn route(db: &SqlitePool, codes: &LinkCodes, dm: &Dm) -> sqlx::Result<Route> {
    let key = hex::encode(dm.from);
    let text = dm.text.trim();
    let link: Option<Link> = sqlx::query_as("SELECT user_id, chat_id, long_next FROM mesh_links WHERE key_prefix = ?")
        .bind(&key)
        .fetch_optional(db)
        .await?;

    if is_code(text) && codes.allow_try(dm.from) {
        if let Some(user_id) = codes.redeem(text) {
            let user = store::user_by_id(db, &user_id).await?;
            sqlx::query(
                "INSERT INTO mesh_links (key_prefix, user_id, chat_id, linked_at, last_heard) VALUES (?, ?, NULL, ?, ?)
                 ON CONFLICT(key_prefix) DO UPDATE SET user_id = excluded.user_id, chat_id = NULL,
                     linked_at = excluded.linked_at, last_heard = excluded.last_heard",
            )
            .bind(&key)
            .bind(&user.id)
            .bind(now())
            .bind(now())
            .execute(db)
            .await?;
            // Parts held for whoever had this radio before aren't theirs.
            sqlx::query("DELETE FROM mesh_pending WHERE key_prefix = ?").bind(&key).execute(db).await?;
            codes.strangers.lock().unwrap().remove(&dm.from);
            tracing::info!("mesh: radio {key} linked to {}", user.username);
            return Ok(Route::Reply(format!("Linked to {}. {HELP}", user.display_name)));
        }
    }
    let Some(link) = link else {
        tracing::info!("mesh: ignoring a DM from {key}, which isn't linked");
        codes.stranger(dm.from);
        return Ok(Route::Ignore);
    };
    sqlx::query("UPDATE mesh_links SET last_heard = ? WHERE key_prefix = ?").bind(now()).bind(&key).execute(db).await?;
    let user = store::user_by_id(db, &link.user_id).await?;
    // Kids use the mesh only once a parent has turned it on.
    let kid = !user.role.is_grown_up();
    if kid {
        let allowed: bool = sqlx::query_scalar("SELECT mesh_allowed FROM users WHERE id = ?").bind(&user.id).fetch_one(db).await?;
        if !allowed {
            tracing::info!("mesh: ignoring {key}: mesh is off for {}", user.username);
            return Ok(Route::Ignore);
        }
    }
    match text.to_ascii_uppercase().as_str() {
        "" => return Ok(Route::Ignore),
        "NEW" => {
            sqlx::query("UPDATE mesh_links SET chat_id = NULL WHERE key_prefix = ?").bind(&key).execute(db).await?;
            return Ok(Route::Reply("New chat started. What's on your mind?".into()));
        }
        "HELP" | "?" => return Ok(Route::Reply(HELP.into())),
        "MORE" => return Ok(Route::More { user: Box::new(user) }),
        "STOP" => {
            sqlx::query("DELETE FROM mesh_pending WHERE key_prefix = ?").bind(&key).execute(db).await?;
            return Ok(Route::Reply("OK, stopped. The full answer is in the Quill app.".into()));
        }
        "LONG" => {
            sqlx::query("UPDATE mesh_links SET long_next = 1 WHERE key_prefix = ?").bind(&key).execute(db).await?;
            return Ok(Route::Reply(format!("OK, your next answer can be up to {LONG_PARTS} parts.")));
        }
        _ => {}
    }
    // "LONG how do I ..." asks with more room in one go.
    let (text, long) = match strip_long(text) {
        Some(rest) => (rest, true),
        None => (text, link.long_next),
    };
    // Kids' time limits apply here as in the app.
    if kid {
        let st = limits::status(db, &user.id).await;
        if !st.open {
            let back = st.back.unwrap_or_else(|| "later".into());
            return Ok(Route::Reply(format!("Quill is resting. You can use Quill again {back}.")));
        }
        limits::record(db, &user.id).await?;
    }
    if long {
        sqlx::query("UPDATE mesh_links SET long_next = 0 WHERE key_prefix = ?").bind(&key).execute(db).await?;
    }
    // A new question replaces whatever was held back from the last answer.
    sqlx::query("DELETE FROM mesh_pending WHERE key_prefix = ?").bind(&key).execute(db).await?;

    // Carry on the radio's chat unless it's gone or gone quiet.
    let current = match link.chat_id {
        Some(id) => store::own_chat(db, &user.id, &id).await.ok().filter(|c| c.updated_at >= now() - NEW_CHAT_AFTER),
        None => None,
    };
    let chat_id = match current {
        Some(c) => c.id,
        None => {
            let c = store::create_chat(db, &user.id, &title_from(text)).await?;
            sqlx::query("UPDATE chats SET via_mesh = 1 WHERE id = ?").bind(&c.id).execute(db).await?;
            sqlx::query("UPDATE mesh_links SET chat_id = ? WHERE key_prefix = ?").bind(&c.id).bind(&key).execute(db).await?;
            c.id
        }
    };
    store::add_message(db, NewMessage {
        chat_id: &chat_id,
        role: "user",
        content: text,
        reasoning: None,
        status: "done",
        tokens: None,
        memories: None,
        attachments: None,
    })
    .await?;
    Ok(Route::Answer { user: Box::new(user), chat_id, long })
}

// ---------- Held-back parts and the daily cap ----------

#[derive(sqlx::FromRow)]
struct PendingRow {
    parts: String,
    next: i64,
    message_id: Option<String>,
}

/// The parts of a radio's last answer, the first not yet sent, and the reply they came from.
#[derive(Debug, PartialEq)]
struct Pending {
    parts: Vec<String>,
    next: usize,
    message_id: Option<String>,
}

async fn pending(db: &SqlitePool, key: &str) -> sqlx::Result<Option<Pending>> {
    let row: Option<PendingRow> = sqlx::query_as("SELECT parts, next, message_id FROM mesh_pending WHERE key_prefix = ? AND expires_at > ?")
        .bind(key)
        .bind(now())
        .fetch_optional(db)
        .await?;
    Ok(row.and_then(|r| Some(Pending { parts: serde_json::from_str(&r.parts).ok()?, next: r.next as usize, message_id: r.message_id })))
}

/// Keeps parts from `next` on for MORE, or forgets them when all went out.
async fn hold(db: &SqlitePool, key: &str, parts: &[String], next: usize, message_id: Option<&str>) -> sqlx::Result<()> {
    if next >= parts.len() {
        sqlx::query("DELETE FROM mesh_pending WHERE key_prefix = ?").bind(key).execute(db).await?;
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO mesh_pending (key_prefix, parts, next, expires_at, message_id) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key_prefix) DO UPDATE SET parts = excluded.parts, next = excluded.next,
             expires_at = excluded.expires_at, message_id = excluded.message_id",
    )
    .bind(key)
    .bind(serde_json::to_string(parts).unwrap_or_default())
    .bind(next as i64)
    .bind(now() + PENDING_FOR)
    .bind(message_id)
    .execute(db)
    .await?;
    Ok(())
}

enum Budget {
    Ok,
    /// Out of parts today; `tell` the first time.
    Spent { tell: bool },
}

/// Counts one answer part against today's cap, if there's room.
async fn spend(db: &SqlitePool, user_id: &str, daily: i64) -> sqlx::Result<Budget> {
    let day = now().div_euclid(86_400);
    sqlx::query("INSERT OR IGNORE INTO mesh_daily (user_id, day) VALUES (?, ?)").bind(user_id).bind(day).execute(db).await?;
    let took = sqlx::query("UPDATE mesh_daily SET parts = parts + 1 WHERE user_id = ? AND day = ? AND parts < ?")
        .bind(user_id)
        .bind(day)
        .bind(daily)
        .execute(db)
        .await?;
    if took.rows_affected() == 1 {
        return Ok(Budget::Ok);
    }
    let told = sqlx::query("UPDATE mesh_daily SET told = 1 WHERE user_id = ? AND day = ? AND told = 0")
        .bind(user_id)
        .bind(day)
        .execute(db)
        .await?;
    Ok(Budget::Spent { tell: told.rows_affected() == 1 })
}

/// Where an answer's parts go.
pub struct Outgoing<'a> {
    pub db: &'a SqlitePool,
    pub courier: &'a Courier,
    pub to: KeyPrefix,
    pub user_id: &'a str,
    /// Set when STOP comes in, to stop between parts.
    pub stop: &'a AtomicBool,
    /// Answer parts this person may be sent per day.
    pub daily: i64,
    /// The saved reply the parts come from, to record what went over the air.
    pub message_id: Option<&'a str>,
}

/// Sends `parts[from..]`, at most `allowance` of them, one at a time and each
/// only after the last was acknowledged. Whatever doesn't go out (allowance,
/// a lost part, STOP, the daily cap) is kept for MORE. Returns how many went.
pub async fn send_parts(out: &Outgoing<'_>, parts: &[String], from: usize, allowance: usize) -> sqlx::Result<usize> {
    let key = hex::encode(out.to);
    let end = (from + allowance).min(parts.len());
    let mut next = from;
    while next < end && !out.stop.load(Ordering::SeqCst) {
        if let Budget::Spent { tell } = spend(out.db, out.user_id, out.daily).await? {
            tracing::info!("mesh: {key} is out of parts for today");
            if tell {
                out.courier.deliver(out.to, LIMIT_NOTE).await;
            }
            break;
        }
        let more = next + 1 == end && end < parts.len();
        match out.courier.deliver(out.to, &shape::part_text(parts, next, more)).await {
            Delivery::Delivered => next += 1,
            failed => {
                tracing::info!("mesh: part {} of {} to {key} didn't arrive ({failed:?}); holding the rest for MORE", next + 1, parts.len());
                break;
            }
        }
        if next < end {
            tokio::time::sleep(GAP).await;
        }
    }
    hold(out.db, &key, parts, next, out.message_id).await?;
    if let Some(id) = out.message_id {
        let sent = serde_json::json!({ "parts": parts.len(), "sent": next }).to_string();
        sqlx::query("UPDATE messages SET mesh_sent = ? WHERE id = ?").bind(sent).bind(id).execute(out.db).await?;
    }
    Ok(next - from)
}

// ---------- Running it ----------

/// One radio's place in line, and its STOP switch.
#[derive(Default)]
struct Radio {
    turn: tokio::sync::Mutex<()>,
    stop: AtomicBool,
}

/// Answers DMs as they come, and passes the radio's word on sends to the
/// courier. One radio's messages are handled in order; different radios don't
/// wait for each other (the model's slots do the queueing).
pub async fn run(s: AppState, mut inbox: UnboundedReceiver<RadioEvent>, courier: Arc<Courier>) {
    let radios: Arc<Mutex<HashMap<KeyPrefix, Arc<Radio>>>> = Arc::default();
    while let Some(ev) = inbox.recv().await {
        let dm = match ev {
            RadioEvent::Dm(dm) => dm,
            RadioEvent::Ready { name, public_key } => {
                *s.mesh_status.lock().unwrap() =
                    RadioStatus { connected: true, name: Some(name), public_key: Some(public_key), problem: None, since: Some(now()) };
                continue;
            }
            RadioEvent::Down { problem } => {
                let mut st = s.mesh_status.lock().unwrap();
                if st.connected || st.problem.as_deref() != Some(problem.as_str()) {
                    *st = RadioStatus { connected: false, problem: Some(problem), since: Some(now()), ..st.clone() };
                }
                continue;
            }
            other => {
                courier.on_event(&other);
                continue;
            }
        };
        let radio = radios.lock().unwrap().entry(dm.from).or_default().clone();
        // STOP cuts in on an answer that's still going out.
        if dm.text.trim().eq_ignore_ascii_case("STOP") {
            radio.stop.store(true, Ordering::SeqCst);
        }
        let (s, courier) = (s.clone(), courier.clone());
        tokio::spawn(async move {
            let _turn = radio.turn.lock().await;
            handle(&s, &courier, &radio, &dm).await;
        });
    }
}

async fn handle(s: &AppState, courier: &Courier, radio: &Radio, dm: &Dm) {
    let say = |text: String| async move {
        courier.deliver(dm.from, &text).await;
    };
    let settings = match MeshSettings::load(&s.db).await {
        Ok(m) => m,
        Err(e) => return tracing::warn!("mesh: reading settings: {e}"),
    };
    if !settings.enabled {
        return tracing::info!("mesh: MeshChats is switched off; ignoring {}", hex::encode(dm.from));
    }
    let route = match route(&s.db, &s.mesh_codes, dm).await {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!("mesh: handling a DM: {e}");
            return say("Sorry, something went wrong on the Quill server.".into()).await;
        }
    };
    if !matches!(route, Route::Reply(_) | Route::Ignore) {
        radio.stop.store(false, Ordering::SeqCst);
    }
    let result = match route {
        Route::Ignore => Ok(()),
        Route::Reply(text) => {
            say(text).await;
            Ok(())
        }
        Route::More { user } => more(s, courier, radio, dm.from, &user, &settings).await,
        Route::Answer { user, chat_id, long } => {
            let out = Outgoing {
                db: &s.db,
                courier,
                to: dm.from,
                user_id: &user.id,
                stop: &radio.stop,
                daily: settings.daily_for(!user.role.is_grown_up()),
                message_id: None,
            };
            answer(s, out, &user, &chat_id, long).await
        }
    };
    if let Err(e) = result {
        tracing::warn!("mesh: answering {}: {e}", hex::encode(dm.from));
    }
}

async fn more(s: &AppState, courier: &Courier, radio: &Radio, to: KeyPrefix, user: &User, settings: &MeshSettings) -> sqlx::Result<()> {
    let Some(p) = pending(&s.db, &hex::encode(to)).await? else {
        courier.deliver(to, "Nothing more to send. Ask away.").await;
        return Ok(());
    };
    let out = Outgoing {
        db: &s.db,
        courier,
        to,
        user_id: &user.id,
        stop: &radio.stop,
        daily: settings.daily_for(!user.role.is_grown_up()),
        message_id: p.message_id.as_deref(),
    };
    send_parts(&out, &p.parts, p.next, AUTO_PARTS).await.map(drop)
}

async fn answer(s: &AppState, mut out: Outgoing<'_>, user: &User, chat_id: &str, long: bool) -> sqlx::Result<()> {
    let (courier, to) = (out.courier, out.to);
    // Say so when the model is busy, so they know the message arrived.
    if s.slots.busy() >= s.slots.total() {
        let ahead = s.slots.waiting();
        let note = if ahead == 0 { "Queued, you're next.".to_string() } else { format!("Queued, {ahead} ahead of you.") };
        courier.deliver(to, &note).await;
    }
    let (size, allowance) = if long { (Mesh::Long, LONG_PARTS) } else { (Mesh::Short, AUTO_PARTS) };
    let (parts, message_id) = match crate::routes::generate_for_mesh(s, user, chat_id, size).await {
        Ok(Some(saved)) => {
            let cut = saved.content.len() >= crate::routes::mesh_stop_bytes(size);
            (shape::prepare(s, &saved.content, allowance, cut).await, Some(saved.id))
        }
        Ok(None) => (Vec::new(), None),
        Err(e) => {
            tracing::warn!("mesh: answering {}: {e}", user.username);
            courier.deliver(to, "Sorry, Quill couldn't answer just now. Try again in a bit.").await;
            return Ok(());
        }
    };
    if parts.is_empty() {
        courier.deliver(to, "Sorry, I couldn't come up with an answer. Try asking another way.").await;
        return Ok(());
    }
    out.message_id = message_id.as_deref();
    let sent = send_parts(&out, &parts, 0, allowance).await?;
    // Part of it stayed behind: the phone can show the rest.
    if sent < parts.len() {
        crate::push::mesh_held(s, &user.id, chat_id).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{db, store::{NewUser, Role}};

    const RADIO: KeyPrefix = [0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6];
    const STRANGER: KeyPrefix = [1, 2, 3, 4, 5, 6];

    fn dm(from: KeyPrefix, text: &str) -> Dm {
        Dm { from, hops: Some(1), txt_type: 0, timestamp: 0, text: text.into(), snr: None }
    }

    async fn user(db: &SqlitePool, dir: &std::path::Path, name: &str, role: Role) -> User {
        store::create_user(db, dir, NewUser {
            username: name,
            display_name: name,
            role,
            password_hash: "x",
            must_change_password: false,
            age: None,
            homework_style: None,
            color: "#000000",
        })
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn linking_by_code_then_asking() {
        let db = db::open_memory().await;
        let dir = tempfile::tempdir().unwrap();
        let mom = user(&db, dir.path(), "Mom", Role::Parent).await;
        let codes = LinkCodes::default();

        // Unlinked radios get nothing, codes or not.
        assert!(matches!(route(&db, &codes, &dm(STRANGER, "hello")).await.unwrap(), Route::Ignore));
        assert!(matches!(route(&db, &codes, &dm(STRANGER, "000000")).await.unwrap(), Route::Ignore));

        let code = codes.issue(&mom.id);
        let Route::Reply(r) = route(&db, &codes, &dm(RADIO, &code)).await.unwrap() else { panic!("not linked") };
        assert!(r.starts_with("Linked to Mom."));
        // A code works once.
        assert!(codes.redeem(&code).is_none());

        let Route::Answer { user, chat_id, .. } = route(&db, &codes, &dm(RADIO, "  Where's the spare key?  ")).await.unwrap() else { panic!() };
        assert_eq!(user.id, mom.id);
        let msgs = store::messages(&db, &chat_id).await.unwrap();
        assert_eq!((msgs.len(), msgs[0].content.as_str()), (1, "Where's the spare key?"));
        let chat = store::own_chat(&db, &mom.id, &chat_id).await.unwrap();
        assert_eq!(chat.title, "Where's the spare key?");

        // The next question carries on the same chat; NEW starts another.
        let Route::Answer { chat_id: again, .. } = route(&db, &codes, &dm(RADIO, "And the car key?")).await.unwrap() else { panic!() };
        assert_eq!(again, chat_id);
        assert!(matches!(route(&db, &codes, &dm(RADIO, "new")).await.unwrap(), Route::Reply(_)));
        let Route::Answer { chat_id: fresh, .. } = route(&db, &codes, &dm(RADIO, "Weather?")).await.unwrap() else { panic!() };
        assert_ne!(fresh, chat_id);
        assert!(matches!(route(&db, &codes, &dm(RADIO, "HELP")).await.unwrap(), Route::Reply(t) if t == HELP));
    }

    #[tokio::test]
    async fn a_deleted_or_quiet_chat_is_not_reused() {
        let db = db::open_memory().await;
        let dir = tempfile::tempdir().unwrap();
        let dad = user(&db, dir.path(), "Dad", Role::Admin).await;
        let codes = LinkCodes::default();
        let code = codes.issue(&dad.id);
        route(&db, &codes, &dm(RADIO, &code)).await.unwrap();

        let Route::Answer { chat_id: first, .. } = route(&db, &codes, &dm(RADIO, "one")).await.unwrap() else { panic!() };
        sqlx::query("UPDATE chats SET updated_at = ? WHERE id = ?").bind(now() - NEW_CHAT_AFTER - 60).bind(&first).execute(&db).await.unwrap();
        let Route::Answer { chat_id: second, .. } = route(&db, &codes, &dm(RADIO, "two")).await.unwrap() else { panic!() };
        assert_ne!(first, second, "quiet for 6 hours: new chat");

        sqlx::query("DELETE FROM chats WHERE id = ?").bind(&second).execute(&db).await.unwrap();
        let Route::Answer { chat_id: third, .. } = route(&db, &codes, &dm(RADIO, "three")).await.unwrap() else { panic!() };
        assert_ne!(second, third, "deleted: new chat");
    }

    #[tokio::test]
    async fn kids_and_spent_codes_get_nothing() {
        let db = db::open_memory().await;
        let dir = tempfile::tempdir().unwrap();
        let kid = user(&db, dir.path(), "Leo", Role::Kid).await;
        let codes = LinkCodes::default();
        let code = codes.issue(&kid.id);
        route(&db, &codes, &dm(RADIO, &code)).await.unwrap();
        assert!(matches!(route(&db, &codes, &dm(RADIO, "hi")).await.unwrap(), Route::Ignore));

        // Five wrong guesses use up a radio's tries, even with a good code after.
        let mom = user(&db, dir.path(), "Mom", Role::Parent).await;
        for _ in 0..CODE_TRIES {
            route(&db, &codes, &dm(STRANGER, "123456")).await.unwrap();
        }
        let good = codes.issue(&mom.id);
        assert!(matches!(route(&db, &codes, &dm(STRANGER, &good)).await.unwrap(), Route::Ignore));
    }

    async fn linked(db: &SqlitePool, dir: &std::path::Path, name: &str) -> User {
        let u = user(db, dir, name, Role::Parent).await;
        sqlx::query("INSERT INTO mesh_links (key_prefix, user_id, linked_at) VALUES (?, ?, 0)")
            .bind(hex::encode(RADIO))
            .bind(&u.id)
            .execute(db)
            .await
            .unwrap();
        u
    }

    #[tokio::test]
    async fn more_stop_and_long() {
        let db = db::open_memory().await;
        let dir = tempfile::tempdir().unwrap();
        let mom = linked(&db, dir.path(), "Mom").await;
        let codes = LinkCodes::default();
        let key = hex::encode(RADIO);
        let parts: Vec<String> = vec!["a".into(), "b".into(), "c".into()];

        assert!(matches!(route(&db, &codes, &dm(RADIO, "more")).await.unwrap(), Route::More { user } if user.id == mom.id));
        hold(&db, &key, &parts, 1, None).await.unwrap();
        assert_eq!(pending(&db, &key).await.unwrap(), Some(Pending { parts: parts.clone(), next: 1, message_id: None }));
        assert!(matches!(route(&db, &codes, &dm(RADIO, "STOP")).await.unwrap(), Route::Reply(_)));
        assert_eq!(pending(&db, &key).await.unwrap(), None);

        // A new question drops what was held back from the last answer.
        hold(&db, &key, &parts, 1, None).await.unwrap();
        let Route::Answer { long, .. } = route(&db, &codes, &dm(RADIO, "Next question")).await.unwrap() else { panic!() };
        assert!(!long);
        assert_eq!(pending(&db, &key).await.unwrap(), None);

        // LONG on its own is for the next answer only.
        assert!(matches!(route(&db, &codes, &dm(RADIO, "Long")).await.unwrap(), Route::Reply(t) if t.contains("6 parts")));
        let Route::Answer { long, .. } = route(&db, &codes, &dm(RADIO, "Tell me about tides")).await.unwrap() else { panic!() };
        assert!(long);
        let Route::Answer { long, .. } = route(&db, &codes, &dm(RADIO, "And the moon?")).await.unwrap() else { panic!() };
        assert!(!long);

        // "LONG <question>" in one go; the question is saved without the word.
        let Route::Answer { long, chat_id, .. } = route(&db, &codes, &dm(RADIO, "LONG how do tides work")).await.unwrap() else { panic!() };
        assert!(long);
        let msgs = store::messages(&db, &chat_id).await.unwrap();
        assert_eq!(msgs.last().unwrap().content, "how do tides work");

        // Expired parts are gone.
        hold(&db, &key, &parts, 0, None).await.unwrap();
        sqlx::query("UPDATE mesh_pending SET expires_at = 1").execute(&db).await.unwrap();
        assert_eq!(pending(&db, &key).await.unwrap(), None);
    }

    fn five_parts() -> Vec<String> {
        (1..=5).map(|i| format!("Part {i}.")).collect()
    }

    #[tokio::test]
    async fn sends_three_parts_then_the_rest_on_more() {
        let db = db::open_memory().await;
        let dir = tempfile::tempdir().unwrap();
        let mom = linked(&db, dir.path(), "Mom").await;
        let (courier, sent) = super::super::courier::fake_radio(|_, _| true);
        let stop = AtomicBool::new(false);
        let out = Outgoing { db: &db, courier: &courier, to: RADIO, user_id: &mom.id, stop: &stop, daily: 10, message_id: None };
        let parts = five_parts();

        assert_eq!(send_parts(&out, &parts, 0, AUTO_PARTS).await.unwrap(), 3);
        let texts = |log: &[(u8, String)]| log.iter().map(|(_, t)| t.clone()).collect::<Vec<_>>();
        assert_eq!(texts(&sent.lock().unwrap()), vec!["1/5 Part 1.", "2/5 Part 2.", "3/5 Part 3. (MORE)"]);
        let Pending { parts: held, next, .. } = pending(&db, &hex::encode(RADIO)).await.unwrap().unwrap();
        assert_eq!((held, next), (parts.clone(), 3));

        assert_eq!(send_parts(&out, &parts, next, AUTO_PARTS).await.unwrap(), 2);
        assert_eq!(texts(&sent.lock().unwrap())[3..], ["4/5 Part 4.", "5/5 Part 5."]);
        assert_eq!(pending(&db, &hex::encode(RADIO)).await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_lost_part_or_stop_holds_the_rest() {
        let db = db::open_memory().await;
        let dir = tempfile::tempdir().unwrap();
        let mom = linked(&db, dir.path(), "Mom").await;
        let (courier, sent) = super::super::courier::fake_radio(|_, text| !text.starts_with("2/5"));
        let stop = AtomicBool::new(false);
        let out = Outgoing { db: &db, courier: &courier, to: RADIO, user_id: &mom.id, stop: &stop, daily: 10, message_id: None };
        let parts = five_parts();

        assert_eq!(send_parts(&out, &parts, 0, AUTO_PARTS).await.unwrap(), 1);
        let attempts: Vec<u8> = sent.lock().unwrap().iter().filter(|(_, t)| t.starts_with("2/5")).map(|(a, _)| *a).collect();
        assert_eq!(attempts, vec![0, 1, 2], "two retries, then give up");
        assert_eq!(pending(&db, &hex::encode(RADIO)).await.unwrap().map(|p| p.next), Some(1), "MORE resumes at the lost part");

        stop.store(true, Ordering::SeqCst);
        let before = sent.lock().unwrap().len();
        assert_eq!(send_parts(&out, &parts, 1, AUTO_PARTS).await.unwrap(), 0);
        assert_eq!(sent.lock().unwrap().len(), before);
    }

    #[tokio::test]
    async fn the_daily_cap_holds_parts_and_says_so_once() {
        let db = db::open_memory().await;
        let dir = tempfile::tempdir().unwrap();
        let mom = linked(&db, dir.path(), "Mom").await;
        sqlx::query("INSERT INTO mesh_daily (user_id, day, parts) VALUES (?, ?, ?)")
            .bind(&mom.id)
            .bind(now().div_euclid(86_400))
            .bind(9)
            .execute(&db)
            .await
            .unwrap();
        let (courier, sent) = super::super::courier::fake_radio(|_, _| true);
        let stop = AtomicBool::new(false);
        let out = Outgoing { db: &db, courier: &courier, to: RADIO, user_id: &mom.id, stop: &stop, daily: 10, message_id: None };
        let parts = five_parts();

        assert_eq!(send_parts(&out, &parts, 0, AUTO_PARTS).await.unwrap(), 1);
        assert_eq!(send_parts(&out, &parts, 1, AUTO_PARTS).await.unwrap(), 0);
        let log: Vec<String> = sent.lock().unwrap().iter().map(|(_, t)| t.clone()).collect();
        assert_eq!(log, vec!["1/5 Part 1.".to_string(), LIMIT_NOTE.to_string()]);
        assert_eq!(pending(&db, &hex::encode(RADIO)).await.unwrap().map(|p| p.next), Some(1));
    }

    #[tokio::test]
    async fn kids_need_a_parent_yes_and_respect_their_time() {
        let db = db::open_memory().await;
        let dir = tempfile::tempdir().unwrap();
        let kid = user(&db, dir.path(), "Leo", Role::Kid).await;
        let codes = LinkCodes::default();
        let code = codes.issue(&kid.id);
        assert!(matches!(route(&db, &codes, &dm(RADIO, &code)).await.unwrap(), Route::Reply(_)), "a parent's code links the kid's radio");
        assert!(matches!(route(&db, &codes, &dm(RADIO, "hi")).await.unwrap(), Route::Ignore), "off until a parent says yes");

        sqlx::query("UPDATE users SET mesh_allowed = 1 WHERE id = ?").bind(&kid.id).execute(&db).await.unwrap();
        let open = limits::Limits { on: false, ..Default::default() };
        limits::set(&db, &kid.id, &open).await.unwrap();
        let Route::Answer { user, chat_id, .. } = route(&db, &codes, &dm(RADIO, "how far is the moon")).await.unwrap() else { panic!() };
        assert_eq!(user.id, kid.id);
        assert!(store::own_chat(&db, &kid.id, &chat_id).await.unwrap().via_mesh, "the app labels it");

        // Out of time: Quill says when they can come back, and doesn't save the question.
        let tight = limits::Limits {
            on: true,
            school: limits::Window { from: "00:00".into(), until: "23:59".into(), minutes: 1 },
            weekend: limits::Window { from: "00:00".into(), until: "23:59".into(), minutes: 1 },
        };
        limits::set(&db, &kid.id, &tight).await.unwrap();
        sqlx::query("UPDATE kid_time SET seconds = 99999 WHERE user_id = ?").bind(&kid.id).execute(&db).await.unwrap();
        let before = store::messages(&db, &chat_id).await.unwrap().len();
        assert!(matches!(route(&db, &codes, &dm(RADIO, "one more?")).await.unwrap(), Route::Reply(t) if t.starts_with("Quill is resting.")));
        assert_eq!(store::messages(&db, &chat_id).await.unwrap().len(), before);
    }

    #[tokio::test]
    async fn the_reply_records_what_went_over_the_air() {
        let db = db::open_memory().await;
        let dir = tempfile::tempdir().unwrap();
        let mom = linked(&db, dir.path(), "Mom").await;
        let chat = store::create_chat(&db, &mom.id, "t").await.unwrap();
        let reply = store::add_message(&db, NewMessage {
            chat_id: &chat.id,
            role: "assistant",
            content: "x",
            reasoning: None,
            status: "done",
            tokens: None,
            memories: None,
            attachments: None,
        })
        .await
        .unwrap();
        let (courier, _) = super::super::courier::fake_radio(|_, _| true);
        let stop = AtomicBool::new(false);
        let out = Outgoing { db: &db, courier: &courier, to: RADIO, user_id: &mom.id, stop: &stop, daily: 10, message_id: Some(&reply.id) };
        let parts = five_parts();
        let sent_of = || async {
            sqlx::query_scalar::<_, Option<String>>("SELECT mesh_sent FROM messages WHERE id = ?").bind(&reply.id).fetch_one(&db).await.unwrap()
        };

        send_parts(&out, &parts, 0, AUTO_PARTS).await.unwrap();
        assert_eq!(sent_of().await.as_deref(), Some(r#"{"parts":5,"sent":3}"#));
        let p = pending(&db, &hex::encode(RADIO)).await.unwrap().unwrap();
        assert_eq!(p.message_id.as_deref(), Some(reply.id.as_str()), "MORE knows which reply to update");

        let more = Outgoing { message_id: p.message_id.as_deref(), ..out };
        send_parts(&more, &p.parts, p.next, AUTO_PARTS).await.unwrap();
        assert_eq!(sent_of().await.as_deref(), Some(r#"{"parts":5,"sent":5}"#));
    }

    #[tokio::test]
    async fn unlinked_radios_are_counted_for_the_admin() {
        let db = db::open_memory().await;
        let codes = LinkCodes::default();
        for _ in 0..3 {
            route(&db, &codes, &dm(STRANGER, "anyone there?")).await.unwrap();
        }
        let seen = codes.strangers();
        assert_eq!((seen.len(), seen[0].key.as_str(), seen[0].messages), (1, "010203040506", 3));
    }

    #[test]
    fn a_new_code_replaces_the_old_one() {
        let codes = LinkCodes::default();
        let a = codes.issue("u1");
        let b = codes.issue("u1");
        let other = codes.issue("u2");
        assert!(codes.redeem(&a).is_none() || a == b);
        assert_eq!(codes.redeem(&b).as_deref(), Some("u1"));
        assert_eq!(codes.redeem(&other).as_deref(), Some("u2"));
    }
}
