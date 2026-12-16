-- What kind of API: openai (anything OpenAI-compatible), opencode, openrouter.
ALTER TABLE providers ADD COLUMN kind TEXT NOT NULL DEFAULT 'openai';
-- OpenCode: a second key that may read the workspace's usage (Usage > Read).
-- Sealed; empty when not given.
ALTER TABLE providers ADD COLUMN usage_key TEXT NOT NULL DEFAULT '';
-- Tokens a kid may use on this API in a day (Quill's own count); NULL = no cap.
ALTER TABLE providers ADD COLUMN kid_daily_tokens INTEGER;
-- What the API said about each offered model: context size, prices, thinking
-- levels. JSON object keyed by model id.
ALTER TABLE providers ADD COLUMN model_info TEXT NOT NULL DEFAULT '{}';

-- The first version suggested OpenCode's old Zen address; move those over.
UPDATE providers SET kind = 'opencode', base_url = 'https://opencode.ai/inference'
    WHERE base_url LIKE 'https://opencode.ai/zen%';

-- Every reply from another API: who, which model, tokens and cost.
CREATE TABLE api_usage (
    id            TEXT PRIMARY KEY,
    provider_id   TEXT NOT NULL,
    user_id       TEXT NOT NULL,
    chat_id       TEXT,
    model         TEXT NOT NULL,
    -- Local calendar day, YYYY-MM-DD.
    day           TEXT NOT NULL,
    input_tokens  INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    -- US dollars charged, when the API says (OpenCode, OpenRouter).
    cost_usd      REAL,
    -- US dollars at the model's list price (OpenCode Go counts this against
    -- the plan's allowance even when nothing is charged).
    list_cost_usd REAL,
    -- OpenCode's billing source: free, balance, go, go-plus, byok.
    billing       TEXT,
    created_at    INTEGER NOT NULL
);
CREATE INDEX api_usage_provider_day ON api_usage(provider_id, day);
CREATE INDEX api_usage_user_day ON api_usage(user_id, provider_id, day);
