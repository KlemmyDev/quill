-- MeshChats parts: long answers go out a few messages at a time.

-- LONG: the radio's next answer may use more parts.
ALTER TABLE mesh_links ADD COLUMN long_next INTEGER NOT NULL DEFAULT 0;

-- Parts of a radio's last answer that haven't gone out yet, for MORE.
-- parts is a JSON array of the part texts (without "2/5 " markers);
-- next is the first one not yet acknowledged.
CREATE TABLE mesh_pending (
    key_prefix  TEXT PRIMARY KEY REFERENCES mesh_links(key_prefix) ON DELETE CASCADE,
    parts       TEXT NOT NULL,
    next        INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL
);

-- Answer parts sent to each person per UTC day, against the daily cap.
-- told: they've had the "that's today's limit" message.
CREATE TABLE mesh_daily (
    user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day      INTEGER NOT NULL,
    parts    INTEGER NOT NULL DEFAULT 0,
    told     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
);
