-- Files attached to chats. The file itself lives in the owner's folder
-- (users/<name>/uploads/<id>); the text Quill read from it is kept here.
CREATE TABLE files (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id     TEXT REFERENCES chats(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    mime        TEXT NOT NULL,
    size        INTEGER NOT NULL,
    pages       INTEGER,
    text        TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);
CREATE INDEX files_chat ON files(chat_id);

-- JSON list of {id, name, mime, size, pages} for files sent with a message.
ALTER TABLE messages ADD COLUMN attachments TEXT;

-- How long each kid used Quill each day (their household's local date).
CREATE TABLE kid_time (
    user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day      TEXT NOT NULL,
    seconds  INTEGER NOT NULL DEFAULT 0,
    last_at  INTEGER NOT NULL,
    extra    INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
);
