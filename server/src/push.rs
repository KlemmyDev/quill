//! Web Push: tell someone their reply is ready when they're not looking.
//!
//! Browsers (and iPhones with Quill on the Home Screen) hand us a push
//! subscription: an endpoint at their push service plus two keys. To notify
//! them we encrypt a small JSON message for that browser (RFC 8291,
//! aes128gcm) and POST it to the endpoint, signed with this server's own key
//! (VAPID, RFC 8292) so the push service knows who's sending.

use std::{
    collections::HashMap,
    path::Path,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use aes_gcm::{aead::Aead, Aes128Gcm, KeyInit};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use hkdf::Hkdf;
use p256::{
    ecdh::diffie_hellman,
    ecdsa::{signature::Signer, Signature, SigningKey},
    elliptic_curve::sec1::ToEncodedPoint,
    PublicKey, SecretKey,
};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::Sha256;
use sqlx::SqlitePool;

use crate::state::AppState;

// ---------- this server's key ----------

static KEY: OnceLock<SigningKey> = OnceLock::new();

/// This server's signing key, made once and kept in the data folder.
pub fn server_key(data_dir: &Path) -> &'static SigningKey {
    KEY.get_or_init(|| {
        let path = data_dir.join("push-key");
        if let Ok(hex) = std::fs::read_to_string(&path) {
            if let Some(k) = hex::decode(hex.trim()).ok().and_then(|b| SigningKey::from_slice(&b).ok()) {
                return k;
            }
        }
        let key = SigningKey::random(&mut OsRng);
        let _ = std::fs::write(&path, hex::encode(key.to_bytes()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
        key
    })
}

/// The public half, as browsers want it for `applicationServerKey`.
pub fn public_key(data_dir: &Path) -> String {
    let point = server_key(data_dir).verifying_key().to_encoded_point(false);
    B64.encode(point.as_bytes())
}

// ---------- who's looking ----------

/// When each person last said Quill was on their screen (or that it wasn't).
fn presence() -> &'static Mutex<HashMap<String, (bool, Instant)>> {
    static P: OnceLock<Mutex<HashMap<String, (bool, Instant)>>> = OnceLock::new();
    P.get_or_init(Default::default)
}

/// Open pages report every minute while visible, and once when hidden.
pub fn set_presence(user_id: &str, visible: bool) {
    presence().lock().unwrap().insert(user_id.to_string(), (visible, Instant::now()));
}

/// Is Quill on this person's screen right now? A report older than two
/// minutes doesn't count (a phone that slept never says goodbye).
fn looking(user_id: &str) -> bool {
    presence()
        .lock()
        .unwrap()
        .get(user_id)
        .is_some_and(|(visible, at)| *visible && at.elapsed() < Duration::from_secs(120))
}

// ---------- subscriptions ----------

#[derive(Deserialize)]
pub struct SubscriptionKeys {
    pub p256dh: String,
    pub auth: String,
}

#[derive(Deserialize)]
pub struct Subscription {
    pub endpoint: String,
    pub keys: SubscriptionKeys,
}

pub async fn save(db: &SqlitePool, user_id: &str, sub: &Subscription) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth",
    )
    .bind(&sub.endpoint)
    .bind(user_id)
    .bind(&sub.keys.p256dh)
    .bind(&sub.keys.auth)
    .bind(crate::util::now())
    .execute(db)
    .await?;
    Ok(())
}

pub async fn remove(db: &SqlitePool, user_id: &str, endpoint: &str) -> sqlx::Result<()> {
    sqlx::query("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").bind(endpoint).bind(user_id).execute(db).await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Row {
    endpoint: String,
    p256dh: String,
    auth: String,
}

// ---------- sending ----------

#[derive(Serialize)]
pub struct Note {
    pub title: String,
    pub body: String,
    /// Where tapping it goes, e.g. /chat/<id>.
    pub url: String,
    /// Notes with the same tag replace each other (one per chat).
    pub tag: String,
}

/// A reply finished: let them know, unless Quill is on their screen.
pub async fn reply_ready(s: AppState, user_id: String, chat_id: String, reply: String) {
    if looking(&user_id) {
        return;
    }
    let title: Option<String> = sqlx::query_scalar("SELECT title FROM chats WHERE id = ?").bind(&chat_id).fetch_optional(&s.db).await.ok().flatten().flatten();
    let note = Note {
        title: title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "Quill replied".into()),
        body: snippet(&reply),
        url: format!("/chat/{chat_id}"),
        tag: format!("chat-{chat_id}"),
    };
    send_to_user(&s, &user_id, &note).await;
}

/// Part of a mesh answer stayed behind (held for MORE, lost, or over the
/// day's limit): the whole answer is in the chat. Sent even while Quill is
/// open somewhere, since the person is probably on the radio, not the app.
pub async fn mesh_held(s: &AppState, user_id: &str, chat_id: &str) {
    let note = Note {
        title: "Full answer from the mesh is ready".into(),
        body: "Only part of it went over the radio. The whole answer is in the chat.".into(),
        url: format!("/chat/{chat_id}"),
        tag: format!("mesh-{chat_id}"),
    };
    send_to_user(s, user_id, &note).await;
}

/// Send to every device this person turned notifications on for. Devices
/// the push service says are gone are forgotten. Returns how many got it.
pub async fn send_to_user(s: &AppState, user_id: &str, note: &Note) -> usize {
    let rows: Vec<Row> = match sqlx::query_as("SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?").bind(user_id).fetch_all(&s.db).await {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!("push: reading subscriptions: {e}");
            return 0;
        }
    };
    let payload = serde_json::to_vec(note).unwrap_or_default();
    let key = server_key(&s.cfg.data_dir);
    let mut sent = 0;
    for row in rows {
        match send_one(&s.http, key, &row, &payload).await {
            Sent::Yes => sent += 1,
            Sent::Failed => {}
            Sent::Gone => {
                let _ = sqlx::query("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(&row.endpoint).execute(&s.db).await;
            }
        }
    }
    sent
}

enum Sent {
    Yes,
    /// Didn't get through this time (offline, push service hiccup).
    Failed,
    /// The subscription no longer works (or never did): forget it.
    Gone,
}

async fn send_one(http: &reqwest::Client, key: &SigningKey, row: &Row, payload: &[u8]) -> Sent {
    let (Ok(ua_public), Ok(auth)) = (B64.decode(row.p256dh.trim_end_matches('=')), B64.decode(row.auth.trim_end_matches('='))) else {
        return Sent::Gone;
    };
    let Some(body) = encrypt(&ua_public, &auth, payload) else {
        return Sent::Gone;
    };
    let Some(aud) = origin(&row.endpoint) else {
        return Sent::Gone;
    };
    let res = http
        .post(&row.endpoint)
        .header("TTL", "86400")
        .header("Urgency", "normal")
        .header("Content-Encoding", "aes128gcm")
        .header("Content-Type", "application/octet-stream")
        .header("Authorization", vapid_header(key, &aud))
        .body(body)
        .timeout(Duration::from_secs(15))
        .send()
        .await;
    match res {
        Ok(r) if r.status().is_success() => Sent::Yes,
        // 404/410: unsubscribed or expired. 403 with a bad key, 400 with a bad
        // subscription: it won't start working, so drop it too.
        Ok(r) if matches!(r.status().as_u16(), 400 | 403 | 404 | 410) => {
            tracing::info!("push: dropping a subscription ({})", r.status());
            Sent::Gone
        }
        Ok(r) => {
            tracing::warn!("push: {} from {}", r.status(), aud);
            Sent::Failed
        }
        Err(e) => {
            tracing::warn!("push: sending to {aud}: {e}");
            Sent::Failed
        }
    }
}

/// First line or so of the reply, as plain text.
fn snippet(reply: &str) -> String {
    let plain: String = reply
        .lines()
        .map(|l| l.trim().trim_start_matches(['#', '>', '-', '*', ' ']).trim())
        .filter(|l| !l.is_empty() && !l.starts_with("```") && !l.starts_with('|') && !l.starts_with('<'))
        .collect::<Vec<_>>()
        .join(" ")
        .replace("**", "")
        .replace('`', "");
    let mut out: String = plain.chars().take(140).collect();
    if plain.chars().count() > 140 {
        out.push('…');
    }
    if out.is_empty() {
        "Your reply is ready.".into()
    } else {
        out
    }
}

fn origin(endpoint: &str) -> Option<String> {
    let url = reqwest::Url::parse(endpoint).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

/// `vapid t=<signed token>, k=<our public key>` for the push service at `aud`.
fn vapid_header(key: &SigningKey, aud: &str) -> String {
    let exp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) + 12 * 3600;
    let contact = std::env::var("QUILL_PUSH_CONTACT").unwrap_or_else(|_| "mailto:quill@example.com".into());
    let header = B64.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
    let claims = B64.encode(json!({ "aud": aud, "exp": exp, "sub": contact }).to_string());
    let signing_input = format!("{header}.{claims}");
    let sig: Signature = key.sign(signing_input.as_bytes());
    let public = B64.encode(key.verifying_key().to_encoded_point(false).as_bytes());
    format!("vapid t={signing_input}.{}, k={public}", B64.encode(sig.to_bytes()))
}

/// Encrypt `payload` for one browser (RFC 8291, one aes128gcm record).
fn encrypt(ua_public: &[u8], auth: &[u8], payload: &[u8]) -> Option<Vec<u8>> {
    let mut salt = [0u8; 16];
    OsRng.fill_bytes(&mut salt);
    encrypt_with(&SecretKey::random(&mut OsRng), &salt, ua_public, auth, payload)
}

/// `encrypt` with a given one-off key and salt (fixed in tests).
fn encrypt_with(as_secret: &SecretKey, salt: &[u8; 16], ua_public: &[u8], auth: &[u8], payload: &[u8]) -> Option<Vec<u8>> {
    let ua_key = PublicKey::from_sec1_bytes(ua_public).ok()?;
    let as_public = as_secret.public_key().to_encoded_point(false);
    let shared = diffie_hellman(as_secret.to_nonzero_scalar(), ua_key.as_affine());

    let mut key_info = b"WebPush: info\0".to_vec();
    key_info.extend_from_slice(ua_public);
    key_info.extend_from_slice(as_public.as_bytes());
    let mut ikm = [0u8; 32];
    Hkdf::<Sha256>::new(Some(auth), shared.raw_secret_bytes()).expand(&key_info, &mut ikm).ok()?;

    let hk = Hkdf::<Sha256>::new(Some(salt), &ikm);
    let mut cek = [0u8; 16];
    let mut nonce = [0u8; 12];
    hk.expand(b"Content-Encoding: aes128gcm\0", &mut cek).ok()?;
    hk.expand(b"Content-Encoding: nonce\0", &mut nonce).ok()?;

    let mut plain = payload.to_vec();
    plain.push(2); // last (and only) record
    let cipher = Aes128Gcm::new_from_slice(&cek).ok()?.encrypt((&nonce).into(), plain.as_slice()).ok()?;

    let mut body = Vec::with_capacity(16 + 4 + 1 + 65 + cipher.len());
    body.extend_from_slice(salt);
    body.extend_from_slice(&4096u32.to_be_bytes());
    body.push(as_public.as_bytes().len() as u8);
    body.extend_from_slice(as_public.as_bytes());
    body.extend_from_slice(&cipher);
    Some(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The worked example in RFC 8291, Appendix A: same keys and salt must
    /// give exactly the same bytes.
    #[test]
    fn matches_rfc8291_example() {
        let d = |s: &str| B64.decode(s).unwrap();
        let as_secret = SecretKey::from_slice(&d("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw")).unwrap();
        let salt: [u8; 16] = d("DGv6ra1nlYgDCS1FRnbzlw").try_into().unwrap();
        let ua_public = d("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4");
        let auth = d("BTBZMqHH6r4Tts7J_aSIgg");
        let body = encrypt_with(&as_secret, &salt, &ua_public, &auth, b"When I grow up, I want to be a watermelon").unwrap();
        assert_eq!(
            B64.encode(body),
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
        );
    }

    /// Decrypt as a browser would, to check `encrypt` end to end.
    fn decrypt(ua_secret: &SecretKey, auth: &[u8], body: &[u8]) -> Vec<u8> {
        let salt = &body[..16];
        let idlen = body[20] as usize;
        let as_public = &body[21..21 + idlen];
        let cipher = &body[21 + idlen..];
        let shared = diffie_hellman(ua_secret.to_nonzero_scalar(), PublicKey::from_sec1_bytes(as_public).unwrap().as_affine());
        let ua_public = ua_secret.public_key().to_encoded_point(false);
        let mut key_info = b"WebPush: info\0".to_vec();
        key_info.extend_from_slice(ua_public.as_bytes());
        key_info.extend_from_slice(as_public);
        let mut ikm = [0u8; 32];
        Hkdf::<Sha256>::new(Some(auth), shared.raw_secret_bytes()).expand(&key_info, &mut ikm).unwrap();
        let hk = Hkdf::<Sha256>::new(Some(salt), &ikm);
        let (mut cek, mut nonce) = ([0u8; 16], [0u8; 12]);
        hk.expand(b"Content-Encoding: aes128gcm\0", &mut cek).unwrap();
        hk.expand(b"Content-Encoding: nonce\0", &mut nonce).unwrap();
        let mut plain = Aes128Gcm::new_from_slice(&cek).unwrap().decrypt((&nonce).into(), cipher).unwrap();
        assert_eq!(plain.pop(), Some(2));
        plain
    }

    #[test]
    fn encrypts_for_the_browser() {
        let ua_secret = SecretKey::random(&mut OsRng);
        let ua_public = ua_secret.public_key().to_encoded_point(false);
        let auth = [7u8; 16];
        let body = encrypt(ua_public.as_bytes(), &auth, br#"{"title":"hi"}"#).unwrap();
        assert_eq!(u32::from_be_bytes(body[16..20].try_into().unwrap()), 4096);
        assert_eq!(decrypt(&ua_secret, &auth, &body), br#"{"title":"hi"}"#);
    }

    #[test]
    fn vapid_token_verifies() {
        use p256::ecdsa::{signature::Verifier, VerifyingKey};
        let key = SigningKey::random(&mut OsRng);
        let h = vapid_header(&key, "https://web.push.apple.com");
        let t = h.strip_prefix("vapid t=").unwrap().split(", k=").next().unwrap();
        let (input, sig) = t.rsplit_once('.').unwrap();
        let sig = Signature::from_slice(&B64.decode(sig).unwrap()).unwrap();
        VerifyingKey::from(&key).verify(input.as_bytes(), &sig).unwrap();
        let claims: serde_json::Value = serde_json::from_slice(&B64.decode(input.split('.').nth(1).unwrap()).unwrap()).unwrap();
        assert_eq!(claims["aud"], "https://web.push.apple.com");
    }

    #[test]
    fn snippet_is_plain() {
        assert_eq!(snippet("## Plan\n\n- **Mon**: rice\n```py\nx\n```"), "Plan Mon: rice x");
        assert_eq!(snippet(""), "Your reply is ready.");
    }

    #[test]
    fn presence_expires() {
        set_presence("u-test", true);
        assert!(looking("u-test"));
        set_presence("u-test", false);
        assert!(!looking("u-test"));
    }
}
