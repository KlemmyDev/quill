-- Pictures attached to chats: their size in pixels, after Quill scaled them.
ALTER TABLE files ADD COLUMN width INTEGER;
ALTER TABLE files ADD COLUMN height INTEGER;
