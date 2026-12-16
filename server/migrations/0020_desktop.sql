-- Desktop Quill: a Code project can be an existing folder on this computer.
-- NULL keeps the project in Quill's own data folder, as before.
ALTER TABLE code_projects ADD COLUMN folder TEXT;
