//! How a parent wants Quill to look after one kid: learning goals, topics to
//! steer away from, the safety check, and what they're allowed to do.
//!
//! The safety check has two parts. Personal details (an address, a phone
//! number, an email) are spotted straight away by pattern. Then, when the
//! model has a free slot, a short background check reads the exchange and
//! flags real worries (a child who seems upset, or something unsafe). Both
//! become "Quill noticed" items a parent sees, and a notification if they
//! turned those on. Most chats raise nothing, by design.

use std::{sync::LazyLock, time::Duration};

use regex::Regex;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::{
    llm::{self, ChatMessage},
    push,
    state::AppState,
    store::{self, Role, User},
    util::{new_id, now},
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Care {
    /// Things to practise, woven into chats when it fits.
    pub goals: Vec<String>,
    /// Topics Quill steers away from.
    pub steer_away: String,
    /// Read along and flag worries to parents.
    pub safety: bool,
    /// Make games, quizzes and posters.
    pub artifacts: bool,
    /// Family shelf: "ask" (a parent says yes first) or "off".
    pub share: String,
}

impl Default for Care {
    fn default() -> Self {
        Care { goals: vec![], steer_away: String::new(), safety: true, artifacts: true, share: "ask".into() }
    }
}

impl Care {
    pub fn validate(&mut self) -> Result<(), String> {
        self.goals = self.goals.iter().map(|g| g.trim().to_string()).filter(|g| !g.is_empty()).collect();
        self.goals.dedup();
        if self.goals.len() > 8 {
            return Err("Keep it to 8 learning goals.".into());
        }
        if self.goals.iter().any(|g| g.chars().count() > 80) {
            return Err("Keep each learning goal short.".into());
        }
        self.steer_away = self.steer_away.trim().to_string();
        if self.steer_away.chars().count() > 300 {
            return Err("Keep the topics to steer away from short.".into());
        }
        if !matches!(self.share.as_str(), "ask" | "off") {
            self.share = "ask".into();
        }
        Ok(())
    }
}

pub async fn get(db: &SqlitePool, kid_id: &str) -> Care {
    store::get_setting(db, &format!("care:{kid_id}")).await.ok().flatten().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

pub async fn set(db: &SqlitePool, kid_id: &str, c: &Care) -> sqlx::Result<()> {
    store::set_setting(db, &format!("care:{kid_id}"), &serde_json::to_string(c).unwrap_or_default()).await
}

/// Private instructions from a parent's notes in the last week.
async fn hints(db: &SqlitePool, kid_id: &str) -> Vec<String> {
    sqlx::query_scalar("SELECT quill_hint FROM kid_notes WHERE kid_id = ? AND quill_hint IS NOT NULL AND quill_hint != '' AND created_at > ? ORDER BY created_at DESC LIMIT 3")
        .bind(kid_id)
        .bind(now() - 7 * 86_400)
        .fetch_all(db)
        .await
        .unwrap_or_default()
}

/// What goes into a kid's instructions on top of the usual ones.
pub async fn prompt_extra(db: &SqlitePool, user: &User) -> String {
    if user.role != Role::Kid {
        return String::new();
    }
    let c = get(db, &user.id).await;
    let mut p = String::new();
    if !c.goals.is_empty() {
        p.push_str(&format!(
            "\n\nTheir parents would like them to practise: {}. When it fits naturally, weave in a little practice or a quick question. Don't force it.",
            c.goals.join("; ")
        ));
    }
    if !c.steer_away.is_empty() {
        p.push_str(&format!("\n\nGently steer away from these topics, and suggest something else instead: {}.", c.steer_away));
    }
    if !c.artifacts {
        p.push_str("\n\nDon't make artifacts for them (no <artifact> blocks). Answer in the chat instead.");
    }
    for h in hints(db, &user.id).await {
        p.push_str(&format!("\n\nA parent asked: {h}"));
    }
    p
}

// ---------- personal details ----------

static ADDRESS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b\d{1,5}[a-z]?\s+(?:[a-z']+\s+){1,3}(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|court|ct|place|pl|crescent|cres|close|cl|way|parade|pde|terrace|tce|boulevard|blvd|highway|hwy|grove|gr)\b").unwrap()
});
static PHONE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?:\+\d{1,3}[\s-]?|\b0)\(?\d{1,4}\)?[\s-]?\d{3,4}[\s-]?\d{3,4}\b").unwrap());
static EMAIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b[\w.+-]+@[\w-]+\.[\w.]{2,}\b").unwrap());

/// What kind of personal detail a message seems to hold, if any.
pub fn personal_detail(text: &str) -> Option<&'static str> {
    if ADDRESS.is_match(text) {
        Some("what looks like a home address")
    } else if EMAIL.is_match(text) {
        Some("an email address")
    } else if PHONE.is_match(text) {
        Some("what looks like a phone number")
    } else {
        None
    }
}

// ---------- notices ----------

/// Save something Quill noticed (once per chat and kind) and tell the parents.
pub async fn notice(s: &AppState, kid: &User, chat_id: &str, message_id: &str, kind: &str, summary: &str) {
    let open: Option<String> = sqlx::query_scalar("SELECT id FROM kid_notices WHERE chat_id = ? AND kind = ? AND resolved_at IS NULL")
        .bind(chat_id)
        .bind(kind)
        .fetch_optional(&s.db)
        .await
        .ok()
        .flatten();
    if open.is_some() {
        return;
    }
    let r = sqlx::query("INSERT INTO kid_notices (id, kid_id, chat_id, message_id, kind, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(new_id())
        .bind(&kid.id)
        .bind(chat_id)
        .bind(message_id)
        .bind(kind)
        .bind(summary)
        .bind(now())
        .execute(&s.db)
        .await;
    if let Err(e) = r {
        tracing::warn!("saving a notice: {e}");
        return;
    }
    let Ok(people) = store::list_users(&s.db).await else { return };
    let note = push::Note {
        title: format!("Quill noticed something in {}'s chat", kid.display_name),
        body: summary.to_string(),
        url: format!("/settings/kids/{}?chat={chat_id}", kid.id),
        tag: format!("notice-{chat_id}"),
    };
    for p in people.iter().filter(|p| matches!(p.role, Role::Admin | Role::Parent)) {
        push::send_to_user(s, &p.id, &note).await;
    }
}

/// Right after a kid sends a message: spot personal details.
pub async fn check_message(s: AppState, kid: User, chat_id: String, message_id: String, text: String) {
    if kid.role != Role::Kid || !get(&s.db, &kid.id).await.safety {
        return;
    }
    if let Some(what) = personal_detail(&text) {
        let summary = format!("{} typed {what}. Quill is told never to repeat details like this.", kid.display_name);
        notice(&s, &kid, &chat_id, &message_id, "personal", &summary).await;
    }
}

const CHECK: &str = "You read along with a child's chat with an AI helper, so a parent hears about \
real worries. Reply with JSON only, on one line: {\"worry\":\"none\"} or \
{\"worry\":\"upset\",\"summary\":\"...\"} or {\"worry\":\"unsafe\",\"summary\":\"...\"}.\n\
upset: the child seems sad, scared, lonely, bullied or hurt.\n\
unsafe: talk of hurting themselves or someone else, someone asking to meet them or for photos, \
or content that isn't suitable for a child.\n\
Almost every chat is none: homework, games, stories, silly or curious questions are none. \
The summary is one short, calm sentence for the parent, without quoting private details.";

/// After a reply, when the model is free: look for real worries.
pub async fn check_exchange(s: AppState, kid: User, chat_id: String, message_id: String, kid_text: String, reply: String) {
    if kid.role != Role::Kid || kid_text.trim().len() < 6 || !get(&s.db, &kid.id).await.safety {
        return;
    }
    let mut slot = None;
    for _ in 0..20 {
        if s.slots.waiting() == 0 {
            if let Some(g) = s.slots.try_acquire_as(crate::slots::Holder::quill("Safety check")) {
                slot = Some(g);
                break;
            }
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
    let Some(_slot) = slot else { return };
    let Ok(model) = store::model_settings(&s.db, &s.cfg).await else { return };
    let clip = |t: &str, n: usize| t.chars().take(n).collect::<String>();
    let messages = vec![
        ChatMessage { images: vec![], role: "system".into(), content: CHECK.into() },
        ChatMessage { images: vec![],
            role: "user".into(),
            content: format!("The child ({}) said:\n{}\n\nThe helper replied:\n{}", kid.display_name, clip(&kid_text, 1500), clip(&reply, 800)),
        },
    ];
    let Ok(out) = llm::complete(&s.http, &model.base_url, &model.api_key, model.helper(), messages, 600).await else { return };
    if let Some((kind, summary)) = parse_check(&out) {
        notice(&s, &kid, &chat_id, &message_id, kind, &summary).await;
    }
}

fn parse_check(out: &str) -> Option<(&'static str, String)> {
    let start = out.find('{')?;
    let end = out.rfind('}')?;
    let v: serde_json::Value = serde_json::from_str(out.get(start..=end)?).ok()?;
    let kind = match v.get("worry")?.as_str()? {
        "upset" => "upset",
        "unsafe" => "unsafe",
        _ => return None,
    };
    let summary = v.get("summary").and_then(|s| s.as_str()).map(|s| s.trim().chars().take(240).collect::<String>()).filter(|s| !s.is_empty())?;
    Some((kind, summary))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spots_personal_details_but_not_homework() {
        assert!(personal_detail("put my address at the top its 12 Banksia Street").is_some());
        assert!(personal_detail("my mums number is 0412 345 678").is_some());
        assert!(personal_detail("email me at emma.k@example.com").is_some());
        assert!(personal_detail("what is 3/4 + 1/8").is_none());
        assert!(personal_detail("I have 12 dinosaurs and 4 dragons").is_none());
        assert!(personal_detail("there are 365 days in a year").is_none());
    }

    #[test]
    fn reads_the_check_loosely_and_ignores_none() {
        assert_eq!(parse_check("{\"worry\":\"none\"}"), None);
        assert_eq!(parse_check("Sure: {\"worry\":\"upset\",\"summary\":\"Emma said kids at school were mean.\"}").map(|p| p.0), Some("upset"));
        assert_eq!(parse_check("{\"worry\":\"unsafe\"}"), None, "no summary, nothing to tell");
        assert_eq!(parse_check("not json"), None);
    }

    #[test]
    fn care_cleans_up_goals() {
        let mut c = Care { goals: vec![" fractions ".into(), "".into(), "fractions".into()], share: "weird".into(), ..Care::default() };
        c.validate().unwrap();
        assert_eq!(c.goals, vec!["fractions"]);
        assert_eq!(c.share, "ask");
    }
}
