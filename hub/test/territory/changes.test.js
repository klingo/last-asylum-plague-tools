import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { handle } from '../../src/tools/territory/index.js';
import { KEEP_CHANGES, nextChanges, recordChanges } from '../../src/tools/territory/changes.js';
import { call, isolate, makeEnv, mapApi } from '../helpers.js';

isolate();

const T1 = 1_798_000_000_000; // ms
const T2 = T1 + 6 * 3_600_000;
const tile = (id, tag = '') => ({ id, tag, allianceName: null, protectedUntil: null, state: null, name: null });
const found = (scanAt, tiles, kid = 127) => ({ kid, scanAt, serverMs: scanAt + 60_000, total: tiles.length, tiles });
const base = nextChanges(null, found(T1, [tile('962:337', 'SOIM'), tile('887:262', 'FLOK'), tile('812:337'), tile('737:337')]));

test('the first read, and the first read of another server, only set the baseline', () => {
    assert.deepEqual(base, { kid: 127, scanAt: T1, tags: { '962:337': 'SOIM', '887:262': 'FLOK', '812:337': '', '737:337': '' }, changes: [] });
    const other = nextChanges(base, found(T2, [tile('962:337', 'NSK')], 88));
    assert.deepEqual([other.kid, other.changes], [88, []]);
    assert.equal(nextChanges(null, null), null);
});

test('a take from nobody, a take from another alliance and an abandon are changes between the two scans, in reading order', () => {
    const next = nextChanges(base, found(T2, [tile('962:337'), tile('887:262', 'NSK'), tile('812:337', 'SOIM'), tile('737:337')]));
    // the map's reading order: the rows from the north (y 337 before y 262), each from the west
    assert.deepEqual(next.changes.map((c) => [c.id, c.kind, c.tag, c.from, c.at, c.since]), [
        ['812:337', 'take', 'SOIM', null, T2, T1],
        ['962:337', 'abandon', 'SOIM', null, T2, T1],
        ['887:262', 'take', 'NSK', 'FLOK', T2, T1],
    ]);
    assert.equal(next.scanAt, T2);
    assert.deepEqual(next.tags, { '962:337': '', '887:262': 'NSK', '812:337': 'SOIM', '737:337': '' });
});

test('the same or an older scan, an unknown scan and an unchanged map change nothing', () => {
    const moved = [tile('962:337'), tile('887:262', 'FLOK')];
    assert.equal(nextChanges(base, found(T1, moved)), base);
    assert.equal(nextChanges(base, found(T1 - 1, moved)), base);
    assert.equal(nextChanges(base, found(null, moved)), base);
    const same = nextChanges(base, found(T2, [tile('962:337', 'SOIM')]));
    assert.deepEqual([same.changes, same.scanAt], [[], T2]); // a newer scan with no change still moves the snapshot on
});

test('a tile the read does not list keeps its holder, so its return is no change', () => {
    const partial = nextChanges(base, found(T2, [tile('812:337')]));
    assert.equal(partial.tags['962:337'], 'SOIM');
    const back = nextChanges(partial, found(T2 + 1, [tile('962:337', 'SOIM')]));
    assert.deepEqual(back.changes, []);
});

test('only the newest 10 changes are kept, newest first', () => {
    let doc = base;
    for (let i = 1; i <= 12; i += 1) doc = nextChanges(doc, found(T1 + i * 3_600_000, [tile('962:337', i % 2 ? '' : 'SOIM')]));
    assert.equal(doc.changes.length, KEEP_CHANGES);
    assert.deepEqual(doc.changes.map((c) => c.at), Array.from({ length: KEEP_CHANGES }, (_, i) => T1 + (12 - i) * 3_600_000));
});

test('recordChanges writes the document only where it changed', async () => {
    const env = makeEnv();
    await recordChanges(env, found(T1, [tile('962:337', 'SOIM')]));
    await recordChanges(env, found(T2, [tile('962:337')]));
    await recordChanges(env, null);
    const answer = await call(env, '/api/territory/changes', { password: null });
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body.changes, [{ id: '962:337', kind: 'abandon', tag: 'SOIM', from: null, at: T2, since: T1 }]);
});

let env;
beforeEach(() => {
    env = makeEnv();
});

test('two reads of the home map are found through the one route that reads it, with no request of their own', async () => {
    const row = (x, y, tag, scanAt) => ({ name: 'x', level: 1, x, y, state: 'occupied', alliance: tag ? { id: 1, tag, name: 'N', server: 127 } : null });
    const map = (scanAt, rows) => ({ server: 127, scanned_at: scanAt / 1000, age_sec: 60, bounds: { min: 1, max: 1000 }, layers: ['cities', 'thieves', 'mechs'], cities: [], alliances: [], thieves: [], mechs: rows });
    const maps = { 127: map(T1, [row(962, 337, 'SoIM'), row(887, 262, 'FLOK')]) };
    const api = mapApi({ maps });
    const read = (now) => handle(new Request('https://hub.test/api/territory/map'), env, '/map', now);
    assert.equal((await read(new Date(T1 + 120_000))).status, 200);
    assert.deepEqual((await call(env, '/api/territory/changes', { password: null })).body, { changes: [] });
    maps[127] = map(T2, [row(962, 337, undefined), row(887, 262, 'NSK')]);
    assert.equal((await read(new Date(T2 + 120_000))).status, 200);
    const changes = (await call(env, '/api/territory/changes', { password: null })).body.changes;
    assert.deepEqual(changes.map((c) => [c.id, c.kind, c.tag, c.from, c.at, c.since]), [
        ['962:337', 'abandon', 'SOIM', null, T2, T1],
        ['887:262', 'take', 'NSK', 'FLOK', T2, T1],
    ]);
    assert.equal(api.calls.length, 2, 'one request of the tracker per read, none for the changes');
});
