//! Encrypting connector keys at rest. The key lives in `data/secret.key`
//! (made on first start, readable only by Quill), so a copied database alone
//! doesn't give away anyone's tokens.

use std::{path::Path, sync::OnceLock};

use base64::{engine::general_purpose::STANDARD, Engine};
use chacha20poly1305::{
    aead::{Aead, AeadCore, KeyInit, OsRng},
    XChaCha20Poly1305, XNonce,
};

static KEY: OnceLock<[u8; 32]> = OnceLock::new();

pub fn init(data_dir: &Path) -> anyhow::Result<()> {
    let path = data_dir.join("secret.key");
    // Only a missing file gets a new key. Anything else (unreadable, the
    // wrong size) stops Quill, because replacing the key would make every
    // saved connector key unreadable.
    let key: [u8; 32] = match std::fs::read(&path) {
        Ok(b) if b.len() == 32 => b.try_into().unwrap(),
        Ok(b) => anyhow::bail!(
            "{} should be 32 bytes but is {}. Restore it from a backup, or delete it to start over (saved connector keys will then need entering again).",
            path.display(),
            b.len()
        ),
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            anyhow::bail!("couldn't read {}: {e}", path.display())
        }
        Err(_) => {
            let k: [u8; 32] = rand::random();
            std::fs::write(&path, k)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
            }
            k
        }
    };
    let _ = KEY.set(key);
    Ok(())
}

fn cipher() -> XChaCha20Poly1305 {
    XChaCha20Poly1305::new(KEY.get_or_init(rand::random).into())
}

pub fn seal(plain: &str) -> String {
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let mut out = nonce.to_vec();
    out.extend(cipher().encrypt(&nonce, plain.as_bytes()).expect("encrypt"));
    STANDARD.encode(out)
}

pub fn open(sealed: &str) -> Option<String> {
    let b = STANDARD.decode(sealed).ok()?;
    if b.len() < 24 {
        return None;
    }
    let (n, c) = b.split_at(24);
    String::from_utf8(cipher().decrypt(XNonce::from_slice(n), c).ok()?).ok()
}

#[cfg(test)]
mod tests {
    #[test]
    fn round_trip() {
        let s = super::seal("ghp_secret");
        assert!(!s.contains("ghp_secret"));
        assert_eq!(super::open(&s).as_deref(), Some("ghp_secret"));
        assert_eq!(super::open("nonsense"), None);
    }
}
