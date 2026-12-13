-- Which way Auto sent each reply, for the Routing page's "last 7 days".
CREATE TABLE IF NOT EXISTS route_log (
    at INTEGER NOT NULL,
    mode TEXT NOT NULL,
    reason TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS route_log_at ON route_log (at);
