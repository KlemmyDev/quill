-- How a folder chat asks before changes: ask (each edit and command),
-- edits (edits and new files go ahead; commands ask) or all (nothing asks).
ALTER TABLE chats ADD COLUMN folder_mode TEXT NOT NULL DEFAULT 'ask';
