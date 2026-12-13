-- Connectors a code project's tasks may use (a JSON list of connector ids).
ALTER TABLE code_projects ADD COLUMN connectors TEXT NOT NULL DEFAULT '[]';
