import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

// 0003_territory_alliance_ids.sql on a database as it was before it: the rows by tag, as the live one had them after WLV became WINK.
const migration = (file) => readFileSync(new URL(`../../migrations/${file}`, import.meta.url), 'utf8');
const WINK = 16_806_738;
const SOIM = 16_805_095;
const AT = 1_798_513_209_000;

const change = (id, kind, tag, from, at = AT) => ({ id, kind, tag, from, at, since: at - 600_000 });

function before() {
    const db = new DatabaseSync(':memory:');
    db.exec(migration('0001_init.sql') + migration('0002_key_usage_log.sql'));
    const put = (tool, id, value) => db.prepare('INSERT INTO documents (tool, id, json, updated_at) VALUES (?, ?, ?, 0)').run(tool, id, JSON.stringify(value));
    // the false takeovers of the rename (WINK from WLV, one scan), an older genuine WLV take and abandon, a take from WLV by another alliance, and some of other alliances
    put('territory_change', `${AT}:999`, change('37:962', 'take', 'WINK', 'WLV'));
    put('territory_change', `${AT}:998`, change('112:962', 'take', 'WINK', 'WLV'));
    put('territory_change', `${AT + 1}:985`, change('112:887', 'take', 'WINK', null, AT + 1));
    put('territory_change', `${AT - 1}:981`, change('412:887', 'take', 'WLV', null, AT - 1));
    put('territory_change', `${AT - 2}:995`, change('337:962', 'abandon', 'WLV', null, AT - 2));
    put('territory_change', `${AT - 3}:990`, change('962:412', 'take', 'SOIM', 'WLV', AT - 3));
    put('territory_change', `${AT - 4}:990`, change('962:337', 'take', 'FLOK', 'SOIM', AT - 4));
    put('territory_change', `${AT - 5}:990`, change('962:187', 'take', 'БОЙ1', null, AT - 5));
    put('territory', 'state', { version: 61, owners: { '962:112': 'SOIM', '412:962': 'WLV', '337:962': 'WLV', '962:587': 'VCS' }, steps: [{ take: ['887:262'], release: [] }] });
    put('territory', 'snapshot', { kid: 127, scanAt: AT, tags: { '962:337': 'SOIM' }, until: {} });
    return db;
}
const rows = (db, tool) => db.prepare('SELECT id, json FROM documents WHERE tool = ? ORDER BY id DESC').all(tool).map((row) => [row.id, JSON.parse(row.json)]);

test('the migration deletes the false takeovers of the rename, renames WLV to WINK and gives every change the ids of its alliances', () => {
    const db = before();
    db.exec(migration('0003_territory_alliance_ids.sql'));
    assert.deepEqual(
        rows(db, 'territory_change').map(([id, row]) => [id, row.id, row.kind, row.tag, row.from, row.aid, row.fromAid]),
        [
            [`${AT + 1}:985`, '112:887', 'take', 'WINK', null, WINK, null],
            [`${AT - 1}:981`, '412:887', 'take', 'WINK', null, WINK, null], // WLV's older rows are WINK's
            [`${AT - 2}:995`, '337:962', 'abandon', 'WINK', null, WINK, null],
            [`${AT - 3}:990`, '962:412', 'take', 'SOIM', 'WINK', SOIM, WINK], // a real take from the alliance
            [`${AT - 4}:990`, '962:337', 'take', 'FLOK', 'SOIM', 16_806_461, SOIM],
            [`${AT - 5}:990`, '962:187', 'take', 'БОЙ1', null, 16_806_352, null],
        ],
    );
    const kept = rows(db, 'territory_change').map(([, row]) => row);
    assert.ok(kept.every((row) => row.at && row.since && row.id), 'the other fields stay');
});

test('the migration turns the hand-made owners into alliance ids and moves the state on; nothing else of it or the snapshot changes', () => {
    const db = before();
    db.exec(migration('0003_territory_alliance_ids.sql'));
    const [[, state]] = rows(db, 'territory').filter(([id]) => id === 'state');
    assert.deepEqual(state, { version: 62, owners: { '962:112': SOIM, '412:962': WINK, '337:962': WINK, '962:587': 16_807_618 }, steps: [{ take: ['887:262'], release: [] }] });
    assert.deepEqual(rows(db, 'territory').find(([id]) => id === 'snapshot')[1], { kid: 127, scanAt: AT, tags: { '962:337': 'SOIM' }, until: {} });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'migrating_alliance_ids'").get().n, 0, 'its helper table is gone');
});

test('the migration is harmless on a database with nothing of the Territory Plan, and with a state without owners', () => {
    const fresh = () => {
        const db = new DatabaseSync(':memory:');
        db.exec(migration('0001_init.sql') + migration('0002_key_usage_log.sql'));
        return db;
    };
    const empty = fresh();
    empty.exec(migration('0003_territory_alliance_ids.sql'));
    assert.equal(empty.prepare('SELECT COUNT(*) AS n FROM documents').get().n, 0);
    const bare = fresh();
    bare.prepare("INSERT INTO documents (tool, id, json, updated_at) VALUES ('territory', 'state', ?, 0)").run(JSON.stringify({ version: 3, owners: {}, steps: [] }));
    bare.exec(migration('0003_territory_alliance_ids.sql'));
    assert.deepEqual(JSON.parse(bare.prepare("SELECT json FROM documents WHERE id = 'state'").get().json), { version: 4, owners: {}, steps: [] });
});
