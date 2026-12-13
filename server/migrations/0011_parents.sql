-- Looking after the kids: things Quill noticed, who read which chat, and
-- notes from a parent.
CREATE TABLE kid_notices (
    id          TEXT PRIMARY KEY,
    kid_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id     TEXT REFERENCES chats(id) ON DELETE CASCADE,
    message_id  TEXT,
    kind        TEXT NOT NULL,   -- personal | upset | unsafe | other
    summary     TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    resolved_at INTEGER
);
CREATE INDEX kid_notices_kid ON kid_notices(kid_id, created_at);

CREATE TABLE chat_reads (
    chat_id   TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    reader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    read_at   INTEGER NOT NULL,
    PRIMARY KEY (chat_id, reader_id)
);

CREATE TABLE kid_notes (
    id         TEXT PRIMARY KEY,
    kid_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    from_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
    text       TEXT NOT NULL,
    quill_hint TEXT,             -- only Quill sees this
    created_at INTEGER NOT NULL,
    seen_at    INTEGER,
    hearted_at INTEGER
);
CREATE INDEX kid_notes_kid ON kid_notes(kid_id, created_at);
