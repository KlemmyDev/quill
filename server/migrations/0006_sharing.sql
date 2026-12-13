-- Family sharing. An artifact on the Family shelf is shared with chosen
-- people; kids' shares wait for a parent ("pending") before anyone sees them.
ALTER TABLE artifacts ADD COLUMN share_state TEXT;             -- NULL | pending | shared
ALTER TABLE artifacts ADD COLUMN share_allow_copy INTEGER NOT NULL DEFAULT 1;
ALTER TABLE artifacts ADD COLUMN share_follow INTEGER NOT NULL DEFAULT 1;  -- show newest version
ALTER TABLE artifacts ADD COLUMN share_version INTEGER;        -- the version shown when not following
ALTER TABLE artifacts ADD COLUMN shared_at INTEGER;
ALTER TABLE artifacts ADD COLUMN copied_from TEXT;

CREATE TABLE artifact_shares (
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    seen_at     INTEGER,
    PRIMARY KEY (artifact_id, user_id)
);
CREATE INDEX artifact_shares_user ON artifact_shares(user_id);
