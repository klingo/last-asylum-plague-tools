import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { REFRESH_MIN_AGE_MS } from '../src/caravans.js';
import worker from '../src/index.js';
import { STATUS_CACHE_SECONDS } from '../src/update.js';

const realFetch = globalThis.fetch;
const realCaches = globalThis.caches;
afterEach(() => {
    globalThis.fetch = realFetch;
    if (realCaches === undefined) delete globalThis.caches;
    else globalThis.caches = realCaches;
});

const quiet = () => {
    const { log, warn, error } = console;
    console.log = console.warn = console.error = () => {};
    return () => Object.assign(console, { log, warn, error });
};

const NOW = Date.now();
const row = (name, quality, plundered, arrivesInMinutes) => [
    `id-${name}`, 1, quality, plundered, `uid-${name}`, name, 'STBF', 104, 576, 855, 296, NOW - 360_000, NOW + arrivesInMinutes * 60_000, NOW,
];

/**
 * A tracker that answers `/api/map` from `maps` and `/api/map/update/status` from `statuses` (kid > a body, `'down'` for
 * no answer, or `{ status, text }` to send as it is). `calls` records every request (url, headers, method).
 */
function tracker(maps, statuses = {}) {
    const w = { calls: [] };
    globalThis.fetch = async (url, init = {}) => {
        w.calls.push({ url: String(url), headers: init.headers, method: init.method ?? 'GET' });
        const { pathname, searchParams } = new URL(url);
        const kid = searchParams.get('kid');
        const answer = (pathname === '/api/map/update/status' ? statuses : maps)[kid];
        if (answer === 'down') throw new Error('network down');
        if (answer?.text !== undefined) return new Response(answer.text, { status: answer.status ?? 200 });
        return new Response(JSON.stringify(answer ?? emptyMap(Number(kid))), { status: 200 });
    };
    return w;
}

const emptyMap = (kid) => ({ kid, cities: [], escorts: [], server_ms: Date.now(), stats: { last_updated_at: 0 } });
const mapOf = (kid, escorts) => ({
    kid,
    cities: [[1, 'Anna', 5, 30, 0, 100, 100, 0, 1, 0, 0, kid]],
    escorts,
    server_ms: NOW,
    stats: { last_updated_at: NOW / 1000 - 360 },
});

const env = { ASSETS: { fetch: async () => new Response('the page') }, SERVER: '127' };
const call = (path, { method = 'GET' } = {}) => worker.fetch(new Request(`https://finder.test${path}`, { method }), env);

test('/api/config hands the pages our own server from wrangler.toml, and says so when it is not a server number', async () => {
    assert.deepEqual(await (await call('/api/config')).json(), { homeServer: 127 });
    for (const SERVER of [undefined, '', 'abc', '0', '10000']) {
        const response = await worker.fetch(new Request('https://finder.test/api/config'), { ...env, SERVER });
        assert.equal(response.status, 500, String(SERVER));
        assert.deepEqual(await response.json(), { error: 'not_configured' });
    }
});

test('the page and the API need no token or password', async () => {
    assert.equal(await (await call('/')).text(), 'the page');
    assert.equal((await call('/api/update?kid=abc')).status, 400); // the route answers, no login in front of it
    assert.equal((await call('/api/ping')).status, 404); // the old login's check of the token is gone
});

test('an unknown route is not found, and only GET reads the caravans', async () => {
    assert.equal((await call('/api/other')).status, 404);
    assert.equal((await call('/api/caravans?kid=127', { method: 'POST' })).status, 404);
});

test('a bad server number is refused before the tracker is asked', async () => {
    const w = tracker({});
    for (const query of ['', '?kid=', '?kid=abc', '?kid=0', '?kid=99999', '?kid=1.5', '?kid=127%26x']) {
        const response = await call(`/api/caravans${query}`);
        assert.equal(response.status, 400, query);
        assert.deepEqual(await response.json(), { error: 'bad_kid' });
    }
    assert.equal(w.calls.length, 0);
});

test('the caravans of a server: top quality, not plundered, still on the way, soonest first', async () => {
    const restore = quiet();
    const w = tracker({
        127: mapOf(127, [row('B', 6, 0, 20), row('A', 6, 0, 5), row('Hit', 6, 1, 3), row('Gold', 5, 0, 4), row('Gone', 6, 0, -3)]),
    });
    const response = await call('/api/caravans?kid=127');
    restore();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const body = await response.json();
    assert.deepEqual(body.caravans.map((c) => c.nick), ['A', 'B']);
    assert.equal(body.total, 5);
    assert.equal(body.kid, 127);
    assert.equal(body.known, true);
    assert.equal(body.serverMs, NOW);
    assert.equal(body.scanAt, Math.round(NOW - 360_000));
    // one request, to the tracker's map (no fresh=1) with a client name of our own
    assert.equal(w.calls.length, 1);
    assert.equal(w.calls[0].url, 'https://lastasylumtracker.com/api/map?kid=127');
    assert.equal(w.calls[0].headers['User-Agent'], 'caravan-finder/1.0');
    assert.equal(w.calls[0].headers['X-API-Key'], undefined);
});

test('a server the tracker does not know is told so, not as an empty list', async () => {
    const restore = quiet();
    tracker({});
    const response = await call('/api/caravans?kid=4242');
    restore();
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'unknown_server' });
});

test('a tracker that fails, answers with text or changed its format is a 502 with its own reason', async () => {
    const restore = quiet();
    tracker({ 1: 'down', 2: { text: 'error code: 502', status: 502 }, 3: { text: '{"detail":"x"}', status: 422 }, 4: { text: '{"kid":4}' } });
    const reasons = [];
    for (const kid of [1, 2, 3, 4]) {
        const response = await call(`/api/caravans?kid=${kid}`);
        reasons.push([response.status, (await response.json()).error]);
    }
    restore();
    assert.deepEqual(reasons, [
        [502, 'upstream_failed'],
        [502, 'upstream_failed'],
        [502, 'upstream_failed'],
        [502, 'upstream_changed'],
    ]);
});

/** A stand-in for Cloudflare's cache: what was put, by URL, and no expiry (the tests only look at whether it is asked). */
function fakeCache() {
    const store = new Map();
    globalThis.caches = {
        default: {
            async match(request) {
                const hit = store.get(request.url);
                return hit ? hit.clone() : undefined;
            },
            async put(request, response) {
                store.set(request.url, response);
            },
        },
    };
    return store;
}

test('a server\'s answer is reused for a minute: the tracker is asked once', async () => {
    const restore = quiet();
    const store = fakeCache();
    const w = tracker({ 127: mapOf(127, [row('A', 6, 0, 5)]), 128: mapOf(128, [row('B', 6, 0, 5)]) });
    const first = await (await call('/api/caravans?kid=127')).json();
    const second = await (await call('/api/caravans?kid=127')).json();
    const other = await (await call('/api/caravans?kid=128')).json();
    restore();
    assert.deepEqual(second, first);
    assert.equal(other.caravans[0].nick, 'B');
    assert.equal(w.calls.length, 2); // 127 once, 128 once
    assert.equal(store.size, 2);
    const stored = [...store.values()][0];
    assert.equal(stored.headers.get('Cache-Control'), 'max-age=60');
});

test('a failure is not cached, so the next try asks the tracker again', async () => {
    const restore = quiet();
    const store = fakeCache();
    const w = tracker({ 1: 'down' });
    await call('/api/caravans?kid=1');
    await call('/api/caravans?kid=1');
    restore();
    assert.equal(w.calls.length, 2);
    assert.equal(store.size, 0);
});

/** The tracker's answer for the status of a map update (what its own page reads). */
const statusOf = (extra = {}) => ({
    sid: 99,
    kid: 99,
    updates_paused: false,
    game_outage: false,
    crawl_running: false,
    update_available: true,
    cooldown_remaining_sec: 0,
    cooldown_total_sec: 1800,
    ip_cooldown_remaining_sec: 114,
    ip_cooldown_total_sec: 1800,
    job: null,
    queue_position: null,
    queue_length: 2,
    request_token: 't_caravanfinder',
    ok: true,
    ...extra,
});

test('the update status of a server is read from the tracker and trimmed to what the page needs', async () => {
    const w = tracker({}, { 99: statusOf({ cooldown_remaining_sec: 316, ip_cooldown_remaining_sec: 282 }) });
    const response = await call('/api/update?kid=99');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    // the IP cooldown is the Worker's, not the user's: only the server's cooldown is passed on
    assert.deepEqual(await response.json(), {
        kid: 99,
        paused: false,
        outage: false,
        job: null,
        queuePosition: null,
        queueLength: 2,
        cooldownSec: 316,
        cooldownTotalSec: 1800,
    });
    assert.equal(w.calls.length, 1);
    assert.equal(w.calls[0].url, 'https://lastasylumtracker.com/api/map/update/status?kid=99&token=t_caravanfinder');
});

test('a running or waiting job comes through with its progress and place in the queue', async () => {
    tracker(
        {},
        {
            1: statusOf({ job: { status: 'running', progress_pct: 41.6, job_id: 7 } }),
            2: statusOf({ job: { status: 'queued', progress_pct: null }, queue_position: 2, queue_length: 3 }),
        },
    );
    const running = await (await call('/api/update?kid=1')).json();
    assert.deepEqual(running.job, { status: 'running', progressPct: 42 });
    const queued = await (await call('/api/update?kid=2')).json();
    assert.deepEqual([queued.job, queued.queuePosition, queued.queueLength], [{ status: 'queued', progressPct: 0 }, 2, 3]);
});

test('the update status needs a valid server number and answers failures like the caravans do', async () => {
    const restore = quiet();
    const w = tracker({}, { 1: 'down', 2: { text: 'error code: 502', status: 502 }, 3: { text: '{"kid":3}' } });
    assert.equal((await call('/api/update?kid=abc')).status, 400);
    assert.equal((await call('/api/update')).status, 400);
    assert.equal(w.calls.length, 0);
    const reasons = [];
    for (const kid of [1, 2, 3]) {
        const response = await call(`/api/update?kid=${kid}`);
        reasons.push([response.status, (await response.json()).error]);
    }
    restore();
    assert.deepEqual(reasons, [
        [502, 'upstream_failed'],
        [502, 'upstream_failed'],
        [502, 'upstream_changed'],
    ]);
});

test('the Worker only ever reads from the tracker: no POST, whatever the page asks', async () => {
    const restore = quiet();
    const w = tracker({ 127: mapOf(127, [row('A', 6, 0, 5)]) }, { 127: statusOf() });
    await call('/api/caravans?kid=127');
    await call('/api/caravans?kid=127&nocache=1');
    await call('/api/update?kid=127');
    // a POST of the page to our own routes is not passed on either
    assert.equal((await call('/api/update?kid=127', { method: 'POST' })).status, 404);
    assert.equal((await call('/api/map/update?kid=127', { method: 'POST' })).status, 404);
    restore();
    assert.ok(w.calls.length >= 3);
    assert.ok(w.calls.every((c) => c.method === 'GET'), 'every request to the tracker is a GET');
    assert.ok(w.calls.every((c) => !c.url.includes('/api/map/update?')), 'the update itself is never asked for');
});

/** Makes the cached answers look `ms` older: what the time does to them. */
async function ageCache(store, ms) {
    for (const [url, response] of store) {
        const body = await response.clone().json();
        store.set(url, new Response(JSON.stringify({ ...body, fetchedAt: body.fetchedAt - ms }), { headers: response.headers }));
    }
}

test('nocache=1 asks the tracker again and replaces the cache, but only when the cached answer is old enough', async () => {
    const restore = quiet();
    const store = fakeCache();
    const maps = { 127: mapOf(127, [row('Old', 6, 0, 5)]) };
    const w = tracker(maps);
    const first = await (await call('/api/caravans?kid=127')).json();
    maps[127] = mapOf(127, [row('New', 6, 0, 7)]); // the tracker's map was updated meanwhile
    const cached = await (await call('/api/caravans?kid=127')).json();
    const tooSoon = await (await call('/api/caravans?kid=127&nocache=1')).json(); // the answer is seconds old: it stays
    assert.equal(w.calls.length, 1);
    await ageCache(store, REFRESH_MIN_AGE_MS + 1000);
    const fresh = await (await call('/api/caravans?kid=127&nocache=1')).json();
    const after = await (await call('/api/caravans?kid=127')).json();
    restore();
    assert.equal(first.caravans[0].nick, 'Old');
    assert.equal(cached.caravans[0].nick, 'Old'); // reused within the minute
    assert.equal(tooSoon.caravans[0].nick, 'Old'); // nobody can make the Worker ask more often than REFRESH_MIN_AGE_MS
    assert.equal(fresh.caravans[0].nick, 'New');
    assert.equal(after.caravans[0].nick, 'New'); // and the new answer is what the cache holds now
    assert.equal(w.calls.length, 2);
    assert.equal(store.size, 1);
    assert.equal(REFRESH_MIN_AGE_MS, 10_000);
});

test('the status of a map update is reused for a few seconds, and a failure is not kept', async () => {
    const restore = quiet();
    const store = fakeCache();
    const w = tracker({}, { 99: statusOf({ cooldown_remaining_sec: 316 }), 98: 'down' });
    const first = await (await call('/api/update?kid=99')).json();
    const second = await (await call('/api/update?kid=99')).json();
    assert.deepEqual(second, first);
    assert.equal(w.calls.length, 1); // the tracker was asked once
    assert.equal([...store.values()][0].headers.get('Cache-Control'), `max-age=${STATUS_CACHE_SECONDS}`);
    await call('/api/update?kid=98');
    await call('/api/update?kid=98');
    restore();
    assert.equal(w.calls.length, 3); // a failure is asked for again
    assert.equal(store.size, 1);
});

test('the status and the caravans of a server are cached apart and never answer for each other', async () => {
    const restore = quiet();
    fakeCache();
    const w = tracker({ 127: mapOf(127, [row('A', 6, 0, 5)]) }, { 127: statusOf({ kid: 127 }) });
    const status = await (await call('/api/update?kid=127')).json();
    const caravans = await (await call('/api/caravans?kid=127')).json();
    restore();
    assert.equal(status.caravans, undefined);
    assert.equal(caravans.cooldownSec, undefined);
    assert.equal(w.calls.length, 2);
});

/** A row of the map's `cities`: id, name, power, level, alliance id, x, y, skin, ?, ?, ?, home server. */
const cityRow = (uid, nick, home, power = 1_000_000, x = 500, y = 500) => [uid, nick, power, 30, 0, x, y, 0, 0, 0, 0, home];
const citiesMap = (kid, cities) => ({ kid, cities, alliances: [], escorts: [], server_ms: NOW, stats: { last_updated_at: NOW / 1000 - 360 } });

test('the foreigners of a server: the players on its map who are from another server', async () => {
    const restore = quiet();
    const w = tracker({ 127: citiesMap(127, [cityRow(1, 'Own', 127), cityRow(2, 'Visitor', 108, 70_000_000, 543, 201)]) });
    const response = await call('/api/foreigners?kid=127');
    restore();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const body = await response.json();
    assert.deepEqual(body.players, [{ id: '2', nick: 'Visitor', tag: '', home: 108, power: 70_000_000, x: 543, y: 201, shielded: false }]);
    assert.equal(body.kid, 127);
    assert.equal(body.total, 2);
    assert.deepEqual([body.hives, body.hiveRule], [[], { size: 40, min: 15, share: 40, nextShare: 20, big: 30 }]); // two players are no hive
    assert.equal(w.calls.length, 1);
    assert.equal(w.calls[0].url, 'https://lastasylumtracker.com/api/map?kid=127');
});

test('the foreigners need a valid server, and an unknown server or a broken tracker is told as for the caravans', async () => {
    const restore = quiet();
    const w = tracker({ 1: 'down', 2: { text: '{"kid":2}' } });
    assert.equal((await call('/api/foreigners?kid=abc')).status, 400);
    assert.equal(w.calls.length, 0);
    const unknown = await call('/api/foreigners?kid=4242');
    assert.deepEqual([unknown.status, (await unknown.json()).error], [404, 'unknown_server']);
    const down = await call('/api/foreigners?kid=1');
    assert.deepEqual([down.status, (await down.json()).error], [502, 'upstream_failed']);
    const changed = await call('/api/foreigners?kid=2');
    assert.deepEqual([changed.status, (await changed.json()).error], [502, 'upstream_changed']);
    restore();
});

test('the two views of a server are cached apart, and the foreigners keep to the same limits', async () => {
    const restore = quiet();
    const store = fakeCache();
    const maps = { 127: { ...citiesMap(127, [cityRow(1, 'Own', 127), cityRow(2, 'Old', 108)]), escorts: [row('A', 6, 0, 5)] } };
    const w = tracker(maps);
    const caravans = await (await call('/api/caravans?kid=127')).json();
    const first = await (await call('/api/foreigners?kid=127')).json();
    assert.equal(caravans.players, undefined);
    assert.equal(first.caravans, undefined);
    assert.equal(w.calls.length, 2); // one look at the tracker for each view
    assert.equal(store.size, 2);
    await call('/api/foreigners?kid=127');
    assert.equal(w.calls.length, 2); // reused within the minute
    maps[127] = { ...citiesMap(127, [cityRow(1, 'Own', 127), cityRow(3, 'New', 121)]), escorts: [] };
    const tooSoon = await (await call('/api/foreigners?kid=127&nocache=1')).json();
    assert.equal(tooSoon.players[0].nick, 'Old'); // the answer is seconds old: it stays
    await ageCache(store, REFRESH_MIN_AGE_MS + 1000);
    const fresh = await (await call('/api/foreigners?kid=127&nocache=1')).json();
    restore();
    assert.equal(fresh.players[0].nick, 'New');
    assert.equal(w.calls.length, 3);
});
