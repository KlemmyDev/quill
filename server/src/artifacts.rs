//! Artifacts: pages Quill makes for people (quizzes, games, charts,
//! printable plans). The model writes them inline as
//!
//! ```text
//! <artifact title="Spelling practice" type="html">
//! <!doctype html>…
//! </artifact>
//! ```
//!
//! When a reply is saved, each block becomes a version of an artifact (a new
//! one, or the next version of one with the same title in that chat), and the
//! block in the saved message is replaced by a `[[artifact:<id>:<version>]]`
//! line. When the chat goes back to the model, the newest version of each
//! artifact is written out in full again so it can be changed.

use std::collections::HashMap;

use serde::Serialize;
use sqlx::{FromRow, SqlitePool};

use crate::util::{new_id, now};

pub const KINDS: &[&str] = &["html", "markdown", "svg"];
/// An artifact's content is capped so one can't fill the disk or the prompt.
pub const MAX_CHARS: usize = 400_000;

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Artifact {
    pub id: String,
    #[serde(skip)]
    #[allow(dead_code)]
    pub user_id: String,
    pub chat_id: Option<String>,
    pub title: String,
    pub kind: String,
    pub created_at: i64,
    pub updated_at: i64,
    /// Filled in by queries that join the versions.
    #[sqlx(default)]
    pub versions: i64,
    /// Family shelf: None (private), "pending" (a kid's, waiting for a
    /// parent) or "shared".
    pub share_state: Option<String>,
    pub share_allow_copy: bool,
    pub share_follow: bool,
    pub share_version: Option<i64>,
    pub shared_at: Option<i64>,
    pub copied_from: Option<String>,
    /// Who it's shared with (filled in where needed).
    #[sqlx(skip)]
    pub shared_with: Vec<String>,
}

impl Artifact {
    /// The version others on the shelf see.
    pub fn shelf_version(&self) -> i64 {
        if self.share_follow {
            self.versions
        } else {
            self.share_version.unwrap_or(self.versions).min(self.versions).max(1)
        }
    }
}

pub async fn shared_with(db: &SqlitePool, id: &str) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar("SELECT user_id FROM artifact_shares WHERE artifact_id = ?").bind(id).fetch_all(db).await
}

/// An artifact by id with its version count, whoever owns it.
pub async fn any(db: &SqlitePool, id: &str) -> sqlx::Result<Option<Artifact>> {
    sqlx::query_as(
        "SELECT a.*, (SELECT COUNT(*) FROM artifact_versions v WHERE v.artifact_id = a.id) AS versions
         FROM artifacts a WHERE a.id = ?",
    )
    .bind(id)
    .fetch_optional(db)
    .await
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Version {
    pub version: i64,
    pub content: String,
    pub message_id: Option<String>,
    pub created_at: i64,
}

/// One `<artifact>` block found in a reply.
#[derive(Debug, PartialEq)]
pub struct Block {
    pub title: String,
    pub kind: String,
    pub content: String,
    /// Byte range of the whole block in the reply.
    pub start: usize,
    pub end: usize,
}

fn attr(tag: &str, name: &str) -> Option<String> {
    // name="value" or name='value'
    let lower = tag.to_ascii_lowercase();
    let mut from = 0;
    while let Some(i) = lower[from..].find(name) {
        let at = from + i;
        let before_ok = at == 0 || !lower.as_bytes()[at - 1].is_ascii_alphanumeric();
        let rest = tag[at + name.len()..].trim_start();
        if before_ok && rest.starts_with('=') {
            let v = rest[1..].trim_start();
            let q = v.chars().next()?;
            if q == '"' || q == '\'' {
                let end = v[1..].find(q)?;
                return Some(html_unescape(&v[1..1 + end]));
            }
        }
        from = at + name.len();
    }
    None
}

fn html_unescape(s: &str) -> String {
    s.replace("&quot;", "\"").replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
}

/// Finds complete `<artifact …>…</artifact>` blocks. An unfinished block (the
/// reply was cut off) is left alone.
pub fn find_blocks(text: &str) -> Vec<Block> {
    let mut out = vec![];
    let lower = text.to_ascii_lowercase();
    let mut from = 0;
    while let Some(i) = lower[from..].find("<artifact") {
        let start = from + i;
        // Not <artifact-…> or <artifacts>.
        let after = lower.as_bytes().get(start + 9).copied().unwrap_or(b' ');
        if !(after == b' ' || after == b'>' || after == b'\n' || after == b'\t') {
            from = start + 9;
            continue;
        }
        let Some(tag_end) = lower[start..].find('>').map(|j| start + j) else { break };
        let Some(close) = lower[tag_end..].find("</artifact>").map(|j| tag_end + j) else { break };
        let tag = &text[start..=tag_end];
        let mut content = text[tag_end + 1..close].to_string();
        // Small models sometimes wrap the page in a code fence.
        let trimmed = content.trim();
        if trimmed.starts_with("```") {
            let inner = trimmed.trim_start_matches('`');
            let inner = inner.split_once('\n').map(|(_, rest)| rest).unwrap_or("");
            content = inner.trim_end().trim_end_matches('`').to_string();
        }
        let content = content.trim().to_string();
        let title = attr(tag, "title").map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).unwrap_or_else(|| "Untitled".into());
        let mut kind = attr(tag, "type").unwrap_or_default().to_ascii_lowercase();
        if !KINDS.contains(&kind.as_str()) {
            kind = if content.trim_start().starts_with("<svg") {
                "svg".into()
            } else if content.contains('<') && content.contains("</") {
                "html".into()
            } else {
                "markdown".into()
            };
        }
        let end = close + "</artifact>".len();
        if !content.is_empty() {
            out.push(Block { title: title.chars().take(120).collect(), kind, content, start, end });
        }
        from = end;
    }
    out
}

fn norm(t: &str) -> String {
    t.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Saves the artifacts in a reply and returns the text with each block
/// replaced by its `[[artifact:id:version]]` marker.
pub async fn save_from_reply(db: &SqlitePool, user_id: &str, chat_id: &str, message_id: Option<&str>, text: &str) -> sqlx::Result<String> {
    let blocks = find_blocks(text);
    if blocks.is_empty() {
        return Ok(text.to_string());
    }
    let existing: Vec<Artifact> = sqlx::query_as("SELECT *, 0 AS versions FROM artifacts WHERE user_id = ? AND chat_id = ?")
        .bind(user_id)
        .bind(chat_id)
        .fetch_all(db)
        .await?;
    let mut out = String::new();
    let mut last = 0;
    for b in blocks {
        let content: String = b.content.chars().take(MAX_CHARS).collect();
        let t = now();
        let id = match existing.iter().find(|a| norm(&a.title) == norm(&b.title)) {
            Some(a) => {
                sqlx::query("UPDATE artifacts SET kind = ?, updated_at = ? WHERE id = ?").bind(&b.kind).bind(t).bind(&a.id).execute(db).await?;
                a.id.clone()
            }
            None => {
                let id = new_id();
                sqlx::query("INSERT INTO artifacts (id, user_id, chat_id, title, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
                    .bind(&id)
                    .bind(user_id)
                    .bind(chat_id)
                    .bind(&b.title)
                    .bind(&b.kind)
                    .bind(t)
                    .bind(t)
                    .execute(db)
                    .await?;
                id
            }
        };
        let (next,): (i64,) = sqlx::query_as("SELECT COALESCE(MAX(version), 0) + 1 FROM artifact_versions WHERE artifact_id = ?").bind(&id).fetch_one(db).await?;
        sqlx::query("INSERT INTO artifact_versions (artifact_id, version, content, message_id, created_at) VALUES (?, ?, ?, ?, ?)")
            .bind(&id)
            .bind(next)
            .bind(&content)
            .bind(message_id)
            .bind(t)
            .execute(db)
            .await?;
        out.push_str(&text[last..b.start]);
        out.push_str(&format!("\n\n[[artifact:{id}:{next}]]\n\n"));
        last = b.end;
    }
    out.push_str(&text[last..]);
    Ok(out.trim().to_string())
}

/// `[[artifact:id:version]]` markers in a saved message.
pub fn markers(text: &str) -> Vec<(String, i64, std::ops::Range<usize>)> {
    let mut out = vec![];
    let mut from = 0;
    while let Some(i) = text[from..].find("[[artifact:") {
        let start = from + i;
        let Some(end) = text[start..].find("]]").map(|j| start + j + 2) else { break };
        let inner = &text[start + 11..end - 2];
        if let Some((id, v)) = inner.rsplit_once(':') {
            if let Ok(v) = v.parse() {
                out.push((id.to_string(), v, start..end));
            }
        }
        from = end;
    }
    out
}

/// For the prompt: the newest version of each artifact goes back in full (so
/// the model can change it); older mentions become a one-line note.
pub async fn expand_for_model(db: &SqlitePool, user_id: &str, messages: &mut [(String, String)]) -> sqlx::Result<()> {
    // Last place each artifact appears.
    let mut last_seen: HashMap<String, usize> = HashMap::new();
    for (i, (_, content)) in messages.iter().enumerate() {
        for (id, _, _) in markers(content) {
            last_seen.insert(id, i);
        }
    }
    if last_seen.is_empty() {
        return Ok(());
    }
    for (i, (_, content)) in messages.iter_mut().enumerate() {
        let found = markers(content);
        if found.is_empty() {
            continue;
        }
        let mut out = String::new();
        let mut at = 0;
        for (id, version, range) in found {
            out.push_str(&content[at..range.start]);
            let a: Option<Artifact> = sqlx::query_as("SELECT *, 0 AS versions FROM artifacts WHERE id = ? AND user_id = ?")
                .bind(&id)
                .bind(user_id)
                .fetch_optional(db)
                .await?;
            match a {
                Some(a) if last_seen.get(&id) == Some(&i) => {
                    let v: Option<(String,)> = sqlx::query_as("SELECT content FROM artifact_versions WHERE artifact_id = ? ORDER BY version DESC LIMIT 1")
                        .bind(&id)
                        .fetch_optional(db)
                        .await?;
                    let body = v.map(|v| v.0).unwrap_or_default();
                    out.push_str(&format!("<artifact title=\"{}\" type=\"{}\">\n{}\n</artifact>", a.title.replace('"', "'"), a.kind, body));
                }
                Some(a) => out.push_str(&format!("(Artifact \"{}\", version {version}. A newer version comes later.)", a.title)),
                None => out.push_str("(An artifact that has since been deleted.)"),
            }
            at = range.end;
        }
        out.push_str(&content[at..]);
        *content = out;
    }
    Ok(())
}

pub async fn list(db: &SqlitePool, user_id: &str) -> sqlx::Result<Vec<Artifact>> {
    sqlx::query_as(
        "SELECT a.*, (SELECT COUNT(*) FROM artifact_versions v WHERE v.artifact_id = a.id) AS versions
         FROM artifacts a WHERE a.user_id = ? ORDER BY a.updated_at DESC",
    )
    .bind(user_id)
    .fetch_all(db)
    .await
}

pub async fn own(db: &SqlitePool, user_id: &str, id: &str) -> sqlx::Result<Option<Artifact>> {
    sqlx::query_as(
        "SELECT a.*, (SELECT COUNT(*) FROM artifact_versions v WHERE v.artifact_id = a.id) AS versions
         FROM artifacts a WHERE a.id = ? AND a.user_id = ?",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(db)
    .await
}

pub async fn versions(db: &SqlitePool, id: &str) -> sqlx::Result<Vec<Version>> {
    sqlx::query_as("SELECT version, content, message_id, created_at FROM artifact_versions WHERE artifact_id = ? ORDER BY version")
        .bind(id)
        .fetch_all(db)
        .await
}

pub async fn version(db: &SqlitePool, id: &str, v: i64) -> sqlx::Result<Option<Version>> {
    sqlx::query_as("SELECT version, content, message_id, created_at FROM artifact_versions WHERE artifact_id = ? AND version = ?")
        .bind(id)
        .bind(v)
        .fetch_optional(db)
        .await
}

/// A page safe to show in the locked-down frame. Markdown is shown by the
/// app itself, so it never comes here.
/// Quill Kit, shared with the web app: styles and helpers every artifact gets.
pub const KIT_CSS: &str = include_str!("../../web/src/kit/kit.css");
pub const KIT_JS: &str = include_str!("../../web/src/kit/kit.js");

pub fn frame_html(kind: &str, content: &str) -> String {
    match kind {
        "svg" => format!(
            "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
             <style>html,body{{margin:0;height:100%;display:grid;place-items:center;background:#fff}}svg{{max-width:100%;max-height:100vh;height:auto}}</style>\
             </head><body>{content}</body></html>"
        ),
        _ => {
            let kit = format!("<style>{KIT_CSS}</style><script>{KIT_JS}</script>");
            let trimmed = content.trim_start();
            let lower = trimmed.to_ascii_lowercase();
            if lower.starts_with("<!doctype") || lower.starts_with("<html") {
                // The kit goes first, so the page's own styles win.
                let rest = if lower.starts_with("<!doctype") { &trimmed[trimmed.find('>').map_or(0, |i| i + 1)..] } else { trimmed };
                format!("<!doctype html>{kit}{rest}")
            } else {
                format!(
                    "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
                     {kit}</head><body>{content}</body></html>"
                )
            }
        }
    }
}

/// What the frame may do: run its own script and styles, nothing else. No
/// network, no forms, no top-level navigation, and an opaque origin so it
/// can't see Quill's cookies or pages.
pub const FRAME_CSP: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; \
    img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; \
    base-uri 'none'; sandbox allow-scripts allow-modals";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_blocks_and_attrs() {
        let t = "Here you go!\n<artifact title=\"Spelling &amp; words\" type=\"html\">\n<!doctype html><p>hi</p>\n</artifact>\nHave fun.";
        let b = find_blocks(t);
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].title, "Spelling & words");
        assert_eq!(b[0].kind, "html");
        assert_eq!(b[0].content, "<!doctype html><p>hi</p>");
        assert_eq!(&t[b[0].end..], "\nHave fun.");
    }

    #[test]
    fn strips_code_fences_and_guesses_kind() {
        let t = "<artifact title='Plan'>\n```markdown\n# Week\n- Tacos\n```\n</artifact>";
        let b = find_blocks(t);
        assert_eq!(b[0].kind, "markdown");
        assert_eq!(b[0].content, "# Week\n- Tacos");
    }

    #[test]
    fn leaves_unfinished_blocks() {
        assert!(find_blocks("<artifact title=\"x\" type=\"html\"><p>half").is_empty());
        assert!(find_blocks("talking about <artifacts> in general").is_empty());
    }

    #[test]
    fn reads_markers() {
        let m = markers("a\n[[artifact:abc-1:2]]\nb [[artifact:zz:10]]");
        assert_eq!(m.len(), 2);
        assert_eq!((m[0].0.as_str(), m[0].1), ("abc-1", 2));
        assert_eq!((m[1].0.as_str(), m[1].1), ("zz", 10));
    }
}
