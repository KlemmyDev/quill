//! Making a model reply fit one MeshCore message: plain text, at most
//! [`MAX_TEXT`] bytes. The mesh prompt asks for short answers; this enforces it.
//!
//! 1. Clean it up: drop Markdown, links and emoji, use plain punctuation.
//! 2. Still too long: ask the model once to say it shorter.
//! 3. Still too long: cut at the last sentence (or word) that fits.

use super::radio::MAX_TEXT;
use crate::{llm::{self, ChatMessage}, slots::Holder, state::AppState, store};

/// What the shortening step aims for, leaving room under the hard limit.
const TARGET: usize = 140;

/// Plain text a radio can carry: no Markdown, links, emoji or typographic
/// punctuation, all on one line. Accented letters stay.
pub fn sanitize(text: &str) -> String {
    let mut lines = Vec::new();
    let mut in_code = false;
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with("```") {
            in_code = !in_code;
            continue;
        }
        // Table rules and horizontal rules carry no words.
        if !in_code && !t.is_empty() && t.chars().all(|c| matches!(c, '|' | '-' | ':' | ' ' | '*' | '_' | '=')) {
            continue;
        }
        let t = t.trim_start_matches('#').trim_start_matches('>').trim_start();
        let t = strip_bullet(t);
        lines.push(t.replace('|', " "));
    }
    let joined = lines.join(" ");
    let unlinked = drop_links(&joined);
    let mut out = String::with_capacity(unlinked.len());
    for c in unlinked.chars() {
        match c {
            '*' | '`' | '~' => {}
            '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{2032}' => out.push('\''),
            '\u{201C}' | '\u{201D}' | '\u{201E}' | '\u{2033}' => out.push('"'),
            '\u{2013}' | '\u{2014}' | '\u{2212}' => out.push('-'),
            '\u{2026}' => out.push_str("..."),
            '\u{00A0}' | '\u{202F}' => out.push(' '),
            c if is_emoji(c) => {}
            c => out.push(c),
        }
    }
    // Underscores used for emphasis (_word_), not inside words like snake_case.
    let out = strip_underscore_emphasis(&out);
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn strip_bullet(t: &str) -> &str {
    for b in ["- ", "* ", "+ ", "• "] {
        if let Some(rest) = t.strip_prefix(b) {
            return rest;
        }
    }
    // "1. " or "12) "
    let digits = t.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits > 0 && digits <= 3 {
        let rest = &t[digits..];
        if let Some(r) = rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")) {
            return r;
        }
    }
    t
}

/// `[words](url)` becomes `words`; bare URLs go.
fn drop_links(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(open) = rest.find('[') {
        let after = &rest[open + 1..];
        match (after.find("]("), after.find(']')) {
            (Some(close), Some(first_close)) if close == first_close => {
                let tail = &after[close + 2..];
                if let Some(end) = tail.find(')') {
                    out.push_str(&rest[..open]);
                    out.push_str(&after[..close]);
                    rest = &tail[end + 1..];
                    continue;
                }
                out.push_str(&rest[..=open]);
                rest = after;
            }
            _ => {
                out.push_str(&rest[..=open]);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out.split(' ')
        .filter(|w| !(w.starts_with("http://") || w.starts_with("https://") || w.starts_with("www.")))
        .collect::<Vec<_>>()
        .join(" ")
}

fn strip_underscore_emphasis(s: &str) -> String {
    s.split(' ')
        .map(|w| {
            let inner = w.trim_start_matches('_').trim_end_matches('_');
            if inner.len() != w.len() && !inner.is_empty() { inner.to_string() } else { w.to_string() }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Emoji and pictographs, plus the joiners and selectors that build them.
fn is_emoji(c: char) -> bool {
    matches!(c as u32,
        0x1F000..=0x1FAFF   // pictographs, emoticons, transport, flags, symbols
        | 0x2600..=0x27BF   // miscellaneous symbols and dingbats
        | 0x2B00..=0x2BFF   // arrows and stars often used as emoji
        | 0xFE00..=0xFE0F   // variation selectors
        | 0x200D            // zero-width joiner
        | 0xE0020..=0xE007F // tag characters in flag sequences
    )
}

/// Cuts to at most `max` bytes, at the end of the last sentence that fits,
/// else at a word, marking the cut with "...".
pub fn clip_sentence(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let window = super::radio::clip(text, max);
    let sentence_end = window
        .char_indices()
        .rev()
        .find(|&(i, c)| matches!(c, '.' | '!' | '?') && window[i + 1..].starts_with(' '))
        .map(|(i, _)| i + 1);
    // A sentence that keeps at least a third of the room is a good place to stop.
    if let Some(end) = sentence_end.filter(|&e| e >= max / 3) {
        return window[..end].to_string();
    }
    let room = super::radio::clip(text, max - 3);
    let cut = room.rfind(' ').filter(|&i| i >= max / 3).unwrap_or(room.len());
    format!("{}...", room[..cut].trim_end_matches([',', ';', ':', ' ']))
}

/// The reply as it goes over the air.
pub async fn fit(s: &AppState, reply: &str) -> String {
    let clean = sanitize(reply);
    if clean.len() <= MAX_TEXT {
        return clean;
    }
    let shorter = match shorten(s, &clean).await {
        Ok(t) => sanitize(&t),
        Err(e) => {
            tracing::warn!("mesh: couldn't shorten a reply: {e}");
            String::new()
        }
    };
    let best = if !shorter.is_empty() && shorter.len() < clean.len() { shorter } else { clean };
    clip_sentence(&best, MAX_TEXT)
}

async fn shorten(s: &AppState, text: &str) -> Result<String, crate::error::AppError> {
    let model = store::model_settings(&s.db, &s.cfg).await?;
    let _slot = s.slots.acquire_as(Holder::quill("Shortening a mesh reply"), |_| {}).await;
    let messages = vec![
        ChatMessage { images: vec![],
            role: "system".into(),
            content: format!(
                "Rewrite the message for a slow radio link in under {TARGET} characters. \
                 Plain text, one or two sentences, no Markdown or emoji. Keep numbers, names and \
                 the main point. Reply with the rewritten message only."
            ),
        },
        ChatMessage { images: vec![], role: "user".into(), content: text.to_string() },
    ];
    llm::complete(&s.http, &model.base_url, &model.api_key, &model.model, messages, TARGET * 3).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_markdown_into_one_plain_line() {
        let md = "## Packing list\n\n- **Tent** and _stakes_\n- Water: 3 L\n\n| a | b |\n|---|---|\n| x | y |";
        assert_eq!(sanitize(md), "Packing list Tent and stakes Water: 3 L a b x y");
        assert_eq!(sanitize("1. First\n2) Second"), "First Second");
        assert_eq!(sanitize("Use `ls -la` here"), "Use ls -la here");
        assert_eq!(sanitize("```\ncode line\n```\nafter"), "code line after");
    }

    #[test]
    fn drops_links_emoji_and_fancy_punctuation() {
        assert_eq!(sanitize("See [the map](https://x.y/z) or https://a.b now"), "See the map or now");
        assert_eq!(sanitize("Sunny \u{2600}\u{FE0F} and warm \u{1F60A}\u{1F44D}\u{1F3FD}"), "Sunny and warm");
        assert_eq!(sanitize("\u{201C}It\u{2019}s 5\u{2013}7 km\u{2026}\u{201D}"), "\"It's 5-7 km...\"");
        assert_eq!(sanitize("Café crème, über gut"), "Café crème, über gut");
        assert_eq!(sanitize("keep snake_case words"), "keep snake_case words");
    }

    #[test]
    fn clips_at_a_sentence_or_word() {
        let s = "The trail is open. Bring water and a jacket because it gets cold after dark.";
        assert_eq!(clip_sentence(s, 40), "The trail is open.");
        let one = "Bring water and a jacket because it gets cold after dark tonight";
        let c = clip_sentence(one, 30);
        assert!(c.len() <= 30 && c.ends_with("...") && c.starts_with("Bring water"));
        assert_eq!(c, "Bring water and a jacket...");
        assert_eq!(clip_sentence("short", 30), "short");
    }

    #[test]
    fn clip_never_splits_characters_or_overflows() {
        let s = "é".repeat(200);
        let c = clip_sentence(&s, MAX_TEXT);
        assert!(c.len() <= MAX_TEXT && c.ends_with("..."));
    }
}
