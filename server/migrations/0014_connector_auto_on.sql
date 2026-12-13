-- People who want this connector switched on in their new chats (a JSON list of user ids).
ALTER TABLE connectors ADD COLUMN auto_on TEXT NOT NULL DEFAULT '[]';
