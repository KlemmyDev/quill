-- MeshChats in the app and for the family.

-- Chats that started from a mesh radio, for the "via mesh" label.
ALTER TABLE chats ADD COLUMN via_mesh INTEGER NOT NULL DEFAULT 0;

-- For replies that went over the radio: JSON {"parts": total, "sent": acknowledged}.
ALTER TABLE messages ADD COLUMN mesh_sent TEXT;

-- Kids use the mesh only once a parent turns it on. Grown-ups always can.
ALTER TABLE users ADD COLUMN mesh_allowed INTEGER NOT NULL DEFAULT 0;

-- The reply that held-back parts belong to, so MORE can update its record.
ALTER TABLE mesh_pending ADD COLUMN message_id TEXT;
