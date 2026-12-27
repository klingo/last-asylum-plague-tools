import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { putDoc } from '../../src/db.js';
import { ACTION, ADMIN, VIEW, call, isolate, makeEnv, mapApi } from '../helpers.js';

isolate();

const NOW = Date.now();
const HOUR = 3_600_000;
/** A thief of the map's `thieves` list (the shape the docs' field names suggest). */
const row = (owner, goneInHours, tag = 'AP3X', power = 31_500_000) => ({
    x: 364,
    y: 376,
    level: 75,
    power,
    leaves_at: (NOW + goneInHours * HOUR) / 1000,
    protected_until: (NOW + (goneInHours - 3) * HOUR) / 1000,
    found_by: { name: owner, alliance_tag: tag },
});
const mapOf = (server, thieves) => ({ server, scanned_at: NOW / 1000 - 300, age_sec: 300, bounds: { min: 1, max: 1000 }, layers: ['thieves'], thieves });

/** The Plunder Watch's stored profile, as its refresh keeps it. */
const profile = (env, me) => putDoc(env.DB, 'plunder', 'state', { me: { nick: 'Klingo', abbr: 'SoIM', kid: 127, x: 500, y: 400, ...me }, targets: {} });

let env;
beforeEach(() => {
    env = makeEnv();
});

test('every route needs the view password, and only GET /list exists', async () => {
    mapApi({ maps: { 127: mapOf(127, []) } });
    for (const [password, status] of [[null, 401], [VIEW, 200], [ACTION, 200], [ADMIN, 200]]) assert.equal((await call(env, '/api/thieves/list', { password })).status, status);
    assert.equal((await call(env, '/api/thieves/other')).status, 404);
    assert.equal((await call(env, '/api/thieves/list', { method: 'POST' })).status, 404);
});

test('the server is the home server of the profile, never one the request names: a ?kid= is ignored', async () => {
    const api = mapApi({ maps: { 88: mapOf(88, [row('A', 1)]), 99: mapOf(99, []) } });
    await profile(env, { kid: 88 });
    const answer = await call(env, '/api/thieves/list?kid=99');
    assert.equal(answer.body.kid, 88);
    assert.deepEqual(api.calls.map((c) => c.path), ['/v1/map/88?layers=cities,thieves,mechs,royal_city']);
});

test('before the profile has been read the home server is SERVER, and none at all is a configuration error', async () => {
    const api = mapApi({ maps: { 127: mapOf(127, [row('A', 1)]) } });
    const answer = await call(env, '/api/thieves/list');
    assert.deepEqual([answer.status, answer.body.kid, answer.body.me], [200, 127, null]);
    assert.deepEqual(api.calls.map((c) => c.path), ['/v1/map/127?layers=cities,thieves,mechs,royal_city']);
    const none = await call(makeEnv({ SERVER: undefined }), '/api/thieves/list');
    assert.deepEqual([none.status, none.body], [500, { error: 'not_configured' }]);
});

test("the thieves of the home server, the one that disappears first on top, from one request of the key", async () => {
    const api = mapApi({ maps: { 127: mapOf(127, [row('B', 2), row('A', 0.5), row('Gone', -1)]) } });
    const answer = await call(env, '/api/thieves/list');
    assert.equal(answer.status, 200);
    assert.equal(answer.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(answer.body.thieves.map((t) => t.owner), ['A', 'B']);
    assert.equal(answer.body.total, 3);
    assert.equal(answer.body.me, null); // the Plunder Watch has no base yet
    assert.deepEqual(api.calls.map((c) => [c.method, c.path, c.key]), [['GET', '/v1/map/127?layers=cities,thieves,mechs,royal_city', 'lap_test']]);
});

test("the answer is kept like the caravans': a second look reuses it, and the alliance is always the latest", async () => {
    const api = mapApi({ maps: { 127: mapOf(127, [row('A', 1)]) } });
    await call(env, '/api/thieves/list');
    await profile(env, { abbr: 'NEW1' });
    const again = await call(env, '/api/thieves/list', { password: ACTION });
    assert.equal(api.calls.length, 1);
    assert.deepEqual(again.body.me, { tag: 'NEW1' });
    assert.deepEqual((await call(env, '/api/thieves/list', { password: VIEW })).body.me, { tag: 'NEW1' }); // the view password sees no more of the base than the action password does
});

test('our alliance is the tag of the refreshed profile, never a setting: a move to another alliance follows it', async () => {
    mapApi({ maps: { 127: mapOf(127, [row('A', 1, 'NEW1')]) } });
    await profile(env, { abbr: 'NEW1' });
    assert.equal((await call(env, '/api/thieves/list')).body.me.tag, 'NEW1');
    await profile(env, { abbr: null });
    assert.equal((await call(env, '/api/thieves/list')).body.me.tag, ''); // no alliance: nobody is our own
});

test('a base without a place is none, and a server the tracker does not know is a 404', async () => {
    mapApi({});
    const unknown = await call(env, '/api/thieves/list');
    assert.deepEqual([unknown.status, unknown.body], [404, { error: 'unknown_server' }]);
    const other = makeEnv(); // a failed read holds the view's lease for a while: a database of its own
    mapApi({ maps: { 127: mapOf(127, []) } });
    await profile(other, { x: null, y: null });
    assert.equal((await call(other, '/api/thieves/list')).body.me, null);
});

test('a map without a thieves list, or with rows that cannot be read, is a changed format', async () => {
    mapApi({ maps: { 127: { server: 127, scanned_at: NOW / 1000, age_sec: 0, cities: [] } } });
    const missing = await call(env, '/api/thieves/list');
    assert.deepEqual([missing.status, missing.body], [502, { error: 'upstream_changed' }]);
    mapApi({ maps: { 127: mapOf(127, [{ camp: 1 }]) } });
    assert.equal((await call(makeEnv(), '/api/thieves/list')).status, 502);
});

test("our own server's map is read once for the thieves and the visitors together: both pages show the same scan, whichever asks first", async () => {
    const both = { ...mapOf(127, [row('A', 1)]), layers: ['cities', 'thieves'], cities: [{ player_id: 5, name: 'Guest', x: 500, y: 500, power: 5000, alliance_tag: '', home_server: 108, shielded: false }], alliances: [] };
    const api = mapApi({ maps: { 127: both } });
    const thieves = await call(env, '/api/thieves/list', { password: ACTION });
    const visitors = await call(env, '/api/caravans/foreigners?kid=127', { password: null });
    assert.deepEqual([thieves.body.thieves.length, visitors.body.players.length], [1, 1]);
    assert.deepEqual(api.calls.map((c) => c.path), ['/v1/map/127?layers=cities,thieves,mechs,royal_city']);
    assert.equal(visitors.body.scanAt, thieves.body.scanAt);
});

test('the view password gets no place or owner of a thief that is reserved or only just fair game; the action and admin passwords get all', async () => {
    mapApi({ maps: { 127: mapOf(127, [row('Old', 2), row('Fresh', 2.9), row('Reserved', 3.5)]) } });
    const view = await call(env, '/api/thieves/list', { password: VIEW });
    assert.equal(view.body.revealAfterMs, 15 * 60_000);
    assert.deepEqual(view.body.thieves.map((t) => [t.hidden ?? false, t.owner]), [[false, 'Old'], [true, undefined], [true, undefined]]);
    for (const thief of view.body.thieves.slice(1)) assert.deepEqual(Object.keys(thief).sort(), ['fairAt', 'goneAt', 'hidden', 'id', 'level', 'power']);
    assert.ok(!/"(Fresh|Reserved)"/.test(JSON.stringify(view.body)), 'no owner of a hidden thief anywhere in the answer');
    for (const password of [ACTION, ADMIN]) {
        const { body } = await call(env, '/api/thieves/list', { password }); // the same kept view
        assert.deepEqual(body.thieves.map((t) => [t.owner, t.x]), [['Old', 364], ['Fresh', 364], ['Reserved', 364]]);
        assert.equal(body.revealAfterMs, undefined);
        assert.deepEqual(body.thieves.map((t) => t.id), view.body.thieves.map((t) => t.id)); // the same thief has the same id once it shows
    }
});

test('a thief of a player without an alliance is fair game after five minutes, and the view password sees it 15 minutes later', async () => {
    // gone in 3 h 45 min / 3 h 30 min: 15 and 30 minutes old
    mapApi({ maps: { 127: mapOf(127, [row('Young', 3.75, ''), row('Older', 3.5, ''), row('Allied', 3.5)]) } });
    const view = await call(env, '/api/thieves/list', { password: VIEW });
    const byGone = view.body.thieves; // soonest to go first: Allied and Older share a time, then Young
    assert.deepEqual(byGone.map((t) => [t.owner ?? null, t.hidden ?? false]), [[null, true], ['Older', false], [null, true]]);
    assert.deepEqual(byGone.map((t) => Math.round((t.goneAt - t.fairAt) / 60_000)), [180, 235, 235]);
    assert.equal(view.body.noAllianceReservedMs, 5 * 60_000);
});
