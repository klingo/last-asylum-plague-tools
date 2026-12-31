-- The Territory Plan's data as real tables (it was JSON documents: `territory_change` and `territory_protect` rows, `territory` / 'snapshot' and 'state').
-- A tile is its id "x:y" as everywhere in the code, an alliance its tracker id (a tag changes when an alliance renames itself).
--
--   territory_changes      one row per ownership change, kept for good (src/tools/territory/changes.js): `at` is the scan that showed it and `since` the one before it (ms),
--                          `kind` `take` (`tag` holds the tile now, `from_tag` held it before, NULL for nobody) or `abandon` (`tag` held it and nobody does now)
--   territory_protections  one row per new protection end of a tile (Unix seconds; `was` the end before it, NULL for none), kept for the map history to replay later
--   territory_scan         the server and the scan (ms) of the last read of the home map: one row, what the next read is compared with ...
--   territory_tiles        ... together with what that read knew of each tile it listed (`tag` '' for nobody, `protected_until` NULL for no known end). A tile the read did not list has no row: unknown is not a change.
--   territory_plan, territory_plan_steps, territory_plan_marks, territory_owners
--                          the plan the admin edits (public/territory/plan.js): its version (for the edit conflict), 1 to 10 steps with an optional day, the tiles each step takes or
--                          releases in the order the admin chose them (`position`), and the owners set by hand
CREATE TABLE territory_changes (
    at INTEGER NOT NULL,
    tile TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('take', 'abandon')),
    tag TEXT NOT NULL,
    from_tag TEXT,
    aid INTEGER,
    from_aid INTEGER,
    since INTEGER NOT NULL,
    PRIMARY KEY (at, tile)
) WITHOUT ROWID;

CREATE TABLE territory_protections (
    at INTEGER NOT NULL,
    tile TEXT NOT NULL,
    until INTEGER NOT NULL,
    was INTEGER,
    since INTEGER NOT NULL,
    PRIMARY KEY (at, tile)
) WITHOUT ROWID;

CREATE TABLE territory_scan (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    kid INTEGER NOT NULL,
    scan_at INTEGER NOT NULL
);

CREATE TABLE territory_tiles (
    tile TEXT PRIMARY KEY,
    tag TEXT NOT NULL,
    alliance_id INTEGER,
    protected_until INTEGER
) WITHOUT ROWID;

CREATE TABLE territory_plan (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL
);

CREATE TABLE territory_plan_steps (
    step INTEGER PRIMARY KEY CHECK (step BETWEEN 1 AND 10),
    date TEXT -- the day it is meant for, "YYYY-MM-DD", only a note
);

CREATE TABLE territory_plan_marks (
    step INTEGER NOT NULL,
    tile TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('take', 'release')),
    position INTEGER NOT NULL,
    PRIMARY KEY (step, tile)
) WITHOUT ROWID;

CREATE TABLE territory_owners (
    tile TEXT PRIMARY KEY,
    alliance_id INTEGER NOT NULL
) WITHOUT ROWID;

-- What the documents held, copied (the documents stay; a later migration deletes them once the new data has been seen to be right). The table of the documents is aliased
-- (`documents d`, `json_each(d.json, ...)`): a bare `json` inside `json_each(json, ...)` is the function's own hidden column and reads nothing.
-- `territory` / 'changes' is not copied: it is the snapshot of an older design and nothing reads it.
INSERT INTO territory_changes (at, tile, kind, tag, from_tag, aid, from_aid, since)
SELECT json_extract(d.json, '$.at'), json_extract(d.json, '$.id'), json_extract(d.json, '$.kind'), json_extract(d.json, '$.tag'), json_extract(d.json, '$.from'),
       json_extract(d.json, '$.aid'), json_extract(d.json, '$.fromAid'), json_extract(d.json, '$.since')
FROM documents d
WHERE d.tool = 'territory_change';

INSERT INTO territory_protections (at, tile, until, was, since)
SELECT json_extract(d.json, '$.at'), json_extract(d.json, '$.id'), json_extract(d.json, '$.until'), json_extract(d.json, '$.was'), json_extract(d.json, '$.since')
FROM documents d
WHERE d.tool = 'territory_protect';

INSERT INTO territory_scan (id, kid, scan_at)
SELECT 1, json_extract(d.json, '$.kid'), json_extract(d.json, '$.scanAt')
FROM documents d
WHERE d.tool = 'territory' AND d.id = 'snapshot' AND json_extract(d.json, '$.kid') IS NOT NULL AND json_extract(d.json, '$.scanAt') IS NOT NULL;

INSERT INTO territory_tiles (tile, tag, alliance_id, protected_until)
SELECT t.key, t.value, json_extract(d.json, '$.ids."' || t.key || '"'), json_extract(d.json, '$.until."' || t.key || '"')
FROM documents d, json_each(d.json, '$.tags') t
WHERE d.tool = 'territory' AND d.id = 'snapshot' AND EXISTS (SELECT 1 FROM territory_scan);

INSERT INTO territory_plan (id, version)
SELECT 1, json_extract(d.json, '$.version')
FROM documents d
WHERE d.tool = 'territory' AND d.id = 'state' AND json_extract(d.json, '$.version') IS NOT NULL;

INSERT INTO territory_plan_steps (step, date)
SELECT s.key + 1, json_extract(s.value, '$.date')
FROM documents d, json_each(d.json, '$.steps') s
WHERE d.tool = 'territory' AND d.id = 'state';

INSERT INTO territory_plan_marks (step, tile, action, position)
SELECT s.key + 1, m.value, 'take', m.key
FROM documents d, json_each(d.json, '$.steps') s, json_each(s.value, '$.take') m
WHERE d.tool = 'territory' AND d.id = 'state';

INSERT INTO territory_plan_marks (step, tile, action, position)
SELECT s.key + 1, m.value, 'release', m.key
FROM documents d, json_each(d.json, '$.steps') s, json_each(s.value, '$.release') m
WHERE d.tool = 'territory' AND d.id = 'state';

INSERT INTO territory_owners (tile, alliance_id)
SELECT o.key, o.value
FROM documents d, json_each(d.json, '$.owners') o
WHERE d.tool = 'territory' AND d.id = 'state';
