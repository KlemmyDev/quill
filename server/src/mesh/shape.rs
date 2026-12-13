//! Making a model reply fit MeshCore messages: plain text, at most
//! [`MAX_TEXT`] bytes each. The mesh prompt asks for short answers; this enforces it.
//!
//! 1. Clean it up: drop Markdown, links and emoji, use plain punctuation.
//! 2. More parts than the person allows: ask the model once to say it shorter.
//! 3. Split what's left at sentences into numbered parts.

use super::radio::MAX_TEXT;
use crate::{llm::{self, ChatMessage}, slots::Holder, state::AppState, store};

/// What the shortening step aims for, leaving room under the hard limit.
const TARGET: usize = 140;
/// The shortening step stops reading the model past this many bytes.
const SHORTEN_LIMIT: usize = TARGET * 3;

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

/// Shown after the last part sent when more are held back for MORE.
pub const MORE_TAG: &str = " (MORE)";

fn digits(n: usize) -> usize {
    n.to_string().len()
}

/// Splits an answer into radio messages. One that fits goes as it is;
/// otherwise each piece leaves room for its "2/3 " marker and a " (MORE)".
pub fn split(text: &str) -> Vec<String> {
    let text = text.trim();
    if text.is_empty() {
        return Vec::new();
    }
    if text.len() <= MAX_TEXT {
        return vec![text.to_string()];
    }
    // The marker grows with the count ("10/12 "), so split again if it did.
    let mut width = 1;
    loop {
        let parts = split_into(text, MAX_TEXT - (2 * width + 2) - MORE_TAG.len());
        if digits(parts.len()) <= width {
            return parts;
        }
        width = digits(parts.len());
    }
}

/// Pieces of at most `budget` bytes, broken at a sentence end, else after a
/// comma or semicolon, else at a space; never inside a character. A break
/// has to keep at least a third of the room, so pieces don't come out tiny.
fn split_into(text: &str, budget: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = text;
    while rest.len() > budget {
        let window = super::radio::clip(rest, budget);
        let min = budget / 3;
        let after = |marks: &[char]| {
            window
                .char_indices()
                .rev()
                .map(|(i, c)| (i + c.len_utf8(), c))
                .find(|&(end, c)| marks.contains(&c) && rest[end..].starts_with(' '))
                .map(|(end, _)| end)
                .filter(|&end| end >= min)
        };
        let cut = after(&['.', '!', '?'])
            .or_else(|| after(&[',', ';', ':']))
            .or_else(|| window.rfind(' ').filter(|&i| i >= min))
            .unwrap_or(window.len());
        out.push(rest[..cut].trim_end().to_string());
        rest = rest[cut..].trim_start();
    }
    if !rest.is_empty() {
        out.push(rest.to_string());
    }
    out
}

/// Part `i` as it goes over the air: numbered when there's more than one,
/// with " (MORE)" when it's the last one sent for now.
pub fn part_text(parts: &[String], i: usize, more: bool) -> String {
    if parts.len() == 1 {
        return parts[0].clone();
    }
    let tag = if more { MORE_TAG } else { "" };
    format!("{}/{} {}{tag}", i + 1, parts.len(), parts[i])
}

/// Drops a sentence the model didn't get to finish, when there's a finished one before it.
pub fn drop_unfinished(text: &str) -> &str {
    let text = text.trim_end();
    if text.ends_with(['.', '!', '?', '"', ')']) {
        return text;
    }
    let end = text
        .char_indices()
        .rev()
        .find(|&(i, c)| matches!(c, '.' | '!' | '?') && text[i + 1..].starts_with(' '))
        .map(|(i, _)| i + 1);
    end.map_or(text, |e| &text[..e])
}

/// The reply as radio messages. If it needs more than `allowance` of them,
/// the model gets one go at saying it shorter, and the shorter version wins.
/// `cut`: the model was stopped early, so its last sentence may be unfinished.
pub async fn prepare(s: &AppState, reply: &str, allowance: usize, cut: bool) -> Vec<String> {
    let clean = sanitize(reply);
    let clean = if cut { drop_unfinished(&clean).to_string() } else { clean };
    let parts = split(&clean);
    if parts.len() <= allowance {
        return parts;
    }
    match shorten(s, &clean).await {
        // A rewrite that ran into the length limit was cut off, not shortened.
        Ok(t) if t.len() > SHORTEN_LIMIT => tracing::info!("mesh: the shorter version ran long; keeping the original"),
        Ok(t) => {
            let shorter = sanitize(&t);
            if !shorter.is_empty() && shorter.len() < clean.len() {
                return split(&shorter);
            }
        }
        Err(e) => tracing::warn!("mesh: couldn't shorten a reply: {e}"),
    }
    parts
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
    llm::complete(&s.http, &model.base_url, &model.api_key, &model.model, messages, SHORTEN_LIMIT).await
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
    fn drops_only_an_unfinished_last_sentence() {
        assert_eq!(drop_unfinished("It's cold. Bring a coat and"), "It's cold.");
        assert_eq!(drop_unfinished("It's cold. Bring a coat."), "It's cold. Bring a coat.");
        assert_eq!(drop_unfinished("no sentence end at all"), "no sentence end at all");
        assert_eq!(drop_unfinished("Pi is 3.14 and"), "Pi is 3.14 and");
    }

    #[test]
    fn short_answers_go_whole_and_long_ones_split_at_sentences() {
        assert_eq!(split("  The gate is locked.  "), vec!["The gate is locked."]);
        assert!(split("   ").is_empty());

        let long = "The trail is open until sunset. Bring water and a warm jacket, because it gets cold after dark. \
                    Parking is free on weekdays but fills early. The upper loop is closed for repairs until March. \
                    Dogs must stay on a leash.";
        let parts = split(long);
        assert!(parts.len() >= 2);
        for p in &parts {
            assert!(p.len() + "9/9 ".len() + MORE_TAG.len() <= MAX_TEXT, "{p}");
            assert!(p.ends_with('.'), "breaks at a sentence: {p}");
        }
        assert_eq!(parts.join(" "), long.split_whitespace().collect::<Vec<_>>().join(" "));

        let sent: Vec<String> = (0..parts.len()).map(|i| part_text(&parts, i, i == 0)).collect();
        assert!(sent[0].starts_with(&format!("1/{} The trail", parts.len())) && sent[0].ends_with(" (MORE)"));
        assert!(sent.iter().all(|t| t.len() <= MAX_TEXT));
        assert_eq!(part_text(&["Hi".into()], 0, true), "Hi");
    }

    #[test]
    fn splits_without_sentences_or_spaces_and_never_mid_character() {
        let words = "word ".repeat(80);
        assert!(split(&words).iter().all(|p| !p.starts_with(' ') && !p.ends_with(' ') && p.split(' ').all(|w| w == "word")));
        let accents = "é".repeat(300);
        let parts = split(&accents);
        assert_eq!(parts.concat(), accents);
        assert!(parts.iter().all(|p| p.len() <= MAX_TEXT - 4 - MORE_TAG.len()));
        // Ten or more parts: the marker is wider, and still everything fits.
        let many = split(&"Sentence number one. ".repeat(80));
        assert!(many.len() >= 10);
        assert!((0..many.len()).all(|i| part_text(&many, i, true).len() <= MAX_TEXT));
    }
}
