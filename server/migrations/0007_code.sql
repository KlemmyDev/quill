-- Code mode. Each project is a git repository in the owner's folder; each
-- task works in its own git worktree on a quill/<id> branch until it is
-- applied (squashed onto the project's branch) or discarded.
CREATE TABLE code_projects (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    branch      TEXT NOT NULL DEFAULT 'main',
    -- JSON lists: commands Quill may run without asking, never runs, and
    -- files it may not open.
    allow_cmds  TEXT NOT NULL DEFAULT '["git status","git diff","git log","ls"]',
    deny_cmds   TEXT NOT NULL DEFAULT '["rm -rf /","shutdown","reboot","mkfs","curl | sh","wget | sh"]',
    hidden      TEXT NOT NULL DEFAULT '[".env",".ssh/","*.key","*.pem"]',
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE INDEX code_projects_user ON code_projects(user_id);

CREATE TABLE code_tasks (
    id             TEXT PRIMARY KEY,
    project_id     TEXT NOT NULL REFERENCES code_projects(id) ON DELETE CASCADE,
    user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title          TEXT NOT NULL,
    prompt         TEXT NOT NULL,
    plan_first     INTEGER NOT NULL DEFAULT 0,
    -- queued | planning | plan_ready | working | needs_you | stuck | ready
    -- | applied | discarded | failed | stopped
    status         TEXT NOT NULL,
    plan           TEXT,            -- JSON list of steps
    summary        TEXT,
    question       TEXT,            -- when stuck: what Quill asked
    pending        TEXT,            -- when needs_you: the tool call waiting
    convo          TEXT NOT NULL DEFAULT '[]',
    base_commit    TEXT,
    applied_commit TEXT,
    undone         INTEGER NOT NULL DEFAULT 0,
    files          INTEGER NOT NULL DEFAULT 0,
    adds           INTEGER NOT NULL DEFAULT 0,
    dels           INTEGER NOT NULL DEFAULT 0,
    steps          INTEGER NOT NULL DEFAULT 0,
    prompt_tokens  INTEGER,
    error          TEXT,
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL
);
CREATE INDEX code_tasks_project ON code_tasks(project_id, created_at);
CREATE INDEX code_tasks_user ON code_tasks(user_id, updated_at);

CREATE TABLE code_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id    TEXT NOT NULL REFERENCES code_tasks(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,   -- say | tool | approval | plan | note | error
    data       TEXT NOT NULL,   -- JSON
    created_at INTEGER NOT NULL
);
CREATE INDEX code_events_task ON code_events(task_id, id);
