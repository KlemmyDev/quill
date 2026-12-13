use rand::{seq::SliceRandom, Rng, RngCore};
use sha2::{Digest, Sha256};

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Today's date (UTC) as YYYY-MM-DD, for the system prompt.
pub fn today_string() -> String {
    // Howard Hinnant's days-to-civil algorithm.
    let z = now().div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

pub fn new_id() -> String {
    uuid::Uuid::now_v7().to_string()
}

/// 32 random bytes, hex encoded. Used for session tokens.
pub fn random_token() -> String {
    let mut b = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut b);
    hex::encode(b)
}

pub fn sha256_hex(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}

/// A one-time password a parent can read out loud: `maple-otter-47`.
pub fn temp_password() -> String {
    const WORDS: &[&str] = &[
        "maple", "otter", "river", "comet", "pebble", "lantern", "meadow", "falcon", "harbor",
        "cedar", "puffin", "orbit", "willow", "badger", "ember", "tulip", "glacier", "acorn",
        "nimbus", "quokka", "saffron", "thistle", "walrus", "zephyr",
    ];
    let mut rng = rand::thread_rng();
    let a = WORDS.choose(&mut rng).unwrap();
    let mut b = WORDS.choose(&mut rng).unwrap();
    while b == a {
        b = WORDS.choose(&mut rng).unwrap();
    }
    format!("{a}-{b}-{}", rng.gen_range(10..100))
}

/// Usernames become folder names, so keep them plain.
pub fn valid_username(u: &str) -> bool {
    (2..=32).contains(&u.len())
        && u.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
        && !u.starts_with('.')
}

/// A chat title from the first message: first line, trimmed to ~48 chars on a word.
pub fn title_from(text: &str) -> String {
    let line = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
    if line.chars().count() <= 48 {
        return if line.is_empty() { "New chat".into() } else { line.to_string() };
    }
    let mut out = String::new();
    for word in line.split_whitespace() {
        if out.chars().count() + word.chars().count() + 1 > 46 {
            break;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    if out.is_empty() {
        out = line.chars().take(46).collect();
    }
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames() {
        assert!(valid_username("emma"));
        assert!(valid_username("dad.k"));
        assert!(!valid_username(".hidden"));
        assert!(!valid_username("a/b"));
        assert!(!valid_username("e"));
    }

    #[test]
    fn titles() {
        assert_eq!(title_from("Plan dinners"), "Plan dinners");
        assert_eq!(title_from("   \n"), "New chat");
        let t = title_from("Can you help me plan five weeknight dinners that the kids will actually eat please");
        assert!(t.ends_with('…') && t.chars().count() <= 47, "{t}");
    }

    #[test]
    fn temp_passwords_have_three_parts() {
        let p = temp_password();
        assert_eq!(p.split('-').count(), 3);
    }
}

static STARTED: std::sync::OnceLock<i64> = std::sync::OnceLock::new();

/// When this Quill started (unix seconds).
pub fn started() -> i64 {
    *STARTED.get_or_init(now)
}
