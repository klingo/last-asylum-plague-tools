import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { nextRun } from '../public/admin/schedule.js';
import { lookup } from '../public/shell/i18n.js';
import { RECURRING, SCHEDULE, runCron } from '../src/cron.js';
import { getDoc, putDoc } from '../src/db.js';
import { QUOTA_MAX_AGE, handle } from '../src/tools/admin/index.js';
import { writeCache } from '../src/tracker/cache.js';
import { openPool } from '../src/tracker/keys.js';
import { isolate, makeEnv } from './helpers.js';

isolate();

const NOW = new Date('2026-12-08T12:00:00Z');
const later = (ms) => new Date(NOW.getTime() + ms);

const status = async (env, now = NOW) => (await handle(new Request('https://hub.test/api/admin/status'), env, '/status', now)).json();

/** The tracker: `/v1/quota` answers per key (`code[key]` makes it fail), everything else is empty. */
function tracker(code = {}) {
    const calls = [];
    globalThis.fetch = async (url, init) => {
        const { pathname } = new URL(url);
        const key = init.headers['X-API-Key'];
        calls.push(`${pathname} ${key ?? ''}`.trim());
        const body = pathname === '/v1/quota' ? { ok: true, quota: { limit: 2000, used: 224, remaining: 1776, patron: true, resets: '00:00 UTC' } } : { results: [], members: [] };
        return new Response(JSON.stringify(body), { status: code[key] ?? 200 });
    };
    return calls;
}

test('each key is asked for its quota, which counts as a request, and the answer is reused for ten minutes', async () => {
    const env = makeEnv({ LAT_API_KEYS: 'lap_one,lap_two', PRO_DAILY_BUDGET: 100, FREE_DAILY_BUDGET: 50, MAP_KEYS: '0' });
    const calls = tracker();
    const first = await status(env);
    assert.deepEqual(calls, ['/v1/quota lap_one', '/v1/quota lap_two']);
    assert.deepEqual(first.keys.map((k) => [k.budget, k.used, k.quota.remaining, k.quota.patron, k.error]), [[100, 1, 1776, true, null], [50, 1, 1776, true, null]]);
    assert.equal(first.keys[0].askedAt, NOW.getTime());
    assert.deepEqual(first.keys.map((k) => k.left), [99, 49]); // the budgets, less the one request of asking
    const again = await status(env, later(QUOTA_MAX_AGE - 1000));
    assert.equal(calls.length, 2);
    assert.deepEqual([again.keys[0].askedAt, again.keys[0].used], [NOW.getTime(), 1]);
    await status(env, later(QUOTA_MAX_AGE + 1000));
    assert.equal(calls.length, 4);
});

test('what the site may still use is never more than the key has left', async () => {
    const env = makeEnv({ PRO_DAILY_BUDGET: 1900 });
    await writeCache(env.DB, [['quota:0', { limit: 1000, used: 3, remaining: 997, patron: false }]], NOW);
    const calls = tracker();
    assert.equal((await status(env)).keys[0].left, 997);
    assert.deepEqual(calls, []);
});

test('a key is never told by its text', async () => {
    const env = makeEnv({ LAT_API_KEYS: 'lap_secret_text' });
    tracker();
    assert.ok(!JSON.stringify(await status(env)).includes('lap_secret'));
});

test('a key the tracker rejects or finds used up says so; one with no budget left is not asked', async () => {
    const env = makeEnv({ LAT_API_KEYS: 'bad,full,down,spent', PRO_DAILY_BUDGET: 10, FREE_DAILY_BUDGET: 0, MAP_KEYS: '0,1,2' });
    const calls = tracker({ bad: 401, full: 429, down: 502 });
    const { keys } = await status(env);
    assert.deepEqual(keys.map((k) => k.error), ['rejected', 'used_up', 'unreachable', null]);
    assert.deepEqual(keys.map((k) => k.quota), [null, null, null, null]);
    assert.equal(calls.length, 3);
    assert.deepEqual((await openPool(env, NOW)).usage().map((u) => u.left), [9, 0, 9, 0]);
});

test('without a key there is nothing to ask', async () => {
    const calls = tracker();
    assert.deepEqual((await status(makeEnv({ LAT_API_KEYS: '' }))).keys, []);
    assert.deepEqual(calls, []);
});

test('the jobs come with their times, and with no run before the first one', async () => {
    tracker();
    const { jobs } = await status(makeEnv());
    assert.deepEqual(jobs, Object.entries(SCHEDULE).map(([name, at]) => ({ name, at, last: null })));
});

test("the recurring jobs are listed: the home map's scan with whether the scans are on, whether Player Watch's notifications are, the key it scans with and the last map it handled", async () => {
    tracker();
    const env = makeEnv({ LAT_API_KEYS: 'lap_one', PLAYERWATCH_API_KEY: 'lap_watch' });
    const expected = (fields) => [{ name: 'playerwatch', everyMinutes: RECURRING.playerwatch.everyMinutes, ...fields }];
    assert.deepEqual((await status(env)).recurring, expected({ scans: true, on: false, key: 2, last: null })); // its own key is the second of the pool
    await putDoc(env.DB, 'playerwatch', 'list', { active: true, players: { 7: { name: 'Anna' } } });
    await putDoc(env.DB, 'playerwatch', 'seen', { scanAt: Date.parse('2026-12-08T11:50:00Z'), stalledAt: null });
    assert.deepEqual((await status(env)).recurring, expected({ scans: true, on: true, key: 2, last: { at: '2026-12-08T11:50:00.000Z', state: 'ok' } }));
    await putDoc(env.DB, 'playerwatch', 'seen', { scanAt: Date.parse('2026-12-08T09:00:00Z'), stalledAt: Date.parse('2026-12-08T10:30:00Z') });
    assert.equal((await status(env)).recurring[0].last.state, 'stalled');
    assert.equal((await status(makeEnv({ LAT_API_KEYS: 'lap_one' }))).recurring[0].key, null); // no key of its own: any key
});

test('the cron\'s scans of the home server are switched on and off by the admin page, apart from Player Watch', async () => {
    tracker();
    const env = makeEnv();
    const put = async (body) => handle(new Request('https://hub.test/api/admin/scans', { method: 'PUT', body: JSON.stringify(body) }), env, '/scans', NOW);
    assert.equal((await status(env)).recurring[0].scans, true); // on by default
    assert.deepEqual(await (await put({ on: false })).json(), { scans: false });
    assert.deepEqual([(await status(env)).recurring[0].scans, (await status(env)).recurring[0].on], [false, false]); // Player Watch's own switch is another one
    assert.equal((await put({ on: 'no' })).status, 400);
    assert.equal((await put(null)).status, 400);
    assert.deepEqual(await (await put({ on: true })).json(), { scans: true });
    assert.equal((await status(env)).recurring[0].scans, true);
    assert.equal((await handle(new Request('https://hub.test/api/admin/scans'), env, '/scans', NOW)).status, 404);
});

test('a key that answered pro_required is flagged for the day, and the admin can take it back at once', async () => {
    tracker();
    const env = makeEnv({ LAT_API_KEYS: 'lap_one,lap_two,lap_three' });
    const post = async (body) => handle(new Request('https://hub.test/api/admin/keys/pro', { method: 'POST', body: JSON.stringify(body) }), env, '/keys/pro', NOW);
    const flags = async (now = NOW) => (await status(env, now)).keys.map((key) => key.noPro);
    assert.deepEqual(await flags(), [false, false, false]);
    await putDoc(env.DB, 'map', 'slots', { nextAt: { 0: 5 }, notPro: { day: '2026-12-08', keys: [1, 2] } });
    assert.deepEqual(await flags(), [false, true, true]);
    assert.deepEqual(await flags(later(86_400_000)), [false, false, false]); // it only counts on the day it was set
    assert.deepEqual(await (await post({ key: 1 })).json(), { key: 1, noPro: false });
    assert.deepEqual(await flags(), [false, false, true]); // the other key stays out
    assert.deepEqual((await getDoc(env.DB, 'map', 'slots')).nextAt, { 0: 5 }); // the rest of the slots is not touched
    assert.equal((await post({ key: 1 })).status, 200); // again: nothing to take back, no harm
    for (const body of [{ key: 3 }, { key: -1 }, { key: '1' }, {}, null]) assert.equal((await post(body)).status, 400);
});

test('a key can be taken back even where no slots were ever stored', async () => {
    tracker();
    const env = makeEnv({ LAT_API_KEYS: 'lap_one' });
    const reply = await handle(new Request('https://hub.test/api/admin/keys/pro', { method: 'POST', body: JSON.stringify({ key: 0 }) }), env, '/keys/pro', NOW);
    assert.equal(reply.status, 200);
    assert.deepEqual((await status(env)).keys.map((key) => key.noPro), [false]);
});

test('a daily run is kept with what came of it', async () => {
    const env = makeEnv();
    tracker();
    await runCron(new Date('2026-12-08T02:30:00Z'), env);
    const [plunder] = (await status(env)).jobs;
    assert.deepEqual([plunder.last.at, plunder.last.state, plunder.last.read, plunder.last.failed], ['2026-12-08T02:30:00.000Z', 'ok', 0, 0]);
});

test('the cache clean-up says how many old answers it removed', async () => {
    const env = makeEnv();
    tracker();
    const night = new Date('2026-12-08T02:40:00Z');
    await writeCache(env.DB, [['old', 1], ['older', 2]], new Date(night.getTime() - 2 * 86_400_000));
    await writeCache(env.DB, [['fresh', 3]], night);
    await runCron(night, env);
    const cleanup = (await status(env, night)).jobs.find((job) => job.name === 'cleanup');
    assert.deepEqual([cleanup.at, cleanup.last.state, cleanup.last.removed], [['02:40'], 'ok', 2]);
});

test("the nightly clean-up drops the key usage of earlier days and keeps today's", async () => {
    const env = makeEnv();
    tracker();
    const insert = (day) => env.DB.prepare('INSERT INTO key_usage VALUES (?1, 0, 1, 1, 1, 1)').bind(day).run();
    await insert('2026-12-07');
    await insert('2026-12-08');
    await runCron(new Date('2026-12-08T02:40:00Z'), env);
    assert.deepEqual((await env.DB.prepare('SELECT day FROM key_usage').all()).results.map((row) => row.day), ['2026-12-08']);
});

test('a run stopped by the tracker, and one that crashed, count as failed', async () => {
    const env = makeEnv();
    tracker({ lap_test: 429 });
    await runCron(new Date('2026-12-08T02:30:00Z'), env);
    let [plunder] = (await status(env)).jobs;
    assert.deepEqual([plunder.last.state, plunder.last.error], ['failed', 'tracker_429']);
    const broken = makeEnv();
    await putDoc(broken.DB, 'plunder', 'state', '{"targets": null}');
    await assert.rejects(runCron(new Date('2026-12-08T02:30:00Z'), broken));
    assert.equal((await getDoc(broken.DB, 'runs', 'plunder')).ok, false);
    tracker();
    [plunder] = (await status(broken)).jobs;
    assert.equal(plunder.last.state, 'failed');
});

test('the squad job shows as running in its hour, unfinished after it, then done or failed with its numbers', async () => {
    const env = makeEnv();
    tracker();
    const squads = async (job, now = NOW) => {
        await putDoc(env.DB, 'squads', 'job', job);
        return (await status(env, now)).jobs.find((one) => one.name === 'squads').last;
    };
    const running = { slot: '2026-12-08T09', phase: 'fetch' };
    assert.deepEqual(await squads(running, new Date('2026-12-08T09:10:00Z')), { at: '2026-12-08T09:00:00.000Z', state: 'running' });
    assert.equal((await squads(running)).state, 'unfinished');
    assert.deepEqual(await squads({ slot: '2026-12-08T09', phase: 'done', read: 93, failed: 1 }), { at: '2026-12-08T09:00:00.000Z', state: 'ok', read: 93, failed: 1 });
    assert.equal((await squads({ slot: '2026-12-08T09', phase: 'failed', error: 'no roster' })).error, 'no roster');
});

test('only GET /status exists', async () => {
    const env = makeEnv();
    for (const [method, path] of [['POST', '/status'], ['GET', '/keys']]) {
        assert.equal((await handle(new Request('https://hub.test/', { method }), env, path)).status, 404);
    }
});

test('the next run is the first of the times still to come, tomorrow once today has none left', () => {
    const next = (times, now) => nextRun(times, new Date(now)).toISOString();
    assert.equal(next(['09:00', '21:00'], '2026-12-08T12:00:00Z'), '2026-12-08T21:00:00.000Z');
    assert.equal(next(['09:00', '21:00'], '2026-12-08T21:00:00Z'), '2026-12-09T09:00:00.000Z');
    assert.equal(next(['02:30'], '2026-12-31T23:00:00Z'), '2027-01-01T02:30:00.000Z');
});

test('the page has a text for everything it can show', () => {
    const read = (file) => readFileSync(new URL(`../public/admin/${file}`, import.meta.url), 'utf8');
    const english = JSON.parse(read('i18n/en.json'));
    const used = new Set([...read('app.js').matchAll(/'((?:jobs|job|result|keys|usage|maps|version)\.[\w.]+|title|error)'/g)].map((m) => m[1]));
    for (const name of [...Object.keys(SCHEDULE), ...Object.keys(RECURRING)]) for (const part of ['name', 'text']) used.add(`job.${name}.${part}`); // a new job, daily or recurring, needs its texts
    for (const state of ['never', 'ok', 'failed', 'running', 'unfinished', 'stalled']) used.add(`result.${state}`);
    for (const error of ['rejected', 'used_up', 'unreachable']) used.add(`keys.error.${error}`);
    for (const kind of ['list', 'foreigners', 'thieves', 'raid', 'scan']) used.add(`maps.kind.${kind}`);
    for (const key of used) assert.notEqual(lookup(english, key), undefined, key);
});

test("the status carries today's key usage rows, one per five minutes, per key", async () => {
    const env = makeEnv({ LAT_API_KEYS: 'lap_one,lap_two' });
    tracker();
    const insert = (key, at, used, remaining, day = '2026-12-08') =>
        env.DB.prepare('INSERT INTO key_usage VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(day, key, Math.floor(at / 300_000), at, used, remaining).run();
    const T = Date.parse('2026-12-08T10:00:00Z');
    await insert(0, T + 61_000, 3, null);
    await insert(0, T + 6 * 60_000, 4, 1996);
    await insert(1, T, 1, 50);
    await insert(0, T - 86_400_000, 9, 1000, '2026-12-07'); // yesterday's is not today's
    await insert(5, T, 1, 1, '2026-12-08'); // a key that is not in the secret any more
    const { usage } = await status(env, new Date(T + 10 * 60_000));
    assert.deepEqual(usage[0].points.slice(0, 2), [[T + 61_000, 3, null], [T + 6 * 60_000, 4, 1996]]);
    assert.equal(usage.length, 2);
    assert.deepEqual(usage[1].points[0], [T, 1, 50]);
    assert.ok(usage[0].points.every(([at]) => at >= T)); // and the quota asked for is in it as well
});

test('the map calls of the day come with their budget and the last ones, and start again on a new day', async () => {
    const env = makeEnv({ MAP_DAILY_BUDGET: 50 });
    tracker();
    assert.deepEqual((await status(env)).maps, { budget: 50, views: 0, scans: 0, left: 50, recent: [] });
    await putDoc(env.DB, 'map', 'usage', { day: '2026-12-08', views: 3, scans: 1, recent: [{ at: '2026-12-08T10:00:00.000Z', what: 'scan', kid: 98 }] });
    const { maps } = await status(env);
    assert.deepEqual([maps.views, maps.scans, maps.left, maps.recent], [3, 1, 46, [{ at: '2026-12-08T10:00:00.000Z', what: 'scan', kid: 98 }]]);
    assert.deepEqual((await status(env, later(86_400_000))).maps, { budget: 50, views: 0, scans: 0, left: 50, recent: [] });
    assert.equal((await status(makeEnv())).maps.budget, 1000); // the default
});

test('the status says which version of the Worker is deployed, and nothing where there is no binding', async () => {
    tracker();
    assert.equal((await status(makeEnv())).version, null);
    const env = makeEnv({ CF_VERSION_METADATA: { id: '12ba7774-3389-42e0-a00c-4129320e01d4', tag: '', timestamp: '2027-01-01T10:00:00.000Z' } });
    assert.deepEqual((await status(env)).version, { id: '12ba7774-3389-42e0-a00c-4129320e01d4', tag: null, uploadedAt: '2027-01-01T10:00:00.000Z' });
});
