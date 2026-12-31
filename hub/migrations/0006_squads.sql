-- The squad ranking's history as real tables, kept for good (it was one JSON document per player, `documents` 'squad_players', trimmed to 90
-- days). The page still shows the last `HISTORY_DAYS` days: that is a query (`src/tools/squads/store.js`), not a deletion.
--
--   squad_members   one row per player ever on the roster: what is kept once (the highest VIP, level and troop tier ever seen, the newest rank, avatar and castle skin)
--   squad_names     the name history: the name in force on a day is the last one from a date up to it
--   squad_days      one row per player and game day they were on the roster; `failed` where their profile could not be read (present, squads unknown)
--   squad_readings  a squad's state from `from_date` on, written only when it changes (the tracker learns a squad when it sees it on the map, so most
--                   days add none): a slot's squad on a day is its newest row up to that day, `gone` where the squad no longer exists. `heroes` is the
--                   squad's heroes as positional arrays (the format of public/squads/players.js).
CREATE TABLE squad_members (
    uid INTEGER PRIMARY KEY,
    rank TEXT,
    vip INTEGER,
    level INTEGER,
    avatar_url TEXT,
    skin_id INTEGER,
    troop_tier INTEGER,
    last_date TEXT NOT NULL -- the player's newest day
);
CREATE INDEX squad_members_last ON squad_members (last_date);

CREATE TABLE squad_names (
    uid INTEGER NOT NULL,
    from_date TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (uid, from_date)
) WITHOUT ROWID;

CREATE TABLE squad_days (
    uid INTEGER NOT NULL,
    date TEXT NOT NULL,
    failed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (uid, date)
) WITHOUT ROWID;
CREATE INDEX squad_days_date ON squad_days (date);

CREATE TABLE squad_readings (
    uid INTEGER NOT NULL,
    slot INTEGER NOT NULL,
    from_date TEXT NOT NULL,
    gone INTEGER NOT NULL DEFAULT 0,
    power INTEGER,
    soldier_load INTEGER,
    troop_tier INTEGER,
    seen_at INTEGER,
    heroes TEXT,
    PRIMARY KEY (uid, slot, from_date)
) WITHOUT ROWID;
CREATE INDEX squad_readings_from ON squad_readings (from_date);

-- What the 90 days the documents hold become. A document's days are `[date, "=" | null | [squad, ...]]`: `null` a failed day, `"="` the squads of the
-- last known day, a list every squad of the day, each in full (`[slot, power, soldier_load, seen_at, heroes, troop_tier]`; older files lack the tier or
-- hold the current soldier count as a third value) or as `[slot]` where it is as it was. So a squad in full is a new state of its slot, and a slot that
-- was in the last list and is not in this one is gone from that day. The documents are left where they are (nothing reads them any more); delete them
-- once the new data has been seen: DELETE FROM documents WHERE tool = 'squad_players'.
INSERT INTO squad_members (uid, rank, vip, level, avatar_url, skin_id, troop_tier, last_date)
SELECT json_extract(json, '$.uid'), json_extract(json, '$.rank'), json_extract(json, '$.vip'), json_extract(json, '$.level'), json_extract(json, '$.avatar_url'),
       json_extract(json, '$.skin_id'), json_extract(json, '$.troop_tier'), json_extract(json, '$.days[#-1][0]')
FROM documents
WHERE tool = 'squad_players' AND json_array_length(json, '$.days') > 0;

INSERT INTO squad_names (uid, from_date, name)
SELECT json_extract(d.json, '$.uid'), json_extract(n.value, '$[0]'), json_extract(n.value, '$[1]')
FROM documents d, json_each(d.json, '$.names') n
WHERE d.tool = 'squad_players' AND json_array_length(d.json, '$.days') > 0;

INSERT INTO squad_days (uid, date, failed)
SELECT json_extract(d.json, '$.uid'), json_extract(day.value, '$[0]'), json_type(day.value, '$[1]') = 'null'
FROM documents d, json_each(d.json, '$.days') day
WHERE d.tool = 'squad_players';

-- the days that list squads, and which slots each lists (a scratch table, dropped below)
CREATE TABLE squad_migration_slots (uid INTEGER NOT NULL, date TEXT NOT NULL, slot INTEGER NOT NULL, PRIMARY KEY (uid, date, slot)) WITHOUT ROWID;
CREATE TABLE squad_migration_days (uid INTEGER NOT NULL, date TEXT NOT NULL, prev TEXT, PRIMARY KEY (uid, date)) WITHOUT ROWID;

INSERT INTO squad_migration_slots (uid, date, slot)
SELECT json_extract(d.json, '$.uid'), json_extract(day.value, '$[0]'), json_extract(e.value, '$[0]')
FROM documents d, json_each(d.json, '$.days') day, json_each(day.value, '$[1]') e
WHERE d.tool = 'squad_players' AND json_type(day.value, '$[1]') = 'array';

INSERT INTO squad_migration_days (uid, date, prev)
SELECT uid, date, LAG(date) OVER (PARTITION BY uid ORDER BY date)
FROM (
    SELECT json_extract(d.json, '$.uid') AS uid, json_extract(day.value, '$[0]') AS date
    FROM documents d, json_each(d.json, '$.days') day
    WHERE d.tool = 'squad_players' AND json_type(day.value, '$[1]') = 'array'
);

-- a squad in full: its new state
INSERT INTO squad_readings (uid, slot, from_date, gone, power, soldier_load, troop_tier, seen_at, heroes)
SELECT json_extract(d.json, '$.uid'), json_extract(e.value, '$[0]'), json_extract(day.value, '$[0]'), 0, json_extract(e.value, '$[1]'),
       CASE WHEN json_type(e.value, '$[5]') = 'array' THEN json_extract(e.value, '$[3]') ELSE json_extract(e.value, '$[2]') END,
       CASE WHEN json_array_length(e.value) = 6 AND json_type(e.value, '$[5]') <> 'array' THEN json_extract(e.value, '$[5]') END,
       CASE WHEN json_type(e.value, '$[5]') = 'array' THEN json_extract(e.value, '$[4]') ELSE json_extract(e.value, '$[3]') END,
       CASE WHEN json_type(e.value, '$[5]') = 'array' THEN json_extract(e.value, '$[5]') ELSE json_extract(e.value, '$[4]') END
FROM documents d, json_each(d.json, '$.days') day, json_each(day.value, '$[1]') e
WHERE d.tool = 'squad_players' AND json_type(day.value, '$[1]') = 'array' AND json_array_length(e.value) > 1;

-- a slot of the last list that the next list leaves out: gone
INSERT INTO squad_readings (uid, slot, from_date, gone)
SELECT c.uid, p.slot, c.date, 1
FROM squad_migration_days c
JOIN squad_migration_slots p ON p.uid = c.uid AND p.date = c.prev
WHERE NOT EXISTS (SELECT 1 FROM squad_migration_slots s WHERE s.uid = c.uid AND s.date = c.date AND s.slot = p.slot);

DROP TABLE squad_migration_slots;
DROP TABLE squad_migration_days;
