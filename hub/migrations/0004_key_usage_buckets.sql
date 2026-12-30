-- One table for the key usage of the days (src/tracker/keys.js), where there were two (`key_usage` for the count, `key_usage_log` for the chart of the
-- day, which was thinned to its last row of each five minutes when it was read): one row per key and five minutes, the last count of those minutes.
-- That is a single upsert per save instead of an upsert and an insert with an index entry, at most 288 rows a day per key, and what the pool starts
-- from is the key's newest row.
CREATE TABLE key_usage_buckets (
    day TEXT NOT NULL,
    key_index INTEGER NOT NULL,
    bucket INTEGER NOT NULL,
    at INTEGER NOT NULL,
    used INTEGER NOT NULL,
    remaining INTEGER,
    PRIMARY KEY (day, key_index, bucket)
);

-- The log's last row of each five minutes (the order of its rows is its rowid, as the chart read it).
INSERT INTO key_usage_buckets (day, key_index, bucket, at, used, remaining)
SELECT day, key_index, at / 300000, at, used, remaining
FROM key_usage_log
WHERE rowid IN (SELECT MAX(rowid) FROM key_usage_log GROUP BY day, key_index, at / 300000);

-- A day's count without a log row (from before the log) goes in at the start of its day.
INSERT INTO key_usage_buckets (day, key_index, bucket, at, used, remaining)
SELECT day, key_index, CAST(strftime('%s', day) AS INTEGER) * 1000 / 300000, CAST(strftime('%s', day) AS INTEGER) * 1000, used, remaining
FROM key_usage
WHERE NOT EXISTS (SELECT 1 FROM key_usage_log WHERE key_usage_log.day = key_usage.day AND key_usage_log.key_index = key_usage.key_index);

DROP TABLE key_usage_log;
DROP TABLE key_usage;
ALTER TABLE key_usage_buckets RENAME TO key_usage;

-- Nothing ever read when a document was saved.
ALTER TABLE documents DROP COLUMN updated_at;
