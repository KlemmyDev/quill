//! Files attached to chats: PDFs, Word documents, text files and pictures.
//!
//! The text is read once, when the file is uploaded, and kept in the
//! database; the file itself is saved in the person's own folder
//! (`users/<name>/uploads/<id>`) so they can download it again.
//!
//! Pictures (homework photos, screenshots) have no text. They are scaled down
//! to at most [`PICTURE_SIDE`] pixels and saved as JPEG or PNG, which is what
//! a vision model in llama.cpp can read, and sent to the model as they are.

use std::{io::Read, path::Path};

use serde::Serialize;
use sqlx::SqlitePool;

use crate::util::now;

/// Largest file Quill accepts.
pub const MAX_BYTES: usize = 25 * 1024 * 1024;
/// Most text kept from one file (about 50k tokens); longer files are cut.
const MAX_TEXT: usize = 200_000;
/// Longest side of a picture after Quill scales it. Big enough to read a
/// worksheet, small enough to keep each picture to about 1,500 tokens.
pub const PICTURE_SIDE: u32 = 1280;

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
    /// Pictures only: the size in pixels after scaling.
    pub width: Option<i64>,
    pub height: Option<i64>,
}

impl StoredFile {
    pub fn is_picture(&self) -> bool {
        self.mime.starts_with("image/")
    }
}

/// What a message carries about each file (no text).
#[derive(Debug, Clone, Serialize, serde::Deserialize, PartialEq)]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub mime: String,
    pub size: i64,
    pub pages: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<i64>,
}

impl From<&StoredFile> for Attachment {
    fn from(f: &StoredFile) -> Self {
        Attachment { id: f.id.clone(), name: f.name.clone(), mime: f.mime.clone(), size: f.size, pages: f.pages, width: f.width, height: f.height }
    }
}

#[derive(Debug, PartialEq)]
pub enum Kind {
    Pdf,
    Docx,
    Text,
    Picture,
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
    let heic = bytes.get(4..12).is_some_and(|b| b.starts_with(b"ftyphei") || b.starts_with(b"ftypmif1") || b.starts_with(b"ftyphev"));
    if heic || ["heic", "heif"].contains(&ext.as_str()) {
        return Err("Quill can't open HEIC photos. Take a screenshot of it, or set the camera to Most Compatible, and try again.");
    }
    let webp = bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP");
    if webp || [b"\x89PNG".as_slice(), b"\xFF\xD8\xFF", b"GIF8"].iter().any(|m| bytes.starts_with(m)) {
        return Ok(Kind::Picture);
    }
    if ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff"].contains(&ext.as_str()) {
        return Err("Quill can't open this picture. Send a JPEG or PNG.");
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
        Kind::Picture => "image/jpeg",
    }
}

/// A picture ready to send to the model.
pub struct Picture {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
    pub width: u32,
    pub height: u32,
}

/// Scale a picture down to [`PICTURE_SIDE`] and save it as JPEG (or PNG when
/// it has see-through parts, like a screenshot of a sticker). Photos are
/// turned the right way up first. Animated GIFs keep their first frame.
pub fn prepare_picture(bytes: &[u8]) -> Result<Picture, String> {
    use image::{codecs::jpeg::JpegEncoder, ImageDecoder, ImageReader};
    let cant = || "Quill couldn't open this picture.".to_string();
    let mut decoder = ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().map_err(|_| cant())?.into_decoder().map_err(|_| cant())?;
    let orientation = decoder.orientation().ok();
    let (w, h) = decoder.dimensions();
    // Refuse absurd sizes before decoding (a 25 MB PNG can claim 100k x 100k).
    if u64::from(w) * u64::from(h) > 80_000_000 {
        return Err("This picture is too big. Try a smaller one or a screenshot.".into());
    }
    let mut img = image::DynamicImage::from_decoder(decoder).map_err(|_| cant())?;
    if let Some(o) = orientation {
        img.apply_orientation(o);
    }
    if img.width().max(img.height()) > PICTURE_SIDE {
        img = img.resize(PICTURE_SIDE, PICTURE_SIDE, image::imageops::FilterType::Triangle);
    }
    let see_through = img.color().has_alpha() && img.to_rgba8().pixels().any(|p| p.0[3] < 250);
    let mut out = std::io::Cursor::new(Vec::new());
    let mime = if see_through {
        img.write_to(&mut out, image::ImageFormat::Png).map_err(|_| cant())?;
        "image/png"
    } else {
        img.to_rgb8().write_with_encoder(JpegEncoder::new_with_quality(&mut out, 85)).map_err(|_| cant())?;
        "image/jpeg"
    };
    Ok(Picture { bytes: out.into_inner(), mime, width: img.width(), height: img.height() })
}

/// About how many tokens a picture costs the model. Vision models cut a
/// picture into tiles of about 28 x 28 pixels; some (Gemma) use a fixed 256.
pub fn picture_tokens(width: Option<i64>, height: Option<i64>) -> usize {
    let (w, h) = (width.unwrap_or(1024).max(1) as usize, height.unwrap_or(768).max(1) as usize);
    (w.div_ceil(28) * h.div_ceil(28)).clamp(256, 1600)
}

/// For chat summaries, which only see words: " [sent a picture]" when a
/// message (its `attachments` JSON) carried pictures, else nothing.
pub fn picture_note(attachments: Option<&str>) -> String {
    let n = attachments.and_then(|a| serde_json::from_str::<Vec<Attachment>>(a).ok()).map(|v| v.iter().filter(|a| a.mime.starts_with("image/")).count()).unwrap_or(0);
    match n {
        0 => String::new(),
        1 => " [sent a picture]".into(),
        n => format!(" [sent {n} pictures]"),
    }
}

/// A picture as an OpenAI-style data URL, for llama-server's image input.
pub fn data_url(mime: &str, bytes: &[u8]) -> String {
    use base64::Engine;
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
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
        Kind::Picture => return Ok((String::new(), None)),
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
    sqlx::query("INSERT INTO files (id, user_id, chat_id, name, mime, size, pages, text, created_at, width, height) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(&f.id)
        .bind(&f.user_id)
        .bind(&f.chat_id)
        .bind(&f.name)
        .bind(&f.mime)
        .bind(f.size)
        .bind(f.pages)
        .bind(&f.text)
        .bind(f.created_at)
        .bind(f.width)
        .bind(f.height)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn own_file(db: &SqlitePool, user_id: &str, id: &str) -> sqlx::Result<StoredFile> {
    sqlx::query_as("SELECT * FROM files WHERE id = ? AND user_id = ?").bind(id).bind(user_id).fetch_one(db).await
}

/// Any file by id, for checks that look past its owner (a parent viewing a
/// kid's chat).
pub async fn by_id(db: &SqlitePool, id: &str) -> sqlx::Result<StoredFile> {
    sqlx::query_as("SELECT * FROM files WHERE id = ?").bind(id).fetch_one(db).await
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
        assert_eq!(kind_of("photo.jpg", b"\xFF\xD8\xFF\xE0"), Ok(Kind::Picture));
        assert_eq!(kind_of("x", b"\x89PNG\r\n"), Ok(Kind::Picture));
        assert_eq!(kind_of("a.webp", b"RIFF\0\0\0\0WEBPVP8 "), Ok(Kind::Picture));
        assert!(kind_of("a.heic", b"\0\0\0\x18ftypheic").is_err());
        assert_ne!(kind_of("song.wav", b"RIFF\0\0\0\0WAVEfmt "), Ok(Kind::Picture));
        assert!(kind_of("old.doc", b"\xD0\xCF\x11\xE0").is_err());
        assert!(kind_of("blob.bin", &[0xff, 0xfe, 0x00, 0x81, 0x9f]).is_err());
    }

    #[test]
    fn pictures_are_scaled_and_saved_as_jpeg() {
        let img = image::RgbImage::from_fn(3000, 1500, |x, _| image::Rgb([(x % 255) as u8, 80, 160]));
        let mut png = std::io::Cursor::new(vec![]);
        img.write_to(&mut png, image::ImageFormat::Png).unwrap();
        let p = prepare_picture(png.get_ref()).unwrap();
        assert_eq!((p.width, p.height, p.mime), (PICTURE_SIDE, PICTURE_SIDE / 2, "image/jpeg"));
        assert!(p.bytes.starts_with(b"\xFF\xD8\xFF"));
        // See-through pictures stay PNG; small ones keep their size.
        let clear = image::RgbaImage::from_pixel(40, 30, image::Rgba([0, 0, 0, 0]));
        let mut png = std::io::Cursor::new(vec![]);
        clear.write_to(&mut png, image::ImageFormat::Png).unwrap();
        let p = prepare_picture(png.get_ref()).unwrap();
        assert_eq!((p.width, p.height, p.mime), (40, 30, "image/png"));
        assert!(prepare_picture(b"\xFF\xD8\xFF\xE0 not really").is_err());
    }

    #[test]
    fn summaries_mention_pictures() {
        let a = r#"[{"id":"1","name":"a.jpg","mime":"image/jpeg","size":1,"pages":null},{"id":"2","name":"b.pdf","mime":"application/pdf","size":1,"pages":2}]"#;
        assert_eq!(picture_note(Some(a)), " [sent a picture]");
        assert_eq!(picture_note(None), "");
        // Compaction markers aren't attachment lists.
        assert_eq!(picture_note(Some(r#"{"kind":"compaction"}"#)), "");
    }

    #[test]
    fn picture_tokens_are_bounded() {
        assert_eq!(picture_tokens(Some(1280), Some(960)), 1600);
        assert_eq!(picture_tokens(Some(100), Some(100)), 256);
        assert_eq!(picture_tokens(Some(560), Some(560)), 400);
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
