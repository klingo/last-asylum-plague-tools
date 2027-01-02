import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handle } from '../../src/tools/territory/index.js';
import { PROTECT_JITTER_S, nextChanges, recordChanges } from '../../src/tools/territory/changes.js';
import { HISTORY_LIMIT, changeStatements, readChanges, readSnapshot } from '../../src/tools/territory/store.js';
import { call, isolate, makeEnv, mapApi } from '../helpers.js';

isolate();

const T1 = 1_798_000_000_000; // ms
const T2 = T1 + 6 * 3_600_000;
const tile = (id, tag = '', allianceId = null) => ({ id, tag, allianceId, allianceName: null, protectedUntil: null, state: null, name: null });
const noIds = (tags) => Object.fromEntries(Object.keys(tags).map((id) => [id, null])); // the tiles of a read whose rows have no alliance id
const found = (scanAt, tiles, kid = 127) => ({ kid, scanAt, serverMs: scanAt + 60_000, total: tiles.length, tiles });
const base = nextChanges(null, found(T1, [tile('962:337', 'SOIM'), tile('887:262', 'FLOK'), tile('812:337'), tile('737:337')])).snapshot;

test('the first read, and the first read of another server, only set the baseline', () => {
    const tags = { '962:337': 'SOIM', '887:262': 'FLOK', '812:337': '', '737:337': '' };
    assert.deepEqual(base, { kid: 127, scanAt: T1, tags, ids: noIds(tags), until: {} });
    assert.deepEqual(nextChanges(null, found(T1, [tile('962:337', 'SOIM')])).changes, []);
    const other = nextChanges(base, found(T2, [tile('962:337', 'NSK')], 88));
    assert.deepEqual([other.snapshot.kid, other.changes], [88, []]);
    assert.deepEqual(nextChanges(null, null), { snapshot: null, changes: [], protections: [] });
});

test('a take from nobody, a take from another alliance and an abandon are changes between the two scans, the takes above the abandon, each in reading order', () => {
    const next = nextChanges(base, found(T2, [tile('962:337'), tile('887:262', 'NSK'), tile('812:337', 'SOIM'), tile('737:337')]));
    // the list is newest first and the abandon happened before the takes, so the takes come on top, in the map's reading order: the rows from the north (y 337 before y 262), each from the west
    assert.deepEqual(next.changes.map((c) => [c.id, c.kind, c.tag, c.from, c.at, c.since]), [
        ['812:337', 'take', 'SOIM', null, T2, T1],
        ['887:262', 'take', 'NSK', 'FLOK', T2, T1],
        ['962:337', 'abandon', 'SOIM', null, T2, T1],
    ]);
    const tags = { '962:337': '', '887:262': 'NSK', '812:337': 'SOIM', '737:337': '' };
    assert.deepEqual(next.snapshot, { kid: 127, scanAt: T2, tags, ids: noIds(tags), until: {} });
});

test('the same or an older scan, an unknown scan and an unchanged map change nothing', () => {
    const moved = [tile('962:337'), tile('887:262', 'FLOK')];
    for (const scanAt of [T1, T1 - 1, null]) assert.deepEqual(nextChanges(base, found(scanAt, moved)), { snapshot: base, changes: [], protections: [] });
    const same = nextChanges(base, found(T2, [tile('962:337', 'SOIM')]));
    assert.deepEqual([same.changes, same.snapshot.scanAt], [[], T2]); // a newer scan with no change still moves the snapshot on
});

test('a tile the read does not list keeps its holder, so its return is no change', () => {
    const partial = nextChanges(base, found(T2, [tile('812:337')])).snapshot;
    assert.equal(partial.tags['962:337'], 'SOIM');
    assert.deepEqual(nextChanges(partial, found(T2 + 1, [tile('962:337', 'SOIM')])).changes, []);
});

test('the Royal City is a tile like the others: its holder is recorded, a snapshot from before it was read has none (no change), and a read without it keeps it', () => {
    const royal = (tag) => ({ tag, allianceName: null, protectedUntil: null, state: null, name: null });
    const withRoyal = (scanAt, tag) => ({ ...found(scanAt, [tile('962:337', 'SOIM')]), royal: tag === undefined ? null : royal(tag) });
    const first = nextChanges(base, withRoyal(T2, 'SOIM'));
    assert.deepEqual(first.changes, []); // the baseline snapshot had no entry for it
    assert.equal(first.snapshot.tags['500:500'], 'SOIM');
    const T3 = T2 + 6 * 3_600_000;
    const taken = nextChanges(first.snapshot, withRoyal(T3, 'FLOK'));
    assert.deepEqual(taken.changes.map((c) => [c.id, c.kind, c.tag, c.from, c.at, c.since]), [['500:500', 'take', 'FLOK', 'SOIM', T3, T2]]);
    const lost = nextChanges(taken.snapshot, withRoyal(T3 + 1, ''));
    assert.deepEqual(lost.changes.map((c) => [c.kind, c.tag, c.from]), [['abandon', 'FLOK', null]]);
    const without = nextChanges(taken.snapshot, withRoyal(T3 + 1, undefined));
    assert.deepEqual([without.changes, without.snapshot.tags['500:500']], [[], 'FLOK']); // not listed is not a change
    assert.equal(nextChanges(without.snapshot, withRoyal(T3 + 2, 'FLOK')).changes.length, 0);
});

const shielded = (id, until, tag = '') => ({ ...tile(id, tag), protectedUntil: until });
const U1 = 1_798_500_000; // a protection end, Unix seconds
const withUntil = (snapshot, until) => ({ ...snapshot, until });

test('the protection ends are recorded for a replay later: a new end gives a row with the one before it, the first read of another server only sets them', () => {
    const first = nextChanges(base, found(T2, [shielded('962:337', U1, 'SOIM'), shielded('887:262', U1 + 100, 'FLOK')])); // base knows no ends: both are new
    assert.deepEqual(first.protections.map((p) => [p.id, p.until, p.was, p.at, p.since]), [['962:337', U1, null, T2, T1], ['887:262', U1 + 100, null, T2, T1]]);
    assert.deepEqual(first.snapshot.until, { '962:337': U1, '887:262': U1 + 100 });
    const other = nextChanges(base, found(T2, [shielded('962:337', U1, 'SOIM')], 88)); // another server: a new baseline
    assert.deepEqual([other.protections, other.snapshot.until], [[], { '962:337': U1 }]);
});

test('a renewal is a row with the old end as `was`; the same end, a difference within the jitter, no protection and an unlisted tile write nothing and keep the last end', () => {
    const held = withUntil(base, { '962:337': U1, '887:262': U1 });
    const renewal = nextChanges(held, found(T2, [shielded('962:337', U1 + 3600, 'SOIM')]));
    assert.deepEqual(renewal.protections.map((p) => [p.id, p.until, p.was]), [['962:337', U1 + 3600, U1]]);
    assert.deepEqual(renewal.snapshot.until, { '962:337': U1 + 3600, '887:262': U1 }); // the unlisted tile keeps its end
    const quiet = nextChanges(held, found(T2, [shielded('962:337', U1 + PROTECT_JITTER_S, 'SOIM'), shielded('887:262', U1 - PROTECT_JITTER_S, 'FLOK')]));
    assert.deepEqual([quiet.protections, quiet.snapshot.until], [[], { '962:337': U1, '887:262': U1 }]); // the same protection: the stored end stays
    const over = nextChanges(held, found(T2, [tile('962:337', 'SOIM')])); // no protection now: expiry is implicit
    assert.deepEqual([over.protections, over.snapshot.until], [[], { '962:337': U1, '887:262': U1 }]);
});

test('recordChanges keeps the protection rows in their own kind, so the changes the page lists are not diluted', async () => {
    const env = makeEnv();
    await recordChanges(env, found(T1, [shielded('962:337', U1, 'SOIM'), tile('887:262', 'FLOK')])); // the first read: a baseline
    await recordChanges(env, found(T2, [shielded('962:337', U1, 'SOIM'), shielded('887:262', U1 + 500, 'FLOK')])); // a new protection, no ownership change
    const rows = env.DB.sqlite.prepare('SELECT at, tile, until, was, since FROM territory_protections').all().map((row) => ({ ...row }));
    assert.deepEqual(rows, [{ at: T2, tile: '887:262', until: U1 + 500, was: null, since: T1 }]);
    assert.deepEqual(JSON.parse(await readChanges(env.DB)), { changes: [], truncated: false });
    assert.deepEqual((await readSnapshot(env.DB)).until, { '962:337': U1, '887:262': U1 + 500 });
});

test('the changes come newest first, and within one read the takes above the abandons (the abandon happened first), each in the map\'s reading order', async () => {
    const env = makeEnv();
    const change = (id, at, kind = 'take') => ({ id, kind, tag: 'SOIM', from: null, aid: null, fromAid: null, at, since: at - 1000 });
    await env.DB.batch(changeStatements(env.DB, [change('962:337', T2), change('812:337', T2), change('887:262', T2), change('737:337', T2, 'abandon'), change('887:262', T2 - 1, 'abandon'), change('962:337', T1)]));
    assert.deepEqual(JSON.parse(await readChanges(env.DB)).changes.map((c) => [c.id, c.kind, c.at]), [
        ['812:337', 'take', T2],
        ['962:337', 'take', T2],
        ['887:262', 'take', T2], // the rows from the north, each from the west
        ['737:337', 'abandon', T2], // the abandon of the same scan is listed under the takes: it happened first
        ['887:262', 'abandon', T2 - 1],
        ['962:337', 'take', T1],
    ]);
});

test('every change is kept for good, and the route gives them newest first', async () => {
    const env = makeEnv();
    await recordChanges(env, found(T1, [tile('962:337', 'SOIM')]));
    for (let i = 1; i <= 60; i += 1) await recordChanges(env, found(T1 + i * 3_600_000, [tile('962:337', i % 2 ? '' : 'SOIM')]));
    assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM territory_changes').get().n, 60);
    const answer = await call(env, '/api/territory/changes', { password: null });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.changes.length, 60);
    assert.deepEqual(answer.body.changes.map((c) => c.at), Array.from({ length: 60 }, (_, i) => T1 + (60 - i) * 3_600_000));
    assert.equal(answer.body.truncated, false);
    assert.deepEqual(JSON.parse(await readChanges(env.DB)), answer.body);
});

test('the route gives the newest HISTORY_LIMIT changes and says where older ones are left out', async () => {
    const env = makeEnv();
    const row = (i) => ({ id: '962:337', kind: i % 2 ? 'abandon' : 'take', tag: 'SOIM', from: null, aid: null, fromAid: null, at: T1 + i * 60_000, since: T1 + (i - 1) * 60_000 });
    const put = (count) => env.DB.batch(changeStatements(env.DB, Array.from({ length: count }, (_, i) => row(i + 1))));
    await put(HISTORY_LIMIT);
    const exact = JSON.parse(await readChanges(env.DB));
    assert.deepEqual([exact.changes.length, exact.truncated], [HISTORY_LIMIT, false]); // exactly the limit: nothing left out
    await put(HISTORY_LIMIT + 1);
    const over = await call(env, '/api/territory/changes', { password: null });
    assert.deepEqual([over.body.changes.length, over.body.truncated], [HISTORY_LIMIT, true]);
    assert.deepEqual([over.body.changes[0].at, over.body.changes.at(-1).at], [T1 + (HISTORY_LIMIT + 1) * 60_000, T1 + 2 * 60_000]); // the newest ones, the oldest left out
});

test('recordChanges writes nothing where nothing moves on, and is public', async () => {
    const env = makeEnv();
    await recordChanges(env, found(T1, [tile('962:337', 'SOIM')]));
    await recordChanges(env, found(T1, [tile('962:337')])); // the same scan
    await recordChanges(env, null);
    assert.deepEqual((await call(env, '/api/territory/changes', { password: null })).body, { changes: [], truncated: false });
    await recordChanges(env, found(T2, [tile('962:337')]));
    assert.deepEqual((await call(env, '/api/territory/changes', { password: null })).body.changes, [{ id: '962:337', kind: 'abandon', tag: 'SOIM', from: null, aid: null, fromAid: null, at: T2, since: T1 }]);
});

test('two reads of the home map are found through the one route that reads it, with no request of their own', async () => {
    const env = makeEnv();
    const ids = { SoIM: 11, FLOK: 12, NSK: 13 };
    const row = (x, y, tag) => ({ name: 'x', level: 1, x, y, state: 'occupied', alliance: tag ? { id: ids[tag], tag, name: 'N', server: 127 } : null });
    const map = (scanAt, rows) => ({ server: 127, scanned_at: scanAt / 1000, age_sec: 60, bounds: { min: 1, max: 1000 }, layers: ['cities', 'thieves', 'mechs'], cities: [], alliances: [], thieves: [], mechs: rows });
    const maps = { 127: map(T1, [row(962, 337, 'SoIM'), row(887, 262, 'FLOK')]) };
    const api = mapApi({ maps });
    const read = (now) => handle(new Request('https://hub.test/api/territory/map'), env, '/map', now);
    assert.equal((await read(new Date(T1 + 120_000))).status, 200);
    assert.deepEqual((await call(env, '/api/territory/changes', { password: null })).body, { changes: [], truncated: false });
    maps[127] = map(T2, [row(962, 337, undefined), row(887, 262, 'NSK')]);
    assert.equal((await read(new Date(T2 + 120_000))).status, 200);
    const changes = (await call(env, '/api/territory/changes', { password: null })).body.changes;
    assert.deepEqual(changes.map((c) => [c.id, c.kind, c.tag, c.from, c.aid, c.fromAid, c.at, c.since]), [
        ['887:262', 'take', 'NSK', 'FLOK', 13, 12, T2, T1],
        ['962:337', 'abandon', 'SOIM', null, 11, null, T2, T1],
    ]);
    assert.equal(api.calls.length, 2, 'one request of the tracker per read, none for the changes');
});

// the alliances of the next tests: ids as the tracker gives them (a tag may change, the id does not)
const WLV = 16_806_738;
const idBase = nextChanges(null, found(T1, [tile('962:337', 'SOIM', 16_805_095), tile('887:262', 'WLV', WLV), tile('812:337', 'WLV', WLV), tile('737:337')])).snapshot;

test('an alliance that renames itself is no change: the same id under a new tag, and the snapshot takes the new tag', () => {
    assert.deepEqual(idBase.ids, { '962:337': 16_805_095, '887:262': WLV, '812:337': WLV, '737:337': null });
    const renamed = nextChanges(idBase, found(T2, [tile('962:337', 'SOIM', 16_805_095), tile('887:262', 'WINK', WLV), tile('812:337', 'WINK', WLV), tile('737:337')]));
    assert.deepEqual(renamed.changes, []);
    assert.deepEqual([renamed.snapshot.tags['887:262'], renamed.snapshot.ids['887:262']], ['WINK', WLV]);
    // and it still takes and loses tiles as WINK: the row names the tag it has now and the one the previous holder had then
    const T3 = T2 + 6 * 3_600_000;
    const taken = nextChanges(renamed.snapshot, found(T3, [tile('962:337', 'WINK', WLV), tile('887:262', 'WINK', WLV)]));
    assert.deepEqual(taken.changes.map((c) => [c.id, c.kind, c.tag, c.from, c.aid, c.fromAid]), [['962:337', 'take', 'WINK', 'SOIM', WLV, 16_805_095]]);
});

test('another alliance is a change even under the same tag, and an abandon names the alliance that lost the tile', () => {
    const other = nextChanges(idBase, found(T2, [tile('962:337', 'SOIM', 99), tile('887:262'), tile('812:337', 'WLV', WLV)]));
    assert.deepEqual(other.changes.map((c) => [c.id, c.kind, c.tag, c.from, c.aid, c.fromAid]), [
        ['962:337', 'take', 'SOIM', 'SOIM', 99, 16_805_095],
        ['887:262', 'abandon', 'WLV', null, WLV, null],
    ]);
});

test('a quiet read writes the scan alone; a change writes its tile; another server starts the tiles over', async () => {
    const env = makeEnv();
    await recordChanges(env, found(T1, [shielded('962:337', U1, 'SOIM'), tile('887:262', 'FLOK'), tile('812:337')]));
    const tiles = () => env.DB.sqlite.prepare('SELECT tile, tag, alliance_id, protected_until FROM territory_tiles ORDER BY tile').all().map((row) => ({ ...row }));
    assert.deepEqual(tiles(), [
        { tile: '812:337', tag: '', alliance_id: null, protected_until: null },
        { tile: '887:262', tag: 'FLOK', alliance_id: null, protected_until: null },
        { tile: '962:337', tag: 'SOIM', alliance_id: null, protected_until: U1 },
    ]);
    // the writes of a read are counted by the database's own change counter
    const writes = async (read) => {
        const before = env.DB.sqlite.prepare('SELECT total_changes() AS n').get().n;
        await recordChanges(env, read);
        return env.DB.sqlite.prepare('SELECT total_changes() AS n').get().n - before;
    };
    assert.equal(await writes(found(T2, [shielded('962:337', U1, 'SOIM'), tile('887:262', 'FLOK'), tile('812:337')])), 1, 'only the scan moves on');
    assert.equal(await writes(found(T2 + 600_000, [shielded('962:337', U1, 'SOIM'), tile('887:262', 'NSK'), tile('812:337')])), 3, 'the scan, the change and its tile');
    assert.deepEqual((await readSnapshot(env.DB)).tags, { '962:337': 'SOIM', '887:262': 'NSK', '812:337': '' });
    await recordChanges(env, found(T2 + 1_200_000, [tile('887:262', 'FLOK')], 88));
    assert.deepEqual([(await readSnapshot(env.DB)).kid, tiles().map((row) => row.tile)], [88, ['887:262']]);
    assert.equal(JSON.parse(await readChanges(env.DB)).changes.length, 1, 'a new baseline records no change');
});
