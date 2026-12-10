import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { putDoc } from '../../src/db.js';
import { ACTION, VIEW, call, isolate, makeEnv } from '../helpers.js';

isolate();

const NOW = Date.now();
const HOUR = 3_600_000;
const row = (owner, goneInHours, tag = 'AP3X', power = 31_500_000) => [364, 376, 100215, NOW + goneInHours * HOUR, NOW + (goneInHours - 3.9) * HOUR, owner, tag, power];
const mapOf = (kid, thieves) => ({ kid, cities: [[1, 'Anna']], thieves, server_ms: NOW, stats: { last_updated_at: NOW / 1000 - 300 } });

/** A tracker that answers `/api/map` from `maps` (kid > a body); `calls` records every request. */
function tracker(maps) {
    const w = { calls: [] };
    globalThis.fetch = async (url) => {
        w.calls.push(String(url));
        const kid = new URL(url).searchParams.get('kid');
        return new Response(JSON.stringify(maps[kid] ?? { kid: Number(kid), cities: [], thieves: [], server_ms: NOW, stats: { last_updated_at: 0 } }), { status: 200 });
    };
    return w;
}

/** The Plunder Watch's stored profile, as its refresh keeps it. */
const profile = (env, me) => putDoc(env.DB, 'plunder', 'state', { me: { nick: 'Klingo', abbr: 'SoIM', kid: 127, x: 500, y: 400, ...me }, targets: {} });

let env;
beforeEach(() => {
    env = makeEnv();
});

test('every route needs the action password, and only GET /list exists', async () => {
    tracker({ 127: mapOf(127, []) });
    for (const [password, status] of [[null, 401], [VIEW, 403], [ACTION, 200]]) assert.equal((await call(env, '/api/thieves/list', { password })).status, status);
    assert.equal((await call(env, '/api/thieves/other')).status, 404);
    assert.equal((await call(env, '/api/thieves/list', { method: 'POST' })).status, 404);
});

test("the server is the home server of the profile, never one the request names: a ?kid= is ignored", async () => {
    const w = tracker({ 88: mapOf(88, [row('A', 1)]), 99: mapOf(99, []) });
    await profile(env, { kid: 88 });
    const answer = await call(env, '/api/thieves/list?kid=99');
    assert.equal(answer.body.kid, 88);
    assert.deepEqual(w.calls, ['https://lastasylumtracker.com/api/map?kid=88']);
});

test('before the profile has been read the home server is SERVER, and none at all is a configuration error', async () => {
    const w = tracker({ 127: mapOf(127, [row('A', 1)]) });
    const answer = await call(env, '/api/thieves/list');
    assert.deepEqual([answer.status, answer.body.kid, answer.body.me], [200, 127, null]);
    assert.deepEqual(w.calls, ['https://lastasylumtracker.com/api/map?kid=127']);
    const none = await call(makeEnv({ SERVER: undefined }), '/api/thieves/list');
    assert.deepEqual([none.status, none.body], [500, { error: 'not_configured' }]);
});

test("the thieves of the home server, the one that disappears first on top, from one request to the tracker's map", async () => {
    const w = tracker({ 127: mapOf(127, [row('B', 2), row('A', 0.5), row('Gone', -1)]) });
    const answer = await call(env, '/api/thieves/list');
    assert.equal(answer.status, 200);
    assert.equal(answer.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(answer.body.thieves.map((t) => t.owner), ['A', 'B']);
    assert.equal(answer.body.total, 3);
    assert.equal(answer.body.me, null); // the Plunder Watch has no base yet
    assert.deepEqual(w.calls, ['https://lastasylumtracker.com/api/map?kid=127']);
});

test("the answer is kept like the caravans': a second look reuses it, and the base is always the latest", async () => {
    const w = tracker({ 127: mapOf(127, [row('A', 1)]) });
    await call(env, '/api/thieves/list');
    await profile(env, { power: 1 });
    const again = await call(env, '/api/thieves/list');
    assert.equal(w.calls.length, 1);
    assert.deepEqual(again.body.me, { nick: 'Klingo', tag: 'SoIM', kid: 127, x: 500, y: 400 }); // only what the page needs of the base
});

test('our alliance is the tag of the refreshed profile, never a setting: a move to another alliance follows it', async () => {
    tracker({ 127: mapOf(127, [row('A', 1, 'NEW1')]) });
    await profile(env, { abbr: 'NEW1' });
    assert.equal((await call(env, '/api/thieves/list')).body.me.tag, 'NEW1');
    await profile(env, { abbr: null });
    assert.equal((await call(env, '/api/thieves/list')).body.me.tag, ''); // no alliance: nobody is our own
});

test('a base without a place is none, and a server the tracker does not know is a 404', async () => {
    tracker({});
    const unknown = await call(env, '/api/thieves/list');
    assert.deepEqual([unknown.status, unknown.body], [404, { error: 'unknown_server' }]);
    tracker({ 127: mapOf(127, []) });
    await profile(env, { x: null, y: null });
    assert.equal((await call(env, '/api/thieves/list')).body.me, null);
});

test('a map without a thieves list is a changed format', async () => {
    tracker({ 127: { kid: 127, cities: [[1, 'Anna']], server_ms: NOW } });
    const answer = await call(env, '/api/thieves/list');
    assert.deepEqual([answer.status, answer.body], [502, { error: 'upstream_changed' }]);
});
