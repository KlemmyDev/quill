-- Folders on the person's computer a chat may work in (desktop app only),
-- and the folder tools they chose to always allow in that chat.
ALTER TABLE chats ADD COLUMN folders TEXT NOT NULL DEFAULT '[]';
ALTER TABLE chats ADD COLUMN folder_allow TEXT NOT NULL DEFAULT '[]';
