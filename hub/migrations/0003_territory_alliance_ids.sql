-- The Territory Plan goes by the tracker's alliance id, not by the tag (src/tools/territory/changes.js): a tag changes when an alliance renames itself
-- (WLV became WINK, and every WLV tile was recorded as "WINK took it from WLV"), the id never does. This repairs what was stored by tag, once:
--  1. the false takeovers of that rename are deleted (a take by WINK from WLV: the same alliance, id 16806738),
--  2. the older WLV rows are WINK's (the tag it has now: the page shows an alliance by the tag the map has for it),
--  3. every change row gets `aid` and `fromAid`, the ids of the alliances it names (null for nobody),
--  4. the hand-made owners of the plan state (`{ "x:y": TAG }`) become `{ "x:y": alliance id }`, and its version moves on, so that a page still open on the
--     old state is refused as stale (409) instead of saving tags.
-- The snapshot of the last read needs nothing: the next read compares by tag where the snapshot has no ids, and adds them (changes.js).
-- The ids were read off the tracker's map of server 127 on 2026-12-29 (`alliance.id` of the `mechs` rows and the `royal_city`).
CREATE TABLE migrating_alliance_ids (tag TEXT PRIMARY KEY, id INTEGER NOT NULL);
INSERT INTO migrating_alliance_ids (tag, id) VALUES
    ('BCK', 16805129),
    ('BRO', 16807309),
    ('DDG', 16806639),
    ('FLOK', 16806461),
    ('KINK', 16804987),
    ('NSK', 16805816),
    ('PSY', 16806793),
    ('QQQ', 16805979),
    ('SOIM', 16805095),
    ('STBF', 16806733),
    ('VCS', 16807618),
    ('VXTR', 16804414),
    ('WINK', 16806738),
    ('WLV', 16806738),
    ('WJP2', 16807948),
    ('БОЙ1', 16806352);

DELETE FROM documents
 WHERE tool = 'territory_change'
   AND json_extract(json, '$.kind') = 'take'
   AND json_extract(json, '$.tag') = 'WINK'
   AND json_extract(json, '$.from') = 'WLV';

UPDATE documents SET json = json_set(json, '$.tag', 'WINK') WHERE tool = 'territory_change' AND json_extract(json, '$.tag') = 'WLV';
UPDATE documents SET json = json_set(json, '$.from', 'WINK') WHERE tool = 'territory_change' AND json_extract(json, '$.from') = 'WLV';

UPDATE documents
   SET json = json_set(
           json,
           '$.aid', (SELECT id FROM migrating_alliance_ids WHERE tag = json_extract(documents.json, '$.tag')),
           '$.fromAid', (SELECT id FROM migrating_alliance_ids WHERE tag = json_extract(documents.json, '$.from'))
       )
 WHERE tool = 'territory_change';

UPDATE documents
   SET json = json_set(
           json,
           '$.owners', json((SELECT json_group_object(owner.key, ids.id) FROM json_each(documents.json, '$.owners') AS owner JOIN migrating_alliance_ids AS ids ON ids.tag = owner.value)),
           '$.version', json_extract(json, '$.version') + 1
       )
 WHERE tool = 'territory' AND id = 'state' AND json_type(json, '$.owners') = 'object';

DROP TABLE migrating_alliance_ids;
