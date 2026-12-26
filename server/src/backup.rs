//! Backups and moving files.
//!
//! A backup is one zip of everything Quill keeps: a consistent copy of the
//! database (VACUUM INTO), the keys that unlock saved connector secrets, and
//! every person's folder. The same zip moves Quill to a new computer: drop it
//! in as `restore.zip` (or open it during setup) and Quill unpacks it at start.

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

use crate::{store, util::now};

pub const PREFIX: &str = "quill-backup-";
/// Files beside the database that belong in a backup.
const KEYS: &[&str] = &["secret.key", "push-key"];
/// Folders not worth copying (rebuildable, often huge).
const SKIP_DIRS: &[&str] = &["node_modules", "target", ".venv", "__pycache__", ".cache", "mirror.git"];
const RESTORE: &str = "restore.zip";

static RUNNING: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Plan {
    #[serde(default = "yes")]
    pub on: bool,
    /// Local hour (0–23) for the nightly backup.
    #[serde(default = "two")]
    pub hour: u8,
    /// How many backups to keep.
    #[serde(default = "seven")]
    pub keep: u32,
}
fn yes() -> bool {
    true
}
fn two() -> u8 {
    2
}
fn seven() -> u32 {
    7
}
impl Default for Plan {
    fn default() -> Self {
        Plan { on: true, hour: 2, keep: 7 }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Last {
    pub at: i64,
    pub ok: bool,
    pub bytes: u64,
    pub error: Option<String>,
    pub name: Option<String>,
}

#[derive(Serialize)]
pub struct Saved {
    pub name: String,
    pub bytes: u64,
    pub at: i64,
}

pub fn dir(data: &Path) -> PathBuf {
    data.join("backups")
}

pub async fn plan(db: &SqlitePool) -> Plan {
    store::get_setting(db, "backup_plan").await.ok().flatten().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

pub async fn save_plan(db: &SqlitePool, p: &Plan) -> sqlx::Result<()> {
    store::set_setting(db, "backup_plan", &serde_json::to_string(p).unwrap_or_default()).await
}

pub async fn last(db: &SqlitePool) -> Option<Last> {
    store::get_setting(db, "backup_last").await.ok().flatten().and_then(|v| serde_json::from_str(&v).ok())
}

pub fn running() -> bool {
    RUNNING.load(Ordering::SeqCst)
}

/// A name we made ourselves, safe to open from a request.
pub fn valid_name(name: &str) -> bool {
    name.starts_with(PREFIX)
        && name.ends_with(".zip")
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
        && !name.contains("..")
}

pub fn list(data: &Path) -> Vec<Saved> {
    let mut out: Vec<Saved> = std::fs::read_dir(dir(data))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let meta = e.metadata().ok()?;
            let at = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs() as i64;
            valid_name(&name).then_some(Saved { name, bytes: meta.len(), at })
        })
        .collect();
    out.sort_by(|a, b| b.at.cmp(&a.at));
    out
}

/// Make a backup now. Returns its name. Only one runs at a time.
pub async fn run(db: &SqlitePool, data: &Path) -> Result<String, String> {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err("A backup is already running.".into());
    }
    let result = make(db, data).await;
    RUNNING.store(false, Ordering::SeqCst);
    let rec = match &result {
        Ok((name, bytes)) => Last { at: now(), ok: true, bytes: *bytes, error: None, name: Some(name.clone()) },
        Err(e) => Last { at: now(), ok: false, bytes: 0, error: Some(e.clone()), name: None },
    };
    let _ = store::set_setting(db, "backup_last", &serde_json::to_string(&rec).unwrap_or_default()).await;
    if result.is_ok() {
        let keep = plan(db).await.keep.max(1) as usize;
        for old in list(data).into_iter().skip(keep) {
            let _ = std::fs::remove_file(dir(data).join(old.name));
        }
    }
    result.map(|(n, _)| n)
}

async fn make(db: &SqlitePool, data: &Path) -> Result<(String, u64), String> {
    let out_dir = dir(data);
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("Couldn't make the backups folder: {e}"))?;
    let stamp = jiff::Zoned::now().strftime("%Y-%m-%d-%H%M").to_string();
    let name = format!("{PREFIX}{stamp}.zip");
    let snap = out_dir.join(format!(".snapshot-{stamp}.db"));
    let _ = std::fs::remove_file(&snap);
    let quoted = snap.to_string_lossy().replace('\'', "''");
    sqlx::query(&format!("VACUUM INTO '{quoted}'")).execute(db).await.map_err(|e| format!("Couldn't copy the database: {e}"))?;
    let (data, out_dir, snap2, name2) = (data.to_path_buf(), out_dir.clone(), snap.clone(), name.clone());
    let res = tokio::task::spawn_blocking(move || write_zip(&data, &out_dir.join(&name2), &snap2)).await;
    let _ = std::fs::remove_file(&snap);
    match res {
        Ok(Ok(bytes)) => Ok((name, bytes)),
        Ok(Err(e)) => {
            let _ = std::fs::remove_file(dir_of(&snap).join(&name));
            Err(format!("Couldn't write the backup: {e}"))
        }
        Err(e) => Err(format!("The backup stopped: {e}")),
    }
}

fn dir_of(p: &Path) -> PathBuf {
    p.parent().map(Path::to_path_buf).unwrap_or_default()
}

fn write_zip(data: &Path, target: &Path, snapshot: &Path) -> std::io::Result<u64> {
    let part = target.with_extension("zip.part");
    let file = std::fs::File::create(&part)?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .large_file(true);
    let add = |zip: &mut zip::ZipWriter<std::fs::File>, name: &str, path: &Path| -> std::io::Result<()> {
        zip.start_file(name, opts).map_err(std::io::Error::other)?;
        let mut f = std::fs::File::open(path)?;
        std::io::copy(&mut f, zip)?;
        Ok(())
    };
    add(&mut zip, "quill.db", snapshot)?;
    for k in KEYS {
        let p = data.join(k);
        if p.is_file() {
            add(&mut zip, k, &p)?;
        }
    }
    let users = data.join("users");
    let mut stack = vec![users.clone()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d)?.flatten() {
            let p = e.path();
            let ft = e.file_type()?;
            if ft.is_symlink() {
                continue;
            }
            let rel = p.strip_prefix(data).unwrap_or(&p).to_string_lossy().replace('\\', "/");
            if ft.is_dir() {
                if !SKIP_DIRS.contains(&e.file_name().to_string_lossy().as_ref()) {
                    zip.add_directory(format!("{rel}/"), opts).map_err(std::io::Error::other)?;
                    stack.push(p);
                }
            } else if ft.is_file() {
                add(&mut zip, &rel, &p)?;
            }
        }
    }
    let mut readme = String::from(
        "Quill backup.\n\nTo restore or move Quill: install Quill on the computer, then either open this file\n\
         on the first setup screen, or copy it into Quill's data folder as restore.zip and restart Quill.\n\
         It holds everyone's chats, artifacts, memory notes, projects and the keys for saved connectors:\n\
         keep it somewhere private.\n",
    );
    readme.push_str(&format!("\nMade {}\n", jiff::Zoned::now().strftime("%Y-%m-%d %H:%M")));
    zip.start_file("README.txt", opts).map_err(std::io::Error::other)?;
    zip.write_all(readme.as_bytes())?;
    zip.finish().map_err(std::io::Error::other)?;
    std::fs::rename(&part, target)?;
    Ok(std::fs::metadata(target)?.len())
}

/// Check a file looks like one of our backups before staging it.
#[cfg(test)]
pub fn looks_like_backup(bytes: &[u8]) -> Result<(), String> {
    check(std::io::Cursor::new(bytes))
}

pub fn file_looks_like_backup(path: &Path) -> Result<(), String> {
    check(std::fs::File::open(path).map_err(|e| e.to_string())?)
}

fn check<R: Read + std::io::Seek>(r: R) -> Result<(), String> {
    let mut z = zip::ZipArchive::new(r).map_err(|_| "That isn't a Quill backup (not a zip file).".to_string())?;
    let mut db = z.by_name("quill.db").map_err(|_| "That zip has no Quill database in it.".to_string())?;
    let mut head = [0u8; 16];
    db.read_exact(&mut head).map_err(|_| "The database in that file is damaged.".to_string())?;
    if &head != b"SQLite format 3\0" {
        return Err("The database in that file is damaged.".into());
    }
    Ok(())
}

/// Where an upload is written before it's checked and staged.
pub fn upload_path(data: &Path) -> PathBuf {
    data.join("restore.zip.part")
}

/// Move a checked upload into place for the next start.
pub fn stage_uploaded(data: &Path) -> std::io::Result<()> {
    std::fs::rename(upload_path(data), data.join(RESTORE))
}

#[cfg(test)]
pub fn stage_restore(data: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let p = data.join(RESTORE);
    std::fs::write(p.with_extension("zip.part"), bytes)?;
    std::fs::rename(p.with_extension("zip.part"), p)
}

/// At start, before the database opens: unpack `restore.zip` if one is
/// waiting. What was there before is moved aside, not deleted.
pub fn restore_if_waiting(data: &Path) -> anyhow::Result<bool> {
    let src = data.join(RESTORE);
    if !src.is_file() {
        return Ok(false);
    }
    let file = std::fs::File::open(&src)?;
    let mut z = zip::ZipArchive::new(file)?;
    if z.by_name("quill.db").is_err() {
        anyhow::bail!("restore.zip has no quill.db in it");
    }
    let aside = data.join(format!("before-restore-{}", now()));
    std::fs::create_dir_all(&aside)?;
    for name in ["quill.db", "quill.db-wal", "quill.db-shm", "secret.key", "push-key", "users"] {
        let p = data.join(name);
        if p.exists() {
            std::fs::rename(&p, aside.join(name))?;
        }
    }
    for i in 0..z.len() {
        let mut f = z.by_index(i)?;
        let Some(rel) = f.enclosed_name() else { continue };
        let first = rel.components().next().map(|c| c.as_os_str().to_string_lossy().to_string()).unwrap_or_default();
        let allowed = rel == Path::new("quill.db") || KEYS.iter().any(|k| rel == Path::new(k)) || first == "users";
        if !allowed {
            continue;
        }
        let out = data.join(&rel);
        if f.is_dir() {
            std::fs::create_dir_all(&out)?;
            continue;
        }
        if let Some(p) = out.parent() {
            std::fs::create_dir_all(p)?;
        }
        let mut w = std::fs::File::create(&out)?;
        std::io::copy(&mut f, &mut w)?;
    }
    std::fs::create_dir_all(data.join("users"))?;
    std::fs::rename(&src, aside.join(RESTORE))?;
    tracing::info!("restored from restore.zip; the old data is in {}", aside.display());
    Ok(true)
}

/// The nightly backup.
pub async fn nightly(db: SqlitePool, data: PathBuf) {
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(300)).await;
        let p = plan(&db).await;
        if !p.on {
            continue;
        }
        let now_local = jiff::Zoned::now();
        if now_local.hour() as u8 != p.hour {
            continue;
        }
        let done_recently = last(&db).await.is_some_and(|l| l.ok && now() - l.at < 20 * 3600);
        if done_recently {
            continue;
        }
        match run(&db, &data).await {
            Ok(n) => tracing::info!("nightly backup {n}"),
            Err(e) => tracing::warn!("nightly backup failed: {e}"),
        }
    }
}

/// Size of a folder, skipping symlinks.
pub fn folder_bytes(p: &Path) -> u64 {
    let mut total = 0;
    let mut stack = vec![p.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                stack.push(e.path());
            } else if ft.is_file() {
                total += e.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    total
}

/// Free and total bytes on the disk holding `p` (via `df`).
pub async fn disk(p: &Path) -> Option<(u64, u64)> {
    let out = tokio::process::Command::new("df").arg("-Pk").arg(p).output().await.ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let cols: Vec<&str> = text.lines().nth(1)?.split_whitespace().collect();
    let total: u64 = cols.get(1)?.parse().ok()?;
    let free: u64 = cols.get(3)?.parse().ok()?;
    Some((free * 1024, total * 1024))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn backup_and_restore_round_trip() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().to_path_buf();
        std::fs::create_dir_all(data.join("users/emma/memory")).unwrap();
        std::fs::create_dir_all(data.join("users/dad/code/app/node_modules/x")).unwrap();
        std::fs::write(data.join("users/emma/memory/food.md"), "no mushrooms").unwrap();
        std::fs::write(data.join("users/dad/code/app/node_modules/x/big.js"), "skip me").unwrap();
        std::fs::write(data.join("secret.key"), "key").unwrap();
        let db = crate::db::open(&data.join("quill.db")).await.unwrap();
        store::set_setting(&db, "marker", "before").await.unwrap();

        let name = run(&db, &data).await.unwrap();
        assert!(valid_name(&name));
        let bytes = std::fs::read(dir(&data).join(&name)).unwrap();
        looks_like_backup(&bytes).unwrap();
        assert!(looks_like_backup(b"not a zip").is_err());
        assert_eq!(list(&data).len(), 1);

        // Change things, then restore the backup over them.
        store::set_setting(&db, "marker", "after").await.unwrap();
        db.close().await;
        std::fs::write(data.join("users/emma/memory/food.md"), "changed").unwrap();
        stage_restore(&data, &bytes).unwrap();
        assert!(restore_if_waiting(&data).unwrap());
        assert!(!restore_if_waiting(&data).unwrap());
        assert_eq!(std::fs::read_to_string(data.join("users/emma/memory/food.md")).unwrap(), "no mushrooms");
        assert!(!data.join("users/dad/code/app/node_modules").exists());
        assert_eq!(std::fs::read_to_string(data.join("secret.key")).unwrap(), "key");
        let db = crate::db::open(&data.join("quill.db")).await.unwrap();
        assert_eq!(store::get_setting(&db, "marker").await.unwrap().as_deref(), Some("before"));
        assert!(!valid_name("../x.zip") && !valid_name("quill-backup-a/../b.zip"));
    }
}
