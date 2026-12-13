-- Things Quill makes for people: quizzes, games, charts, printable plans.
-- They belong to the person, not the chat, so deleting a chat keeps them.
CREATE TABLE artifacts (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id     TEXT REFERENCES chats(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    kind        TEXT NOT NULL,        -- html | markdown | svg
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE INDEX artifacts_user ON artifacts(user_id, updated_at DESC);
CREATE INDEX artifacts_chat ON artifacts(chat_id);

CREATE TABLE artifact_versions (
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    version     INTEGER NOT NULL,
    content     TEXT NOT NULL,
    message_id  TEXT,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (artifact_id, version)
);
