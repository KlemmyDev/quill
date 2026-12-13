//! Which model, and how much thinking, each reply gets. "Auto" in the
//! message box sends everyday questions down the quick path (no thinking,
//! optionally a smaller model) and maths, homework, planning, code, long
//! files and retries down the careful one. The decision is a quick look at
//! the words, so it adds no time.

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::{llm::Effort, skills::has_word, store, util::now};

const KEY: &str = "routing";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Routing {
    /// Let Auto pick quick or careful per message. Off: the thinking setting
    /// on the Performance tab decides, as before.
    #[serde(default = "yes")]
    pub auto: bool,
    /// Model for quick answers. Empty = the main model.
    #[serde(default)]
    pub quick_model: String,
    /// Model for thinking it through. Empty = the main model.
    #[serde(default)]
    pub think_model: String,
    /// Maths, homework and planning get the careful path.
    #[serde(default = "yes")]
    pub maths: bool,
    /// A long file or several files get the careful path.
    #[serde(default = "yes")]
    pub long_files: bool,
    /// Try again steps up to the careful path.
    #[serde(default = "yes")]
    pub step_up: bool,
    /// Kids always get the careful path for homework.
    #[serde(default = "yes")]
    pub kids_homework: bool,
}

fn yes() -> bool {
    true
}

impl Default for Routing {
    fn default() -> Self {
        Self { auto: true, quick_model: String::new(), think_model: String::new(), maths: true, long_files: true, step_up: true, kids_homework: true }
    }
}

pub async fn get(db: &SqlitePool) -> Routing {
    store::get_setting(db, KEY).await.ok().flatten().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

pub async fn save(db: &SqlitePool, r: &Routing) -> sqlx::Result<()> {
    store::set_setting(db, KEY, &serde_json::to_string(r).unwrap_or_default()).await
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Quick,
    Think,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Route {
    pub mode: Mode,
    pub reason: &'static str,
}

/// What the message is like, from the reply's point of view.
pub struct Ask<'a> {
    pub text: &'a str,
    /// Characters of attached file text in the newest message.
    pub file_chars: usize,
    pub files: usize,
    /// Pictures in the newest message.
    pub pictures: usize,
    pub retry: bool,
    pub kid: bool,
    pub artifact: bool,
}

const MATHS: &[&str] = &[
    "math", "maths", "fraction", "fractions", "divide", "multiply", "times table", "percent", "percentage", "equation",
    "algebra", "geometry", "calculate", "solve", "sum", "average", "decimal", "plus", "minus",
];
const HOMEWORK: &[&str] = &["homework", "worksheet", "assignment", "spelling", "essay", "test tomorrow", "revise", "study", "question 1", "teacher"];
const PLANNING: &[&str] = &["plan", "schedule", "budget", "itinerary", "compare", "pros and cons", "step by step", "steps", "timetable", "organise", "organize", "checklist"];
const CODE: &[&str] = &["code", "function", "error", "bug", "script", "python", "javascript", "sql", "regex", "compile", "stack trace"];

fn any(text: &str, words: &[&str]) -> bool {
    words.iter().any(|w| has_word(text, w))
}

/// Digits with an operator between them: "17 x 24", "5/6 + 1/3", "3*4".
fn sums(text: &str) -> bool {
    let b = text.as_bytes();
    let mut seen_digit = false;
    let mut op = false;
    for &c in b {
        match c {
            b'0'..=b'9' => {
                if op && seen_digit {
                    return true;
                }
                seen_digit = true;
                op = false;
            }
            b'+' | b'*' | b'/' | b'=' | b'^' | b'x' | b'-' => {
                if seen_digit {
                    op = true;
                }
            }
            b' ' => {}
            _ => {
                seen_digit = false;
                op = false;
            }
        }
    }
    false
}

/// Quick or careful for this message. The words are only looked at, never
/// sent anywhere else.
pub fn decide(r: &Routing, a: &Ask) -> Route {
    let t = a.text.to_lowercase();
    let think = |reason| Route { mode: Mode::Think, reason };
    if a.retry && r.step_up {
        return think("tried again");
    }
    if a.artifact {
        return think("making an artifact");
    }
    // The quick model is often a small text-only helper; pictures need the
    // careful one, which is usually the main (vision) model.
    if a.pictures > 0 {
        return think("picture");
    }
    if r.long_files && (a.file_chars > 6_000 || a.files > 1) {
        return think("long file");
    }
    if a.kid && r.kids_homework && (any(&t, HOMEWORK) || any(&t, MATHS) || sums(&t)) {
        return think("homework");
    }
    if r.maths {
        if any(&t, MATHS) || sums(&t) {
            return think("maths");
        }
        if any(&t, HOMEWORK) {
            return think("homework");
        }
        if any(&t, PLANNING) {
            return think("planning");
        }
    }
    if any(&t, CODE) || t.contains("```") {
        return think("code");
    }
    if t.len() > 700 {
        return think("long question");
    }
    Route { mode: Mode::Quick, reason: "everyday question" }
}

/// The model and thinking a reply uses. `chosen` is what the message box
/// asked for; `thinking` is the Performance tab's off / auto / on.
pub fn pick(r: &Routing, main: &str, thinking: &str, chosen: Effort, ask: &Ask) -> (String, Effort, Option<Route>) {
    let model_for = |m: Mode| {
        let named = match m {
            Mode::Quick => &r.quick_model,
            Mode::Think => &r.think_model,
        };
        if named.is_empty() { main.to_string() } else { named.clone() }
    };
    match chosen {
        Effort::Auto if r.auto => {
            let route = decide(r, ask);
            let effort = match (route.mode, thinking) {
                (Mode::Quick, _) => Effort::Off,
                (Mode::Think, "off") => Effort::Off,
                (Mode::Think, _) => Effort::Medium,
            };
            (model_for(route.mode), effort, Some(route))
        }
        Effort::Auto => {
            let effort = match thinking {
                "off" => Effort::Off,
                "on" => Effort::Medium,
                _ => Effort::Auto,
            };
            (main.to_string(), effort, None)
        }
        Effort::Off => (model_for(Mode::Quick), Effort::Off, None),
        e => (model_for(Mode::Think), e, None),
    }
}

pub async fn log(db: &SqlitePool, route: Route) {
    let mode = match route.mode {
        Mode::Quick => "quick",
        Mode::Think => "think",
    };
    let _ = sqlx::query("INSERT INTO route_log (at, mode, reason) VALUES (?, ?, ?)")
        .bind(now())
        .bind(mode)
        .bind(route.reason)
        .execute(db)
        .await;
    // Keep a month.
    let _ = sqlx::query("DELETE FROM route_log WHERE at < ?").bind(now() - 31 * 86_400).execute(db).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(text: &str) -> Ask<'_> {
        Ask { text, file_chars: 0, files: 0, pictures: 0, retry: false, kid: false, artifact: false }
    }

    #[test]
    fn sorts_messages() {
        let r = Routing::default();
        assert_eq!(decide(&r, &ask("hi there, how are you?")).mode, Mode::Quick);
        assert_eq!(decide(&r, &ask("What's 17 x 24?")).reason, "maths");
        assert_eq!(decide(&r, &ask("is 5/6 + 1/3 more than 1")).reason, "maths");
        assert_eq!(decide(&r, &ask("Plan dinners for the week")).reason, "planning");
        assert_eq!(decide(&r, &ask("why does my python script throw an error")).reason, "code");
        assert_eq!(decide(&r, &ask("Who won the 2010 World Cup?")).mode, Mode::Quick);
        assert_eq!(decide(&r, &Ask { retry: true, ..ask("hello") }).reason, "tried again");
        assert_eq!(decide(&r, &Ask { pictures: 1, ..ask("hi") }).reason, "picture");
        assert_eq!(decide(&r, &Ask { kid: true, ..ask("can you help with my spelling") }).reason, "homework");
        let off = Routing { maths: false, ..Routing::default() };
        assert_eq!(decide(&off, &ask("What's 17 x 24?")).mode, Mode::Quick);
    }

    #[test]
    fn picks_models() {
        let r = Routing { quick_model: "small".into(), think_model: "big".into(), ..Routing::default() };
        let (m, e, route) = pick(&r, "main", "auto", Effort::Auto, &ask("hello"));
        assert_eq!((m.as_str(), e, route.map(|x| x.mode)), ("small", Effort::Off, Some(Mode::Quick)));
        let (m, e, _) = pick(&r, "main", "auto", Effort::Auto, &ask("solve 3x + 2 = 11"));
        assert_eq!((m.as_str(), e), ("big", Effort::Medium));
        let (m, e, route) = pick(&Routing { auto: false, ..r.clone() }, "main", "on", Effort::Auto, &ask("hello"));
        assert_eq!((m.as_str(), e, route), ("main", Effort::Medium, None));
        let (m, _, _) = pick(&r, "main", "auto", Effort::High, &ask("hello"));
        assert_eq!(m, "big");
    }
}
