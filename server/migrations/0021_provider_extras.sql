-- Other models: which of an API's models are new since an admin last looked,
-- and which of its offered models kids may pick.
-- seen_models: every model id the API listed when it was last saved (JSON).
-- new_models: ids it has listed since that aren't in seen_models (JSON).
-- kid_models: NULL lets kids pick any offered model; a JSON list limits them.
ALTER TABLE providers ADD COLUMN seen_models TEXT NOT NULL DEFAULT '[]';
ALTER TABLE providers ADD COLUMN new_models TEXT NOT NULL DEFAULT '[]';
ALTER TABLE providers ADD COLUMN kid_models TEXT;
