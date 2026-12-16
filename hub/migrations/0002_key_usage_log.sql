-- Today's requests of each API key as they happened (src/tracker/keys.js): one row each time the counts are saved, with what the hub had
-- used by then and what the tracker last said was left. The admin page draws its chart of the day from it; only the current UTC day is
-- kept (the cache clean-up drops the older rows).
CREATE TABLE key_usage_log (
    day TEXT NOT NULL,
    key_index INTEGER NOT NULL,
    at INTEGER NOT NULL,
    used INTEGER NOT NULL,
    remaining INTEGER
);
CREATE INDEX key_usage_log_day ON key_usage_log (day, key_index, at);
