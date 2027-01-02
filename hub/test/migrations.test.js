import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { formatPlayer, parsePlayer } from '../public/squads/players.js';
import { playerFiles } from '../src/tools/squads/store.js';
import { readChanges, readSnapshot, readState } from '../src/tools/territory/store.js';
import { fakeD1 } from './d1.js';

const sql = (name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');

test('0004 keeps the last row of each five minutes of the usage log, a day without a log, and every document', () => {
    const db = new DatabaseSync(':memory:');
    for (const file of ['0001_init.sql', '0002_key_usage_log.sql', '0003_caravan_rides.sql']) db.exec(sql(file));
    db.exec("INSERT INTO documents VALUES ('plunder', 'state', '{\"me\":1}', 5)");
    const T = Date.parse('2026-12-08T10:00:00Z');
    const log = db.prepare('INSERT INTO key_usage_log VALUES (?, ?, ?, ?, ?)');
    log.run('2026-12-08', 0, T, 1, 1999);
    log.run('2026-12-08', 0, T + 60_000, 2, 1998);
    log.run('2026-12-08', 0, T + 61_000, 3, null); // the last of its five minutes
    log.run('2026-12-08', 0, T + 6 * 60_000, 4, 1996);
    log.run('2026-12-08', 1, T, 1, 50);
    db.exec("INSERT INTO key_usage VALUES ('2026-12-08', 0, 4, 1996), ('2026-12-08', 1, 1, 50), ('2026-12-01', 0, 700, 100)"); // the last one has no log
    db.exec(sql('0004_key_usage_buckets.sql'));

    const rows = db.prepare('SELECT day, key_index, at, used, remaining FROM key_usage ORDER BY day, key_index, at').all().map((row) => ({ ...row }));
    assert.deepEqual(rows, [
        { day: '2026-12-01', key_index: 0, at: Date.parse('2026-12-01T00:00:00Z'), used: 700, remaining: 100 },
        { day: '2026-12-08', key_index: 0, at: T + 61_000, used: 3, remaining: null },
        { day: '2026-12-08', key_index: 0, at: T + 6 * 60_000, used: 4, remaining: 1996 },
        { day: '2026-12-08', key_index: 1, at: T, used: 1, remaining: 50 },
    ]);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'key_usage_log'").get(), undefined);
    assert.deepEqual({ ...db.prepare('SELECT * FROM documents').get() }, { tool: 'plunder', id: 'state', json: '{"me":1}' });
});

test('0005 deletes what the world ranks saved, and no other document', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(sql('0001_init.sql'));
    const put = db.prepare("INSERT INTO documents VALUES (?, ?, '{}', 0)");
    for (const tool of ['ranks', 'world_ranks', 'world_rank_days', 'server_ranks', 'arena', 'squads', 'squad_players']) put.run(tool, '1');
    db.exec(sql('0005_drop_world_ranks.sql'));
    assert.deepEqual(db.prepare('SELECT tool FROM documents ORDER BY tool').all().map((row) => row.tool), ['arena', 'squad_players', 'squads']);
});

/** A made-up player's history in `days` days: squads that change now and then, vanish and return, failed reads, a rename, an empty day. */
function legacyPlayer(uid, days) {
    let seed = uid;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const hero = (id) => ({ id, lv: 150, star: 50, q: 5, awaken: 0, honor: 3, ue: -1, tier: 10 });
    const squadOf = (slot, tier) => ({ slot, power: 10_000_000 + Math.floor(random() * 1_000_000), soldier_load: 2305, troop_tier: tier, seen_at: 1796000000 + Math.floor(random() * 99), heroes: [hero(50010 + slot), hero(50020)] });
    const state = new Map([[1, squadOf(1, 10)], [2, squadOf(2, null)], [3, squadOf(3, 9)]]);
    const out = [];
    for (let index = 0; index < days; index++) {
        const date = new Date(Date.parse('2026-10-01T00:00:00Z') + index * 86_400_000).toISOString().slice(0, 10);
        if (index % 17 === 5) { out.push({ date, squads: null }); continue; } // a failed read
        if (index === 20) for (const slot of [1, 3]) state.delete(slot); // two squads vanish: an empty day follows
        if (index === 22) state.set(1, squadOf(1, 10)); // one returns
        if (index === 30) state.set(4, squadOf(4, 8)); // a new one
        if (random() < 0.2) state.set(2, squadOf(2, 7)); // one changes
        out.push({ date, squads: [...state.values()].sort((a, b) => a.slot - b.slot) });
    }
    return { uid, rank: 'R3', vip: 12, level: 30, avatar_url: 'https://cdn.example/a.jpg', skin_id: 1014, troop_tier: 10, names: [[out[0].date, 'Old'], [out[10].date, 'New']], days: out };
}

test('0006 turns the squad documents into tables that read back as the same files', async () => {
    const db = fakeD1({ stopBefore: '0006_squads.sql' });
    const players = [legacyPlayer(101, 60), legacyPlayer(102, 45), { ...legacyPlayer(103, 12), names: [['2026-10-01', 'Solo']] }];
    // an older file: written before the tier existed (five values per squad) and before the soldier count was dropped (six, the heroes last)
    const older = '{"uid":104,"name":"Old","rank":"R2","names":[["2026-10-01","Old"]],"days":[["2026-10-01",[[1,30,2305,1796222329,[[50010,150,50,5,0,68,32,10]]],[2,20,2000,2290,1796222330,[]]]],["2026-10-02","="],["2026-10-03",[[1],[2,21,2000,2290,1796222331,[]]]]]}';
    const insert = db.sqlite.prepare("INSERT INTO documents (tool, id, json) VALUES ('squad_players', ?, ?)");
    for (const player of players) insert.run(String(player.uid), formatPlayer(player));
    insert.run('104', older);
    db.sqlite.prepare("INSERT INTO documents (tool, id, json) VALUES ('squads', 'meta', '{}')").run();
    db.migrate('0006_squads.sql');

    const date = '2026-11-29'; // 60 days from 2026-10-01 on: the window (90 days) holds everything
    const files = new Map((await playerFiles(db, date)).map((text) => [JSON.parse(text).uid, text]));
    assert.deepEqual([...files.keys()].sort(), [101, 102, 103, 104]);
    for (const [uid, text] of files) {
        const expected = parsePlayer(db.sqlite.prepare("SELECT json FROM documents WHERE tool = 'squad_players' AND id = ?").get(String(uid)).json, `player ${uid}`);
        assert.deepEqual(parsePlayer(text, `player ${uid}`), expected, `player ${uid} reads back as the document held it`);
    }
    // an unchanged squad is one row, not one per day
    const rows = db.sqlite.prepare('SELECT COUNT(*) AS n FROM squad_readings WHERE uid = 103').get().n;
    assert.ok(rows < 12 * 3, `${rows} rows for 12 days of 3 squads`);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM documents WHERE tool = 'squad_players'").get().n, 4, 'the documents are left');
    assert.equal(db.sqlite.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'squad_migration%'").get(), undefined, 'the scratch tables are gone');
});

test('0007 deletes the old squad player documents, and no other document', () => {
    const db = fakeD1({ stopBefore: '0007_drop_squad_players.sql' });
    const put = db.sqlite.prepare("INSERT INTO documents (tool, id, json) VALUES (?, ?, '{}')");
    for (const [tool, id] of [['squad_players', '1'], ['squad_players', '2'], ['squads', 'meta'], ['squads', 'job'], ['arena_players', '1'], ['plunder', 'state']]) put.run(tool, id);
    db.sqlite.prepare("INSERT INTO squad_members (uid, last_date) VALUES (1, '2026-12-30')").run();
    db.migrate();
    assert.deepEqual(db.sqlite.prepare('SELECT tool, id FROM documents ORDER BY tool, id').all().map((row) => `${row.tool}/${row.id}`), ['arena_players/1', 'plunder/state', 'squads/job', 'squads/meta']);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM squad_members').get().n, 1, 'the squad tables are not touched');
});

/** The Territory Plan's documents as production holds them: changes, protection rows, the snapshot, the plan and the orphaned 'changes'. */
function territoryDocuments(db) {
    const put = db.sqlite.prepare("INSERT INTO documents (tool, id, json) VALUES (?, ?, ?)");
    const T = 1_798_000_000_000;
    put.run('territory_change', `${T + 6 * 3_600_000}:983`, JSON.stringify({ id: '812:337', kind: 'take', tag: 'SOIM', from: null, aid: 11, fromAid: null, at: T + 6 * 3_600_000, since: T }));
    put.run('territory_change', `${T + 6 * 3_600_000}:853`, JSON.stringify({ id: '962:337', kind: 'abandon', tag: 'FLOK', from: null, aid: 12, fromAid: null, at: T + 6 * 3_600_000, since: T }));
    put.run('territory_change', `${T}:853`, JSON.stringify({ id: '887:262', kind: 'take', tag: 'NSK', from: 'FLOK', aid: 13, fromAid: 12, at: T, since: T - 600_000 }));
    put.run('territory_protect', `${T}:853`, JSON.stringify({ id: '887:262', until: 1_798_500_000, was: null, at: T, since: T - 600_000 }));
    put.run('territory', 'snapshot', JSON.stringify({ kid: 127, scanAt: T + 6 * 3_600_000, tags: { '812:337': 'SOIM', '962:337': '', '887:262': 'NSK' }, ids: { '812:337': 11, '962:337': null, '887:262': 13 }, until: { '887:262': 1_798_500_000 } }));
    put.run('territory', 'state', JSON.stringify({ version: 7, owners: { '962:337': 12, '887:412': 13 }, steps: [{ take: ['887:412', '887:262', '812:337'], release: ['962:337'], date: '2027-01-05' }, { take: [], release: [] }, { take: ['962:337'], release: [] }] }));
    put.run('territory', 'changes', JSON.stringify({ kid: 127, scanAt: T, tags: {}, changes: [] }));
}

test('0008 turns the territory documents into tables that read back as the same changes, snapshot and plan, and copies nothing else', async () => {
    const db = fakeD1({ stopBefore: '0008_territory.sql' });
    territoryDocuments(db);
    db.migrate('0008_territory.sql');
    const T = 1_798_000_000_000;
    assert.deepEqual(await readSnapshot(db), { kid: 127, scanAt: T + 6 * 3_600_000, tags: { '812:337': 'SOIM', '962:337': '', '887:262': 'NSK' }, ids: { '812:337': 11, '962:337': null, '887:262': 13 }, until: { '887:262': 1_798_500_000 } });
    assert.deepEqual(JSON.parse(await readChanges(db)), {
        changes: [
            { id: '812:337', kind: 'take', tag: 'SOIM', from: null, aid: 11, fromAid: null, at: T + 6 * 3_600_000, since: T },
            { id: '962:337', kind: 'abandon', tag: 'FLOK', from: null, aid: 12, fromAid: null, at: T + 6 * 3_600_000, since: T }, // under the take of the same scan: it happened first
            { id: '887:262', kind: 'take', tag: 'NSK', from: 'FLOK', aid: 13, fromAid: 12, at: T, since: T - 600_000 },
        ],
        truncated: false,
    });
    assert.deepEqual(await readState(db), {
        version: 7,
        owners: { '962:337': 12, '887:412': 13 },
        steps: [{ take: ['887:412', '887:262', '812:337'], release: ['962:337'], date: '2027-01-05' }, { take: [], release: [] }, { take: ['962:337'], release: [] }],
    });
    assert.deepEqual({ ...db.sqlite.prepare('SELECT at, tile, until, was, since FROM territory_protections').get() }, { at: T, tile: '887:262', until: 1_798_500_000, was: null, since: T - 600_000 });
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM documents WHERE tool LIKE 'territory%'").get().n, 7, 'the documents are left');
});

test('0008 on a database that has no territory documents leaves the tables empty, so the first read is a baseline and the plan starts empty', async () => {
    const db = fakeD1({ stopBefore: '0008_territory.sql' });
    db.migrate('0008_territory.sql');
    assert.equal(await readSnapshot(db), null);
    assert.deepEqual(await readState(db), { version: 0, owners: {}, steps: [{ take: [], release: [] }, { take: [], release: [] }, { take: [], release: [] }] });
    assert.equal(JSON.parse(await readChanges(db)).changes.length, 0);
});

test('0009 deletes the old territory documents, and no other document', () => {
    const db = fakeD1({ stopBefore: '0009_drop_territory_documents.sql' });
    territoryDocuments(db);
    const put = db.sqlite.prepare("INSERT INTO documents (tool, id, json) VALUES (?, ?, '{}')");
    for (const [tool, id] of [['map', 'usage'], ['plunder', 'state'], ['squads', 'meta'], ['leadership', 'draft']]) put.run(tool, id);
    db.sqlite.prepare('INSERT INTO territory_scan (id, kid, scan_at) VALUES (1, 127, 1)').run();
    db.migrate();
    assert.deepEqual(db.sqlite.prepare('SELECT tool, id FROM documents ORDER BY tool, id').all().map((row) => `${row.tool}/${row.id}`), ['leadership/draft', 'map/usage', 'plunder/state', 'squads/meta']);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM territory_scan').get().n, 1, 'the territory tables are not touched');
});
