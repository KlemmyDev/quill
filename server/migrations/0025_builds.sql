-- Build: websites the family makes by chatting ("site"), and apps in GitHub
-- repositories that admins change through pull requests ("app").
CREATE TABLE builds (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    kind         TEXT NOT NULL DEFAULT 'site',
    -- The unguessable part of the preview's address. Changed when sharing stops.
    preview_key  TEXT NOT NULL UNIQUE,
    repo         TEXT,                            -- owner/name on GitHub
    branch       TEXT NOT NULL DEFAULT 'main',    -- the repository's main branch
    work_branch  TEXT,                            -- apps: where Quill works
    pr_number    INTEGER,
    share_state  TEXT,                            -- NULL | pending | shared
    shared_at    INTEGER,
    saved_at     INTEGER,                         -- last saved to GitHub
    save_error   TEXT,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
);
CREATE INDEX builds_user ON builds(user_id, updated_at);

-- The chat a project is built in.
ALTER TABLE chats ADD COLUMN build_id TEXT REFERENCES builds(id) ON DELETE CASCADE;
CREATE INDEX chats_build ON chats(build_id);
