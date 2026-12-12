//! Files attached to chats: PDFs, Word documents and text files.
//!
//! The text is read once, when the file is uploaded, and kept in the
//! database; the file itself is saved in the person's own folder
//! (`users/<name>/uploads/<id>`) so they can download it again. Pictures
//! aren't read yet: that needs a vision model (homework photos, phase 3).

use std::{io::Read, path::Path};

use serde::Serialize;
use sqlx::SqlitePool;

use crate::util::now;

/// Largest file Quill accepts.
pub const MAX_BYTES: usize = 25 * 1024 * 1024;
/// Most text kept from one file (about 50k tokens); longer files are cut.
const MAX_TEXT: usize = 200_000;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct StoredFile {
    pub id: String,
    pub user_id: String,
    pub chat_id: Option<String>,
    pub name: String,
    pub mime: String,
    pub size: i64,
    pub pages: Option<i64>,
    #[serde(skip)]
    pub text: String,
    pub created_at: i64,
}

/// What a message carries about each file (no text).
#[derive(Debug, Clone, Serialize, serde::Deserialize, PartialEq)]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub mime: String,
    pub size: i64,
    pub pages: Option<i64>,
}

impl From<&StoredFile> for Attachment {
    fn from(f: &StoredFile) -> Self {
        Attachment { id: f.id.clone(), name: f.name.clone(), mime: f.mime.clone(), size: f.size, pages: f.pages }
    }
}

#[derive(Debug, PartialEq)]
pub enum Kind {
    Pdf,
    Docx,
    Text,
}

/// A file name safe to store and show: no folders, no control characters.
pub fn clean_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let s: String = base.chars().filter(|c| !c.is_control()).take(120).collect();
    let s = s.trim().trim_start_matches('.').to_string();
    if s.is_empty() { "file".into() } else { s }
}

const TEXT_EXTS: &[&str] = &[
    "txt", "md", "markdown", "csv", "tsv", "json", "yaml", "yml", "toml", "xml", "html", "htm", "log", "ini", "rtf", "py", "rs", "ts", "tsx", "js", "jsx", "java",
    "c", "h", "cpp", "cs", "go", "rb", "php", "sh", "sql", "css", "swift", "kt",
];

/// Decide how to read a file from its name and first bytes.
pub fn kind_of(name: &str, bytes: &[u8]) -> Result<Kind, &'static str> {
    let ext = name.rsplit('.').next().unwrap_or("").to_lowercase();
    if bytes.starts_with(b"%PDF") {
        return Ok(Kind::Pdf);
    }
    if ext == "docx" && bytes.starts_with(b"PK") {
        return Ok(Kind::Docx);
    }
    let picture = [b"\x89PNG".as_slice(), b"\xFF\xD8\xFF", b"GIF8", b"RIFF"].iter().any(|m| bytes.starts_with(m)) || bytes.get(4..12).is_some_and(|b| b.starts_with(b"ftyphei"));
    if picture || ["png", "jpg", "jpeg", "gif", "webp", "heic"].contains(&ext.as_str()) {
        return Err("Quill can't look at pictures yet. Send a PDF, Word document or text file.");
    }
    if ext == "doc" {
        return Err("Old Word files (.doc) can't be read. Save it as .docx or PDF and try again.");
    }
    if TEXT_EXTS.contains(&ext.as_str()) || std::str::from_utf8(&bytes[..bytes.len().min(4096)]).is_ok() {
        return Ok(Kind::Text);
    }
    Err("Quill can read PDFs, Word documents (.docx) and text files.")
}

pub fn mime_for(kind: &Kind, name: &str) -> &'static str {
    match kind {
        Kind::Pdf => "application/pdf",
        Kind::Docx => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Kind::Text if name.to_lowercase().ends_with(".csv") => "text/csv",
        Kind::Text if name.to_lowercase().ends_with(".md") => "text/markdown",
        Kind::Text => "text/plain",
    }
}

/// Read the text out of a file. Returns (text, pages).
pub fn extract(kind: &Kind, bytes: &[u8]) -> Result<(String, Option<i64>), String> {
    let (text, pages) = match kind {
        Kind::Text => (String::from_utf8_lossy(bytes).into_owned(), None),
        Kind::Pdf => {
            let pages = lopdf::Document::load_mem(bytes).ok().map(|d| d.get_pages().len() as i64);
            // The PDF reader can panic on unusual files; treat that as unreadable.
            let text = std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem(bytes))
                .map_err(|_| "Quill couldn't read this PDF.".to_string())?
                .map_err(|_| "Quill couldn't read this PDF.".to_string())?;
            (text, pages)
        }
        Kind::Docx => (docx_text(bytes).ok_or("Quill couldn't read this Word document.")?, None),
    };
    let text = tidy(&text);
    if text.trim().is_empty() {
        return Err(match kind {
            Kind::Pdf => "This PDF has no text Quill can read. It may be a scan or photo.".into(),
            _ => "This file is empty.".into(),
        });
    }
    Ok((text, pages))
}

/// The words in a .docx: paragraphs from word/document.xml, tags removed.
fn docx_text(bytes: &[u8]) -> Option<String> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).ok()?;
    let mut xml = String::new();
    zip.by_name("word/document.xml").ok()?.take(50 * 1024 * 1024).read_to_string(&mut xml).ok()?;
    let xml = xml.replace("</w:p>", "\n").replace("<w:tab/>", "\t").replace("<w:br/>", "\n");
    let mut out = String::with_capacity(xml.len() / 4);
    let mut in_tag = false;
    for c in xml.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    Some(out.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&"))
}

/// Collapse runs of blank lines and cap the length.
fn tidy(text: &str) -> String {
    let mut out = String::new();
    let mut blank = 0;
    for line in text.lines() {
        let line = line.trim_end();
        if line.trim().is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        out.push_str(line);
        out.push('\n');
        if out.len() > MAX_TEXT {
            let cut = out.char_indices().take_while(|(i, _)| *i < MAX_TEXT).last().map(|(i, _)| i).unwrap_or(0);
            out.truncate(cut);
            out.push_str("\n[The rest of this file was too long to include.]\n");
            break;
        }
    }
    out.trim().to_string()
}

pub fn path(data_dir: &Path, username: &str, id: &str) -> std::path::PathBuf {
    data_dir.join("users").join(username.to_lowercase()).join("uploads").join(id)
}

pub async fn insert(db: &SqlitePool, f: &StoredFile) -> sqlx::Result<()> {
    sqlx::query("INSERT INTO files (id, user_id, chat_id, name, mime, size, pages, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(&f.id)
        .bind(&f.user_id)
        .bind(&f.chat_id)
        .bind(&f.name)
        .bind(&f.mime)
        .bind(f.size)
        .bind(f.pages)
        .bind(&f.text)
        .bind(f.created_at)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn own_file(db: &SqlitePool, user_id: &str, id: &str) -> sqlx::Result<StoredFile> {
    sqlx::query_as("SELECT * FROM files WHERE id = ? AND user_id = ?").bind(id).bind(user_id).fetch_one(db).await
}

pub async fn by_ids(db: &SqlitePool, ids: &[String]) -> sqlx::Result<Vec<StoredFile>> {
    let mut out = vec![];
    for id in ids {
        if let Some(f) = sqlx::query_as::<_, StoredFile>("SELECT * FROM files WHERE id = ?").bind(id).fetch_optional(db).await? {
            out.push(f);
        }
    }
    Ok(out)
}

pub async fn attach_to_chat(db: &SqlitePool, ids: &[String], chat_id: &str) -> sqlx::Result<()> {
    for id in ids {
        sqlx::query("UPDATE files SET chat_id = ? WHERE id = ?").bind(chat_id).bind(id).execute(db).await?;
    }
    Ok(())
}

/// The files of a chat, to remove from disk when the chat is deleted.
pub async fn ids_for_chat(db: &SqlitePool, chat_id: &str) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar("SELECT id FROM files WHERE chat_id = ?").bind(chat_id).fetch_all(db).await
}

/// Files uploaded but never sent, older than a day.
pub async fn take_orphans(db: &SqlitePool) -> sqlx::Result<Vec<(String, String)>> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT f.id, u.username FROM files f JOIN users u ON u.id = f.user_id WHERE f.chat_id IS NULL AND f.created_at < ?",
    )
    .bind(now() - 86_400)
    .fetch_all(db)
    .await?;
    for (id, _) in &rows {
        sqlx::query("DELETE FROM files WHERE id = ?").bind(id).execute(db).await?;
    }
    Ok(rows)
}

/// How a file is shown to the model, inside the user's message.
pub fn for_prompt(f: &StoredFile, max_chars: usize) -> String {
    let mut text: String = f.text.chars().take(max_chars).collect();
    if text.len() < f.text.len() {
        text.push_str("\n[Only the first part of this file fit.]");
    }
    let pages = f.pages.map(|p| format!(", {p} pages")).unwrap_or_default();
    format!("<file name=\"{}\"{pages}>\n{text}\n</file>", f.name.replace('"', "'"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_cleaned() {
        assert_eq!(clean_name("../../etc/passwd"), "passwd");
        assert_eq!(clean_name("C:\\Users\\mom\\notes.txt"), "notes.txt");
        assert_eq!(clean_name(".hidden"), "hidden");
        assert_eq!(clean_name(""), "file");
    }

    #[test]
    fn kinds_are_recognised() {
        assert_eq!(kind_of("a.pdf", b"%PDF-1.7 ..."), Ok(Kind::Pdf));
        assert_eq!(kind_of("notes.md", b"# Hello"), Ok(Kind::Text));
        assert!(kind_of("photo.jpg", b"\xFF\xD8\xFF\xE0").is_err());
        assert!(kind_of("old.doc", b"\xD0\xCF\x11\xE0").is_err());
        assert!(kind_of("blob.bin", &[0xff, 0xfe, 0x00, 0x81, 0x9f]).is_err());
    }

    #[test]
    fn text_is_tidied_and_capped() {
        let (t, _) = extract(&Kind::Text, b"one\n\n\n\ntwo\n").unwrap();
        assert_eq!(t, "one\n\ntwo");
        let long = "x".repeat(MAX_TEXT + 500);
        let (t, _) = extract(&Kind::Text, long.as_bytes()).unwrap();
        assert!(t.len() < MAX_TEXT + 100 && t.ends_with("too long to include.]"));
        assert!(extract(&Kind::Text, b"   \n ").is_err());
    }

    #[test]
    fn reads_a_docx() {
        use std::io::Write;
        let mut buf = std::io::Cursor::new(vec![]);
        {
            let mut z = zip::ZipWriter::new(&mut buf);
            z.start_file("word/document.xml", zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(b"<w:document><w:body><w:p><w:r><w:t>Bake sale &amp; raffle</w:t></w:r></w:p><w:p><w:r><w:t>Friday</w:t></w:r></w:p></w:body></w:document>").unwrap();
            z.finish().unwrap();
        }
        let bytes = buf.into_inner();
        assert_eq!(kind_of("n.docx", &bytes), Ok(Kind::Docx));
        assert_eq!(extract(&Kind::Docx, &bytes).unwrap().0, "Bake sale & raffle\nFriday");
    }
}
