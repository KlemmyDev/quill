-- Which memory notes were sent with each reply, as a JSON list of titles.
ALTER TABLE messages ADD COLUMN memories TEXT;
