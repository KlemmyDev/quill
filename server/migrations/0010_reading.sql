-- How a kid reads: 'reads' (on their own) or 'early' (just starting:
-- voice first, replies read aloud). NULL means decide from their age.
ALTER TABLE users ADD COLUMN reading TEXT;
