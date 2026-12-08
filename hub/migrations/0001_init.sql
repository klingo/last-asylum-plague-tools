-- Every tool's own data, one JSON document per row: ('plunder', 'state'), ('arena', 'meta'), ('arena_players', <uid>),
-- ('squad_players', <uid>), ('squads', 'meta' | 'job'). A document stays under D1's 2 MB row limit.
CREATE TABLE documents (
    tool TEXT NOT NULL,
    id TEXT NOT NULL,
    json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (tool, id)
);

-- What the tracker answered, shared by every tool (src/tracker/cache.js): by URL, or by a view's name for the map.
CREATE TABLE tracker_cache (
    url TEXT PRIMARY KEY,
    body TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
);

-- Requests of each API key per UTC day (src/tracker/keys.js). `remaining` is what the tracker last said was left.
CREATE TABLE key_usage (
    day TEXT NOT NULL,
    key_index INTEGER NOT NULL,
    used INTEGER NOT NULL,
    remaining INTEGER,
    PRIMARY KEY (day, key_index)
);

-- Wrong passwords per address, for the lockout (src/auth.js).
CREATE TABLE auth_failures (
    ip TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    since INTEGER NOT NULL
);
