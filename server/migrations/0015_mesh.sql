-- MeshChats: radios linked to accounts. A radio is named by the first 6 bytes
-- of its public key (12 hex characters), as the MeshCore companion protocol does.
-- chat_id is the chat that radio's messages currently go to.
CREATE TABLE mesh_links (
    key_prefix  TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id     TEXT REFERENCES chats(id) ON DELETE SET NULL,
    linked_at   INTEGER NOT NULL,
    last_heard  INTEGER
);
CREATE INDEX mesh_links_user ON mesh_links(user_id);
