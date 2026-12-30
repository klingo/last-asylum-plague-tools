import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEEP_MS, claimLease, prune, readCache, readClocks, releaseLease, writeCache } from '../src/tracker/cache.js';
import { askApi, askSite, sendApi } from '../src/tracker/index.js';
import { DEFAULT_BUDGET, keyBudget, keysOf, openPool, pruneLog, readLog, watchKeyIndex } from '../src/tracker/keys.js';
import { isolate, makeEnv } from './helpers.js';

isolate();

const NOW = new Date('2026-12-08T12:00:00Z');
const later = (ms) => new Date(NOW.getTime() + ms);

/** A tracker that answers every path; `status[key]` makes that key fail, `remaining[key]` sets its header. */
function tracker({ status = {}, remaining = {} } = {}) {
    const calls = [];
    globalThis.fetch = async (url, init) => {
        const key = init.headers['X-API-Key'];
        calls.push({ url: String(url), key, agent: init.headers['User-Agent'] });
        if (String(url).includes('/down')) return new Response('error code: 502', { status: 502 });
        const headers = key in remaining ? { 'x-ratelimit-remaining': String(remaining[key]) } : {};
        return new Response(JSON.stringify({ n: calls.length }), { status: status[key] ?? 200, headers });
    };
    return calls;
}

test('the keys of the secret and their budgets: a list in their order, or one number for all', () => {
    assert.deepEqual(keysOf({ LAT_API_KEYS: ' lap_a , lap_b ,' }), ['lap_a', 'lap_b']);
    assert.deepEqual(keysOf({}), []);
    const mixed = { LAT_API_KEYS: 'a,b,c', PRO_DAILY_BUDGET: 2000, FREE_DAILY_BUDGET: '1000', MAP_KEYS: '1' };
    assert.deepEqual([0, 1, 2].map((index) => keyBudget(mixed, index)), [1000, 2000, 1000]);
    assert.deepEqual([0, 3].map((index) => keyBudget({ PRO_DAILY_BUDGET: 30 }, index)), [30, 30]); // no MAP_KEYS: every key is Pro
    assert.equal(keyBudget({ FREE_DAILY_BUDGET: 30 }, 0), DEFAULT_BUDGET);
    assert.equal(keyBudget({}, 0), DEFAULT_BUDGET);
});

test('a request goes to the key with the most left, is counted for the UTC day, and nothing is taken beyond the budgets', async () => {
    const env = makeEnv({ LAT_API_KEYS: 'a,b', PRO_DAILY_BUDGET: 2, FREE_DAILY_BUDGET: 1, MAP_KEYS: '1' });
    const pool = await openPool(env, NOW);
    assert.deepEqual([pool.take().key, pool.take().key, pool.take().key, pool.take()], ['b', 'a', 'b', null]);
    await pool.save();
    assert.equal((await openPool(env, NOW)).left(), 0);
    assert.equal((await openPool(env, later(86_400_000))).left(), 3);
});

test("each save writes one row per key and five minutes, overwriting the row of the current ones: what was used and what the tracker said was left", async () => {
    const env = makeEnv({ LAT_API_KEYS: 'a,b', PRO_DAILY_BUDGET: 100 });
    const pool = await openPool(env, NOW);
    const before = env.DB.queries;
    pool.take(0);
    pool.report(0, { status: 200, remaining: 1990 });
    pool.take(0);
    await pool.save();
    assert.equal(env.DB.queries - before, 1);
    await pool.save(); // nothing changed: nothing is written
    pool.take(0);
    await pool.save(); // the same five minutes: the row is overwritten, no new one
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM key_usage').first()).n, 1);
    const later5 = await openPool(env, later(300_000));
    later5.take(0);
    await later5.save();
    assert.deepEqual((await readLog(env, NOW)).map((row) => ({ ...row })), [
        { key: 0, at: NOW.getTime(), used: 3, remaining: 1988 },
        { key: 0, at: NOW.getTime() + 300_000, used: 4, remaining: 1987 },
    ]);
    assert.deepEqual(await readLog(env, later(86_400_000)), []); // another day has its own
});

test('the log of earlier days is pruned, today\'s kept', async () => {
    const env = makeEnv();
    const pool = await openPool(env, NOW);
    pool.take();
    await pool.save();
    const old = await openPool(env, later(-86_400_000));
    old.take();
    await old.save();
    assert.equal(await pruneLog(env.DB, NOW), 1);
    assert.equal((await readLog(env, NOW)).length, 1);
    assert.equal((await readLog(env, later(-86_400_000))).length, 0);
});

test("the tracker's remaining count caps a key; a used up one stays out for the day, a rejected one only for the run", async () => {
    const env = makeEnv({ LAT_API_KEYS: 'a,b,c', PRO_DAILY_BUDGET: 100 });
    const pool = await openPool(env, NOW);
    pool.report(0, { status: 200, remaining: 3 });
    pool.report(1, { status: 401, remaining: null });
    pool.report(2, { status: 429, remaining: null });
    assert.equal(pool.left(), 3);
    await pool.save();
    const again = await openPool(env, NOW);
    assert.equal(again.take().key, 'b'); // the rejected one is tried again
    assert.equal(again.left(), 102); // a: 3, b: 99, c: used up
});

test('once the only key is refused, the rest of a run is not sent', async () => {
    const env = makeEnv();
    const calls = tracker({ status: { lap_test: 401 } });
    const results = await askApi(env, Array.from({ length: 12 }, (_, i) => `/v1/players/${i}`), { now: NOW });
    assert.equal(calls.length, 5); // the first five were sent together
    assert.equal(results.filter((result) => result === null).length, 7);
});

test('an answer is reused while it is new enough, whoever asks, and costs no key then', async () => {
    const env = makeEnv();
    const calls = tracker();
    const [first] = await askApi(env, ['/v1/players/1'], { maxAge: 0, now: NOW });
    assert.equal(calls[0].url, 'https://api.lastasylumtracker.com/v1/players/1?fresh=1');
    assert.equal(calls[0].agent, 'last-asylum-hub/1.0');
    const [cached] = await askApi(env, ['/v1/players/1'], { maxAge: 60_000, fresh: false, now: later(59_000) });
    assert.deepEqual([cached.body, cached.cached], [first.body, true]);
    assert.equal(calls.length, 1);
    await askApi(env, ['/v1/players/1'], { maxAge: 60_000, fresh: false, now: later(61_000) });
    assert.equal(calls[1].url, 'https://api.lastasylumtracker.com/v1/players/1');
    assert.equal((await openPool(env, NOW)).left(), 898);
});

test('a failed answer is not kept, and the answers come in the order asked', async () => {
    const env = makeEnv();
    const calls = tracker();
    const paths = ['/v1/players/1', '/v1/down', '/v1/players/2'];
    const results = await askApi(env, paths, { maxAge: 60_000, now: NOW });
    assert.deepEqual(results.map((r) => r.ok), [true, false, true]);
    assert.equal(results[1].error, 'error code: 502');
    await askApi(env, paths, { maxAge: 60_000, now: NOW });
    assert.equal(calls.length, 4);
});

test('a path no key is left for is null and is not sent', async () => {
    const env = makeEnv({ PRO_DAILY_BUDGET: 2 });
    const calls = tracker();
    const results = await askApi(env, ['/v1/players/1', '/v1/players/2', '/v1/players/3'], { now: NOW });
    assert.deepEqual(results.map((r) => r?.status ?? null), [200, 200, null]);
    assert.equal(calls.length, 2);
    assert.deepEqual(await askApi(env, ['/v1/players/4'], { now: NOW }), [null]);
    assert.deepEqual(await askApi(makeEnv({ LAT_API_KEYS: '' }), ['/v1/players/4'], { now: NOW }), [null]);
    assert.equal(calls.length, 2);
});

test("the website's routes need no key; a maxAge of 0 keeps nothing", async () => {
    const env = makeEnv();
    const calls = tracker();
    await askSite(env, ['/api/search?q=a'], { now: NOW });
    await askSite(env, ['/api/search?q=a'], { maxAge: 60_000, now: NOW });
    await askSite(env, ['/api/search?q=a'], { maxAge: 60_000, now: NOW });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].key, undefined);
    assert.equal(calls[0].url, 'https://lastasylumtracker.com/api/search?q=a');
});

test('the cache drops what nobody would take any more', async () => {
    const env = makeEnv();
    await writeCache(env.DB, [['old', 1]], NOW);
    await writeCache(env.DB, [['new', 2]], later(KEEP_MS));
    await prune(env.DB, later(KEEP_MS + 1));
    const found = await readCache(env.DB, ['old', 'new'], 10 * KEEP_MS, later(KEEP_MS + 1));
    assert.deepEqual([...found.keys()], ['new']);
});

test('readClocks gives the time of a kept view without its body, and only the fresh ones', async () => {
    const env = makeEnv();
    await writeCache(env.DB, [['view:a', { scanAt: 5, serverMs: 6, rows: [1, 2, 3] }]], NOW);
    await writeCache(env.DB, [['view:b', { scanAt: 7, serverMs: 8 }]], later(-KEEP_MS));
    const found = await readClocks(env.DB, ['view:a', 'view:b', 'view:c'], KEEP_MS - 1, NOW);
    assert.deepEqual([...found], [['view:a', { body: { scanAt: 5, serverMs: 6 }, fetchedAt: NOW.getTime() }]]);
    assert.equal((await readClocks(env.DB, [], KEEP_MS, NOW)).size, 0);
});

test('keep: false asks as usual but writes nothing to the cache (a map is too big to keep)', async () => {
    const env = makeEnv();
    const calls = tracker();
    const [kept, dropped] = [await askApi(env, ['/v1/players/1'], { now: NOW }), await askApi(env, ['/v1/map/88?layers=cities'], { now: NOW, fresh: false, keep: false })];
    assert.deepEqual([kept[0].ok, dropped[0].ok], [true, true]);
    assert.equal(calls.at(-1).url, 'https://api.lastasylumtracker.com/v1/map/88?layers=cities'); // no ?fresh=1 added
    assert.equal((await readCache(env.DB, ['https://api.lastasylumtracker.com/v1/players/1'], 60_000, NOW)).size, 1);
    assert.equal((await readCache(env.DB, ['https://api.lastasylumtracker.com/v1/map/88?layers=cities'], 60_000, NOW)).size, 0);
    await askApi(env, ['/v1/map/88?layers=cities'], { now: NOW }); // fresh on a path that has a query joins it with &
    assert.equal(calls.at(-1).url, 'https://api.lastasylumtracker.com/v1/map/88?layers=cities&fresh=1');
});

/** A tracker for `sendApi`: records method and key, answers `answers[method path]` (status, body). */
function sending(answers) {
    const calls = [];
    globalThis.fetch = async (url, init) => {
        const path = new URL(url).pathname;
        calls.push({ method: init.method, path, key: init.headers['X-API-Key'] });
        const { status = 200, body = {} } = answers[`${init.method} ${path}`] ?? {};
        return new Response(JSON.stringify(body), { status, headers: { 'x-ratelimit-remaining': '99' } });
    };
    return calls;
}

test('sendApi: a counted request takes one of the key\'s requests, a job status takes none and uses the first key', async () => {
    const env = makeEnv({ LAT_API_KEYS: 'a,b', PRO_DAILY_BUDGET: 5 });
    const calls = sending({ 'POST /v1/map/88/update': { status: 202, body: { job_id: 7 } }, 'GET /v1/map/jobs/7': { body: { status: 'scanning' } } });
    assert.equal((await sendApi(env, 'POST', '/v1/map/88/update', { now: NOW })).body.job_id, 7);
    const left = async () => (await openPool(env, NOW)).left();
    assert.equal(await left(), 9); // one of the ten counted
    await sendApi(env, 'GET', '/v1/map/jobs/7', { counted: false, now: NOW });
    assert.deepEqual(calls.map((c) => [c.method, c.path, c.key]), [['POST', '/v1/map/88/update', 'a'], ['GET', '/v1/map/jobs/7', 'a']]);
    assert.equal(await left(), 9);
});

test('sendApi: nothing is sent when no key has requests left; a cooldown 429 does not use the key up, a daily 429 does', async () => {
    const env = makeEnv({ PRO_DAILY_BUDGET: 2 });
    const calls = sending({
        'POST /v1/map/88/update': { status: 429, body: { detail: { error: 'update_cooldown', retry_after_sec: 300 } } },
        'POST /v1/map/89/update': { status: 429, body: { detail: { error: 'rate_limited' } } },
    });
    assert.equal((await sendApi(env, 'POST', '/v1/map/88/update', { now: NOW })).status, 429);
    const afterCooldown = await openPool(env, NOW);
    assert.equal(afterCooldown.left(), 1); // still usable (the tracker's header said 99 left, the budget caps it)
    assert.equal((await sendApi(env, 'POST', '/v1/map/89/update', { now: NOW })).status, 429);
    assert.equal((await openPool(env, NOW)).left(), 0); // used up for the day
    assert.equal(await sendApi(env, 'POST', '/v1/map/88/update', { now: NOW }), null);
    assert.equal(calls.length, 2);
});

test('a lease is held for its time by one run only', async () => {
    const env = makeEnv();
    assert.deepEqual([await claimLease(env.DB, 'lease:x', 30_000, NOW), await claimLease(env.DB, 'lease:x', 30_000, later(10_000)), await claimLease(env.DB, 'lease:y', 30_000, later(10_000))], [true, false, true]);
    assert.equal(await claimLease(env.DB, 'lease:x', 30_000, later(30_001)), true); // it ran out
    await releaseLease(env.DB, 'lease:x');
    assert.equal(await claimLease(env.DB, 'lease:x', 30_000, later(30_002)), true); // or was let go
});

test('Player Watch\'s own key is only taken by name, unless it is one of the secret\'s keys too', async () => {
    const own = makeEnv({ LAT_API_KEYS: 'a,b', PLAYERWATCH_API_KEY: 'w', PRO_DAILY_BUDGET: 3 });
    assert.deepEqual([keysOf(own), watchKeyIndex(own)], [['a', 'b', 'w'], 2]);
    const pool = await openPool(own, NOW);
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(() => pool.take()?.key ?? null), ['a', 'b', 'a', 'b', 'a', 'b', null]); // never 'w': its own
    assert.equal(pool.take(2).key, 'w');
    assert.equal(keyBudget({ ...own, MAP_KEYS: '0' }, 2), 3); // Pro by definition
    const same = makeEnv({ LAT_API_KEYS: 'a,b', PLAYERWATCH_API_KEY: 'b' });
    assert.deepEqual([keysOf(same), watchKeyIndex(same)], [['a', 'b'], 1]); // the same key: no extra one, and the others may use it too
    assert.equal(watchKeyIndex(makeEnv({ LAT_API_KEYS: 'a' })), null);
});
