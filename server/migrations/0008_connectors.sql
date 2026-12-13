-- Connectors: tools Quill can use for someone, in chats and code tasks.
-- kind: mcp_http | mcp_stdio | github | proxmox. Secrets are encrypted with
-- the server's key (data/secret.key), never stored or sent in plain text.
CREATE TABLE connectors (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    name       TEXT NOT NULL,
    config     TEXT NOT NULL DEFAULT '{}',   -- address, command, account name…
    secret     TEXT,                          -- encrypted JSON
    tools      TEXT NOT NULL DEFAULT '[]',   -- [{name, description, schema, group}]
    policy     TEXT NOT NULL DEFAULT '{}',   -- {tool: allow|ask|off}
    shared     TEXT NOT NULL DEFAULT '[]',   -- user ids who may use Look tools
    status     TEXT NOT NULL DEFAULT 'ok',   -- ok | error
    error      TEXT,
    last_used  INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX connectors_user ON connectors(user_id);

CREATE TABLE connector_log (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    connector_id TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,
    user_id      TEXT NOT NULL,
    tool         TEXT NOT NULL,
    summary      TEXT NOT NULL,
    outcome      TEXT NOT NULL,              -- ran | allowed | denied | blocked | failed
    chat_id      TEXT,
    at           INTEGER NOT NULL
);
CREATE INDEX connector_log_conn ON connector_log(connector_id, at);

-- Which connectors are switched on in each chat (JSON list of ids).
ALTER TABLE chats ADD COLUMN tools TEXT NOT NULL DEFAULT '[]';
-- The tool steps behind a reply, so they show again after a reload.
ALTER TABLE messages ADD COLUMN steps TEXT;
