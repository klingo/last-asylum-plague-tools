import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEEP_MS, prune, readCache, writeCache } from '../src/tracker/cache.js';
import { askApi, askSite } from '../src/tracker/index.js';
import { DEFAULT_BUDGET, budgetOf, keysOf, openPool } from '../src/tracker/keys.js';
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
    assert.deepEqual([budgetOf({ DAILY_BUDGETS: [10, 20] }, 1), budgetOf({ DAILY_BUDGETS: [10, 20] }, 2)], [20, 20]);
    assert.equal(budgetOf({ DAILY_BUDGETS: 30 }, 4), 30);
    assert.equal(budgetOf({}, 0), DEFAULT_BUDGET);
});

test('a request goes to the key with the most left, is counted for the UTC day, and nothing is taken beyond the budgets', async () => {
    const env = makeEnv({ LAT_API_KEYS: 'a,b', DAILY_BUDGETS: [1, 2] });
    const pool = await openPool(env, NOW);
    assert.deepEqual([pool.take().key, pool.take().key, pool.take().key, pool.take()], ['b', 'a', 'b', null]);
    await pool.save();
    assert.equal((await openPool(env, NOW)).left(), 0);
    assert.equal((await openPool(env, later(86_400_000))).left(), 3);
});

test("the tracker's remaining count caps a key; a used up one stays out for the day, a rejected one only for the run", async () => {
    const env = makeEnv({ LAT_API_KEYS: 'a,b,c', DAILY_BUDGETS: 100 });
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
    const env = makeEnv({ DAILY_BUDGETS: 2 });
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
