//! Artifact skills: short design and writing guides added to the prompt only
//! when Quill is about to make (or change) an artifact, picked to fit what was
//! asked. Built-in ones live in server/skills/*.md; admins can turn them off
//! and add their own.

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::sync::OnceLock;

use crate::store;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Skill {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    /// Words that pick this skill. Empty: only added as a base skill.
    #[serde(default)]
    pub keywords: Vec<String>,
    pub body: String,
    #[serde(default)]
    pub builtin: bool,
}

const BUILTIN: &[&str] = &[
    include_str!("../skills/design.md"),
    include_str!("../skills/writing.md"),
    include_str!("../skills/kids.md"),
    include_str!("../skills/quiz.md"),
    include_str!("../skills/maths.md"),
    include_str!("../skills/game.md"),
    include_str!("../skills/flashcards.md"),
    include_str!("../skills/printable.md"),
    include_str!("../skills/chart.md"),
    include_str!("../skills/document.md"),
];

/// Always added when an artifact is being made.
const BASE: &[&str] = &["design", "writing"];
/// How many topic skills at most, to keep the prompt small.
const MAX_TOPICS: usize = 2;

fn parse(src: &str) -> Skill {
    let rest = src.trim_start().strip_prefix("---").unwrap_or(src);
    let (head, body) = rest.split_once("\n---").unwrap_or(("", rest));
    let field = |k: &str| {
        head.lines()
            .find_map(|l| l.trim().strip_prefix(&format!("{k}:")).map(|v| v.trim().to_string()))
            .unwrap_or_default()
    };
    Skill {
        id: field("id"),
        title: field("title"),
        summary: field("summary"),
        keywords: field("keywords").split(',').map(|k| k.trim().to_lowercase()).filter(|k| !k.is_empty()).collect(),
        body: body.trim().to_string(),
        builtin: true,
    }
}

pub fn builtin() -> &'static [Skill] {
    static ALL: OnceLock<Vec<Skill>> = OnceLock::new();
    ALL.get_or_init(|| BUILTIN.iter().map(|s| parse(s)).collect())
}

pub async fn custom(db: &SqlitePool) -> Vec<Skill> {
    store::get_setting(db, "skills_custom").await.ok().flatten().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

pub async fn save_custom(db: &SqlitePool, list: &[Skill]) -> sqlx::Result<()> {
    store::set_setting(db, "skills_custom", &serde_json::to_string(list).unwrap_or_else(|_| "[]".into())).await
}

pub async fn off(db: &SqlitePool) -> Vec<String> {
    store::get_setting(db, "skills_off").await.ok().flatten().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

pub async fn save_off(db: &SqlitePool, ids: &[String]) -> sqlx::Result<()> {
    store::set_setting(db, "skills_off", &serde_json::to_string(ids).unwrap_or_else(|_| "[]".into())).await
}

/// Every skill that's switched on, built-in first.
pub async fn active(db: &SqlitePool) -> Vec<Skill> {
    let off = off(db).await;
    builtin().iter().cloned().chain(custom(db).await).filter(|s| !off.contains(&s.id)).collect()
}

/// `word` appears in `text` on its own (not inside a longer word).
pub fn has_word(text: &str, word: &str) -> bool {
    let mut from = 0;
    while let Some(i) = text[from..].find(word) {
        let start = from + i;
        let end = start + word.len();
        let before = text[..start].chars().next_back().is_none_or(|c| !c.is_alphanumeric());
        // Allow simple plurals: "quiz" matches "quizzes", "game" matches "games".
        let after_ok = |rest: &str| rest.chars().next().is_none_or(|c| !c.is_alphanumeric());
        let rest = &text[end..];
        let after = after_ok(rest)
            || rest.strip_prefix("es").is_some_and(after_ok)
            || rest.strip_prefix("zes").is_some_and(after_ok)
            || rest.strip_prefix('s').is_some_and(after_ok);
        if before && after {
            return true;
        }
        from = end;
    }
    false
}

const MAKE: &[&str] = &[
    "make", "build", "create", "generate", "design", "draw", "give me", "can you do", "turn this into", "turn it into", "set up", "put together", "whip up",
];
const THINGS: &[&str] = &[
    "artifact", "quiz", "game", "flashcard", "flash cards", "worksheet", "chart", "graph", "tracker", "checklist", "timer", "poster", "planner",
    "page", "app", "printable", "calendar", "certificate", "activity", "puzzle", "dashboard", "calculator", "story", "lesson", "practice", "test",
    "sticker chart", "chore chart", "meal plan", "menu", "schedule", "timetable", "routine",
];
const CHANGE: &[&str] = &[
    "make it", "change", "add", "remove", "harder", "easier", "bigger", "smaller", "colour", "color", "fix", "more", "fewer", "instead", "update",
    "another", "again", "doesn't work", "does not work", "broken", "can you also", "less", "different",
];

/// Does this message ask for an artifact (or a change to one in this chat)?
pub fn wants_artifact(latest: &str, chat_has_artifact: bool) -> bool {
    let t = latest.to_lowercase();
    if has_word(&t, "artifact") {
        return true;
    }
    let asks = MAKE.iter().any(|w| has_word(&t, w)) && THINGS.iter().any(|w| has_word(&t, w));
    let changes = chat_has_artifact && t.len() < 400 && CHANGE.iter().any(|w| has_word(&t, w));
    asks || changes
}

/// The skills for this request: the base ones plus the best topic matches.
/// `context` is lower-weight text (the artifact being changed, recent chat).
pub fn choose(all: &[Skill], latest: &str, context: &str, kid: bool) -> Vec<Skill> {
    let t = latest.to_lowercase();
    let c = context.to_lowercase();
    let mut scored: Vec<(usize, &Skill)> = all
        .iter()
        .filter(|s| !s.keywords.is_empty())
        .map(|s| {
            let score = s.keywords.iter().map(|k| if has_word(&t, k) { 3 } else if has_word(&c, k) { 1 } else { 0 }).sum();
            (score, s)
        })
        .filter(|(n, _)| *n > 0)
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    let mut out: Vec<Skill> = all.iter().filter(|s| BASE.contains(&s.id.as_str())).cloned().collect();
    if kid {
        out.extend(all.iter().filter(|s| s.id == "kids").cloned());
    }
    out.extend(scored.into_iter().take(MAX_TOPICS).map(|(_, s)| s.clone()));
    out
}

/// The text added to the system prompt.
pub fn prompt_block(skills: &[Skill]) -> String {
    let mut p = String::from("ARTIFACT SKILLS for this request. Follow them closely; they matter more than your habits.");
    for s in skills {
        p.push_str("\n\n");
        p.push_str(&s.body);
    }
    p
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtins_parse() {
        let all = builtin();
        assert_eq!(all.len(), BUILTIN.len());
        for s in all {
            assert!(!s.id.is_empty() && !s.title.is_empty() && !s.body.is_empty(), "{s:?}");
            assert!(!s.body.contains("---"));
        }
        assert!(all.iter().find(|s| s.id == "maths").unwrap().keywords.contains(&"fractions".to_string()));
    }

    #[test]
    fn spots_artifact_requests() {
        assert!(wants_artifact("Can you make me a fractions quiz for Emma?", false));
        assert!(wants_artifact("build an artifact about volcanoes", false));
        assert!(wants_artifact("make it harder", true));
        assert!(!wants_artifact("make it harder", false));
        assert!(!wants_artifact("What's the capital of France?", false));
        assert!(!wants_artifact("How do I make pancakes?", false));
    }

    #[test]
    fn picks_fitting_skills() {
        let all = builtin().to_vec();
        let ids = |v: Vec<Skill>| v.into_iter().map(|s| s.id).collect::<Vec<_>>();
        let got = ids(choose(&all, "Make a fractions quiz", "", true));
        assert_eq!(&got[..3], ["design", "writing", "kids"]);
        assert!(got.contains(&"maths".into()) && got.contains(&"quiz".into()));
        let got = ids(choose(&all, "make it harder", "<artifact title=\"Volcano flashcards\"", false));
        assert!(got.contains(&"flashcards".into()));
        assert!(!got.contains(&"kids".into()));
        assert!(has_word("two quizzes", "quiz") && has_word("games!", "game") && !has_word("gamer", "game"));
    }
}
