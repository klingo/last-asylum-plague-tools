import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import worker, { listOf, refreshAll } from '../src/index.js';
import { MAX_PLAYERS, REFRESH_COOLDOWN } from '../src/state.js';
import { arenaAnswer, arenaHero, profileOf } from './helpers.js';

const NOON = new Date('2026-12-06T12:00:00Z');
const minutes = (date, n) => new Date(date.getTime() + n * 60_000);
const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

/** An in-memory stand-in for the KV namespace. */
function fakeKv() {
    const store = new Map();
    return {
        store,
        async get(key) {
            return store.has(key) ? JSON.parse(store.get(key)) : null;
        },
        async put(key, value) {
            store.set(key, value);
        },
    };
}

/**
 * The tracker website as a stub: `players` maps uid > { nick, sid, power }; `status` uid > an error status for the arena route
 * (or 'text' for a plain-text body); `calls` records every request path, `fetchedAt` is what the arena routes report.
 */
function world(players = { 1: { nick: 'Me', sid: 127, power: 1000 }, 2: { nick: 'Anna', sid: 127, power: 2000 }, 3: { nick: 'Bob', sid: 127, power: 500 } }) {
    const w = { players, status: {}, calls: [], fetchedAt: Date.parse('2026-12-06T12:00:00Z') / 1000, namesakes: [] };
    globalThis.fetch = async (url) => {
        const { pathname, searchParams } = new URL(url);
        w.calls.push(pathname + (searchParams.get('q') ? `?q=${searchParams.get('q')}` : ''));
        const reply = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
        let match = pathname.match(/^\/api\/players\/(\d+)\/arena$/);
        if (match) {
            const uid = Number(match[1]);
            if (w.status[uid] === 'text') return reply(502, 'error code: 502');
            if (w.status[uid]) return reply(w.status[uid], { detail: 'x' });
            const p = w.players[uid];
            if (!p) return reply(404, { detail: 'not found' });
            return reply(200, arenaAnswer({ uid, teams: [[arenaHero(10007, { power: p.power })]], fetchedAt: w.fetchedAt }));
        }
        match = pathname.match(/^\/api\/players\/(\d+)$/);
        if (match) {
            const p = w.players[Number(match[1])];
            return p ? reply(200, profileOf(Number(match[1]), p.nick, { sid: p.sid })) : reply(404, { detail: 'not found' });
        }
        if (pathname === '/api/search') {
            const q = searchParams.get('q').toLowerCase();
            const rows = [...Object.entries(w.players).map(([uid, p]) => profileOf(Number(uid), p.nick, { sid: p.sid })), ...w.namesakes].filter((row) => row.nick.toLowerCase().includes(q));
            return reply(200, { query: q, kind: 'player', deep: 0, results: rows, unions: [] });
        }
        return reply(404, {});
    };
    return w;
}

const env = (extra = {}) => ({ STATE: fakeKv(), ACCESS_TOKEN: 'secret', SERVER: '127', ME: 'Me', ASSETS: { fetch: async () => new Response('asset') }, ...extra });

async function call(e, path, { method = 'GET', body, token = 'secret', now = NOON } = {}) {
    const real = Date;
    // the Worker reads the clock through new Date(): freeze it for the request
    globalThis.Date = class extends real {
        constructor(...args) {
            super(...(args.length ? args : [now.getTime()]));
        }
        static now() {
            return now.getTime();
        }
    };
    try {
        const request = new Request(`https://x.test${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
        const response = await worker.fetch(request, e);
        return { status: response.status, body: await response.json().catch(() => null) };
    } finally {
        globalThis.Date = real;
    }
}

test('every /api route needs the token; the page assets do not', async () => {
    world();
    const e = env();
    assert.equal((await call(e, '/api/list', { token: 'wrong' })).status, 401);
    assert.equal((await call(env({ ACCESS_TOKEN: undefined }), '/api/list', { token: '' })).status, 401);
    assert.equal(await (await worker.fetch(new Request('https://x.test/index.html'), e)).text(), 'asset');
});

test('a refresh finds the own player by name, reads everyone and keeps a snapshot per player', async () => {
    const w = world();
    const e = env();
    await call(e, '/api/players', { method: 'POST', body: { query: 'Anna' } });
    const result = await refreshAll(e, NOON);
    assert.deepEqual([result.ok, result.read, result.failed], [true, 2, 0]);
    const list = listOf(await e.STATE.get('state'), NOON);
    assert.equal(list.meUid, '1');
    assert.deepEqual(list.players.map((p) => [p.uid, p.name, p.isMe, p.latest.day]).sort(), [['1', 'Me', true, '2026-12-06'], ['2', 'Anna', false, '2026-12-06']]);
    assert.equal(list.players[0].latest.snap.teams[0].heroes[0].id, 10007);
    assert.deepEqual(list.names.gear[0], 'Heart of Wisdom');
    assert.ok(w.calls.includes('/api/players/1/arena'));
});

test('a second read on the same game day replaces the day, the next day adds one, and the change shows', async () => {
    const w = world();
    const e = env();
    await refreshAll(e, NOON);
    w.players[1].power = 1500;
    await refreshAll(e, minutes(NOON, 60));
    let list = listOf(await e.STATE.get('state'), minutes(NOON, 60));
    assert.equal(list.players[0].trend.length, 1);
    assert.equal(list.players[0].latest.snap.power, 1500);
    assert.equal(list.players[0].change1, null);
    w.fetchedAt += 86_400;
    w.players[1].power = 1800;
    await refreshAll(e, minutes(NOON, 24 * 60));
    list = listOf(await e.STATE.get('state'), NOON);
    assert.deepEqual(list.players[0].trend.map((d) => [d.day, d.power]), [['2026-12-06', 1500], ['2026-12-07', 1800]]);
    assert.equal(list.players[0].change1.power, 300);
});

test('a failed read keeps the old history, marks the player and recovers later', async () => {
    const w = world();
    const e = env();
    await call(e, '/api/players', { method: 'POST', body: { query: '2' } }).catch(() => null);
    await call(e, '/api/players', { method: 'POST', body: { query: 'Anna' } });
    await refreshAll(e, NOON);
    w.status[2] = 'text';
    const failed = await refreshAll(e, minutes(NOON, 30));
    assert.equal(failed.failed, 1);
    let anna = (await e.STATE.get('state')).players[2];
    assert.equal(anna.days.length, 1);
    assert.ok(anna.failed_at);
    delete w.status[2];
    await refreshAll(e, minutes(NOON, 60));
    anna = (await e.STATE.get('state')).players[2];
    assert.equal(anna.failed_at, null);
});

test('adding by name: only the exact name on the server counts', async () => {
    const w = world();
    w.namesakes.push(profileOf(99, 'Anna', { sid: 55 }));
    const e = env();
    const added = await call(e, '/api/players', { method: 'POST', body: { query: 'anna' } });
    assert.equal(added.status, 200);
    assert.deepEqual(added.body.players.map((p) => p.uid), ['2']);
    assert.equal(added.body.players[0].latest.snap.power, 2000);
    assert.equal((await call(e, '/api/players', { method: 'POST', body: { query: 'Ann' } })).status, 404); // part of a name
    assert.equal((await call(e, '/api/players', { method: 'POST', body: { query: 'Anna' } })).status, 409);
    assert.equal((await call(e, '/api/players', { method: 'POST', body: { query: 'x' } })).status, 400);
});

test('adding by id works for another server; an unknown id is 404, a broken lookup 502', async () => {
    const w = world();
    w.players[77] = { nick: 'Far', sid: 9, power: 10 };
    const e = env();
    assert.equal((await call(e, '/api/players', { method: 'POST', body: { query: '77777777' } })).status, 404);
    w.players[123456] = { nick: 'Six', sid: 3, power: 7 };
    const ok = await call(e, '/api/players', { method: 'POST', body: { query: '123456' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.players[0].sid, 3);
    globalThis.fetch = async () => new Response('error code: 502', { status: 502 });
    assert.equal((await call(e, '/api/players', { method: 'POST', body: { query: '555555' } })).status, 502);
});

test('the list is full at MAX_PLAYERS others', async () => {
    const players = Object.fromEntries(Array.from({ length: MAX_PLAYERS + 2 }, (_, i) => [100000 + i, { nick: `P${i}`, sid: 127, power: i }]));
    world(players);
    const e = env();
    for (let i = 0; i < MAX_PLAYERS; i++) assert.equal((await call(e, '/api/players', { method: 'POST', body: { query: String(100000 + i) } })).status, 200);
    assert.equal((await call(e, '/api/players', { method: 'POST', body: { query: String(100000 + MAX_PLAYERS) } })).status, 400);
});

test('a player with no arena team set is added and shown as empty', async () => {
    const w = world();
    const real = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        const response = await real(url, init);
        if (!String(url).endsWith('/2/arena')) return response;
        return new Response(JSON.stringify(arenaAnswer({ uid: 2, teams: [] })), { status: 200 });
    };
    const e = env();
    const added = await call(e, '/api/players', { method: 'POST', body: { query: 'Anna' } });
    assert.equal(added.status, 200);
    assert.deepEqual(added.body.players[0].latest.snap.teams, []);
    assert.equal(added.body.players[0].failed_at, null);
    assert.equal(w.calls.length > 0, true);
});

test('remove: a listed player goes, an unknown one is 404, the own player stays', async () => {
    world();
    const e = env();
    await call(e, '/api/players', { method: 'POST', body: { query: 'Anna' } });
    await refreshAll(e, NOON);
    assert.equal((await call(e, '/api/players/1', { method: 'DELETE' })).status, 400);
    assert.equal((await call(e, '/api/players/999999', { method: 'DELETE' })).status, 404);
    const removed = await call(e, '/api/players/2', { method: 'DELETE' });
    assert.deepEqual(removed.body.players.map((p) => p.uid), ['1']);
});

test('a manual refresh waits for the cooldown, then works', async () => {
    world();
    const e = env();
    assert.equal((await call(e, '/api/refresh', { method: 'POST' })).status, 200);
    const early = await call(e, '/api/refresh', { method: 'POST', now: minutes(NOON, 5) });
    assert.equal(early.status, 429);
    assert.equal(early.body.error, 'cooldown');
    assert.ok(early.body.nextRefreshAllowedAt);
    assert.equal((await call(e, '/api/refresh', { method: 'POST', now: new Date(NOON.getTime() + REFRESH_COOLDOWN + 1) })).status, 200);
});

test('a refresh with nobody to read changes nothing (no ME, no players)', async () => {
    world();
    const e = env({ ME: '' });
    assert.deepEqual(await refreshAll(e, NOON), { ok: false, error: 'no_players' });
    assert.equal(e.STATE.store.size, 0);
});

test('a player added or removed during a run is not lost', async () => {
    const w = world();
    const e = env();
    await refreshAll(e, NOON);
    const real = globalThis.fetch;
    let once = true;
    globalThis.fetch = async (url, init) => {
        if (once && String(url).endsWith('/1/arena')) {
            once = false;
            // someone adds Anna while the run is reading
            const state = await e.STATE.get('state');
            state.players[2] = { uid: '2', name: 'Anna', tag: null, avatar_url: null, sid: 127, addedAt: NOON.toISOString(), failed_at: null, days: [] };
            await e.STATE.put('state', JSON.stringify(state));
        }
        return real(url, init);
    };
    await refreshAll(e, minutes(NOON, 30));
    assert.deepEqual(Object.keys((await e.STATE.get('state')).players).sort(), ['1', '2']);
    assert.ok(w.calls.length > 0);
});

test('the cron entry runs a refresh', async () => {
    world();
    const e = env();
    const pending = [];
    await worker.scheduled({}, e, { waitUntil: (promise) => pending.push(promise) });
    await Promise.all(pending);
    assert.equal(Object.keys((await e.STATE.get('state')).players).length, 1);
});
