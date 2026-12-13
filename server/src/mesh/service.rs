//! What Quill does with a DM from the radio: link a radio to an account,
//! answer a linked family member in one message, or ignore everyone else.
//!
//! [`route`] decides from the database alone (and is tested that way);
//! [`run`] carries it out, which for questions means the chat engine.

use std::{
    collections::HashMap,
    sync::{mpsc::Sender, Arc, Mutex},
    time::{Duration, Instant},
};

use rand::Rng;
use sqlx::SqlitePool;
use tokio::sync::mpsc::UnboundedReceiver;

use super::{
    radio::{Cmd, Dm, KeyPrefix},
    shape,
};
use crate::{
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

pub const HELP: &str = "Ask me anything and I'll answer in one short message. \
    NEW starts a fresh chat. Long answers are best in the Quill app.";

/// Six-digit codes that link a radio to the account that asked for one.
#[derive(Default)]
pub struct LinkCodes {
    /// code -> (user id, when it was made)
    codes: Mutex<HashMap<String, (String, Instant)>>,
    /// radio -> (tries, since when)
    tries: Mutex<HashMap<KeyPrefix, (u32, Instant)>>,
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
    Answer { user: Box<User>, chat_id: String },
}

#[derive(sqlx::FromRow)]
struct Link {
    user_id: String,
    chat_id: Option<String>,
}

pub async fn route(db: &SqlitePool, codes: &LinkCodes, dm: &Dm) -> sqlx::Result<Route> {
    let key = hex::encode(dm.from);
    let text = dm.text.trim();
    let link: Option<Link> = sqlx::query_as("SELECT user_id, chat_id FROM mesh_links WHERE key_prefix = ?")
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
            tracing::info!("mesh: radio {key} linked to {}", user.username);
            return Ok(Route::Reply(format!("Linked to {}. {HELP}", user.display_name)));
        }
    }
    let Some(link) = link else {
        tracing::info!("mesh: ignoring a DM from {key}, which isn't linked");
        return Ok(Route::Ignore);
    };
    sqlx::query("UPDATE mesh_links SET last_heard = ? WHERE key_prefix = ?").bind(now()).bind(&key).execute(db).await?;
    let user = store::user_by_id(db, &link.user_id).await?;
    // Kids' access comes with parent controls; until then, grown-ups only.
    if !user.role.is_grown_up() {
        return Ok(Route::Ignore);
    }
    match text.to_ascii_uppercase().as_str() {
        "" => return Ok(Route::Ignore),
        "NEW" => {
            sqlx::query("UPDATE mesh_links SET chat_id = NULL WHERE key_prefix = ?").bind(&key).execute(db).await?;
            return Ok(Route::Reply("New chat started. What's on your mind?".into()));
        }
        "HELP" | "?" => return Ok(Route::Reply(HELP.into())),
        _ => {}
    }

    // Carry on the radio's chat unless it's gone or gone quiet.
    let current = match link.chat_id {
        Some(id) => store::own_chat(db, &user.id, &id).await.ok().filter(|c| c.updated_at >= now() - NEW_CHAT_AFTER),
        None => None,
    };
    let chat_id = match current {
        Some(c) => c.id,
        None => {
            let c = store::create_chat(db, &user.id, &title_from(text)).await?;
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
    Ok(Route::Answer { user: Box::new(user), chat_id })
}

fn send(outbox: &Sender<Cmd>, to: KeyPrefix, text: &str) {
    let _ = outbox.send(Cmd::text(to, text));
}

/// Answers DMs as they come. One radio's messages are handled in order;
/// different radios don't wait for each other (the model's slots do the queueing).
pub async fn run(s: AppState, mut inbox: UnboundedReceiver<Dm>, outbox: Sender<Cmd>) {
    let turns: Arc<Mutex<HashMap<KeyPrefix, Arc<tokio::sync::Mutex<()>>>>> = Arc::default();
    while let Some(dm) = inbox.recv().await {
        let turn = turns.lock().unwrap().entry(dm.from).or_default().clone();
        let (s, outbox) = (s.clone(), outbox.clone());
        tokio::spawn(async move {
            let _turn = turn.lock().await;
            handle(&s, &dm, &outbox).await;
        });
    }
}

async fn handle(s: &AppState, dm: &Dm, outbox: &Sender<Cmd>) {
    let (user, chat_id) = match route(&s.db, &s.mesh_codes, dm).await {
        Ok(Route::Ignore) => return,
        Ok(Route::Reply(text)) => return send(outbox, dm.from, &text),
        Ok(Route::Answer { user, chat_id }) => (user, chat_id),
        Err(e) => {
            tracing::warn!("mesh: handling a DM: {e}");
            return send(outbox, dm.from, "Sorry, something went wrong on the Quill server.");
        }
    };
    // Say so when the model is busy, so they know the message arrived.
    if s.slots.busy() >= s.slots.total() {
        let ahead = s.slots.waiting();
        let note = if ahead == 0 { "Queued, you're next.".to_string() } else { format!("Queued, {ahead} ahead of you.") };
        send(outbox, dm.from, &note);
    }
    let reply = match crate::routes::generate_for_mesh(s, &user, &chat_id).await {
        Ok(r) if !r.trim().is_empty() => shape::fit(s, &r).await,
        Ok(_) => "Sorry, I couldn't come up with an answer. Try asking another way.".into(),
        Err(e) => {
            tracing::warn!("mesh: answering {}: {e}", user.username);
            "Sorry, Quill couldn't answer just now. Try again in a bit.".into()
        }
    };
    send(outbox, dm.from, &reply);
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

        let Route::Answer { user, chat_id } = route(&db, &codes, &dm(RADIO, "  Where's the spare key?  ")).await.unwrap() else { panic!() };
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
