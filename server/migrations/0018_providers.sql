-- Other model APIs (OpenAI-compatible) offered alongside the home server.
CREATE TABLE providers (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    base_url    TEXT NOT NULL,
    -- Sealed with secret.rs; empty when the API needs no key.
    api_key     TEXT NOT NULL DEFAULT '',
    -- JSON list of the model ids offered in chats.
    models      TEXT NOT NULL DEFAULT '[]',
    -- How many tokens one chat may use; NULL = Quill's default.
    ctx         INTEGER,
    created_at  INTEGER NOT NULL
);

-- The model a chat uses: "<provider id>:<model id>". NULL = the home server.
ALTER TABLE chats ADD COLUMN model_ref TEXT;
