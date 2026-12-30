import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getDoc } from '../../src/db.js';
import { runCron } from '../../src/cron.js';
import { MAX_PAGES, allianceIdOf, fetchRides } from '../../src/tools/caravan-rides/job.js';
import { makeEnv, makeEnvScansOff, isolate } from '../helpers.js';
import { ALLIANCE_ID, caravanApi, trip } from './fixtures.js';

isolate();

const NOW = new Date('2026-12-30T02:34:00Z');
const count = (env, table) => env.DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const history = (api) => api.calls.filter((call) => call.includes('/caravans/history'));

test('the first run asks for everything the tracker has, page after page, and marks the backfill done once the last page is read', async () => {
    const env = makeEnv();
    const api = caravanApi({ pages: [[trip(3), trip(2)], [trip(1)]] });
    const result = await fetchRides(env, NOW);
    assert.deepEqual(result, { ok: true, read: 3, pages: 2 });
    assert.deepEqual(api.calls, ['/v1/alliances/127/SoIM', `/v1/alliances/${ALLIANCE_ID}/caravans/history?limit=25`, `/v1/alliances/${ALLIANCE_ID}/caravans/history?limit=25&before=1`]);
    assert.equal(count(env, 'caravan_rides'), 3);
    assert.equal(count(env, 'caravan_riders'), 15);
    assert.equal((await getDoc(env.DB, 'caravan_rides', 'job')).backfilled, true);
});

test('a later run only asks for the last three days, and what it reads again replaces what was stored', async () => {
    const env = makeEnv();
    caravanApi({ pages: [[trip(2), trip(1)]] });
    await fetchRides(env, NOW);
    const api = caravanApi({ pages: [[trip(2, { extra: { times_plundered: 3 } }), trip(1)]] });
    await fetchRides(env, NOW);
    const since = Math.floor(NOW.getTime() / 1000) - 3 * 86_400;
    assert.deepEqual(history(api), [`/v1/alliances/${ALLIANCE_ID}/caravans/history?limit=25&since=${since}`]);
    assert.equal(count(env, 'caravan_rides'), 2);
    assert.equal(count(env, 'caravan_riders'), 10);
    assert.equal(env.DB.sqlite.prepare('SELECT times_plundered AS n FROM caravan_rides ORDER BY departed_at DESC').get().n, 3);
});

test('the roster is asked as the squad job asks it (its cached answer is the same), without a live lookup', async () => {
    const api = caravanApi();
    await fetchRides(makeEnv(), NOW);
    assert.equal(api.calls[0], '/v1/alliances/127/SoIM');
});

test('a run that does not reach the last page leaves the backfill open and says so; the page it read stays', async () => {
    const env = makeEnv();
    const pages = Array.from({ length: MAX_PAGES + 2 }, (_, i) => [trip(i)]);
    caravanApi({ pages });
    const result = await fetchRides(env, NOW);
    assert.deepEqual(result, { ok: false, read: MAX_PAGES, pages: MAX_PAGES, error: 'more_pages' });
    assert.equal(await getDoc(env.DB, 'caravan_rides', 'job'), null);
    assert.equal(count(env, 'caravan_rides'), MAX_PAGES);
});

test('a key that is not Pro, an unreadable page, a failing tracker and a missing key each stop the run with their own code, and nothing is written', async () => {
    const env = makeEnv();
    caravanApi({ history: { status: 403, body: { detail: { error: 'pro_required' } } } });
    assert.deepEqual(await fetchRides(env, NOW), { ok: false, read: 0, pages: 0, error: 'pro_required' });
    caravanApi({ history: { status: 503, body: null } });
    assert.equal((await fetchRides(env, NOW)).error, 'tracker_503');
    caravanApi({ history: { caravans: [{ nonsense: true }] } });
    assert.equal((await fetchRides(env, NOW)).error, 'upstream_changed');
    caravanApi({ roster: { abbr: 'SoIM', members: [] } });
    assert.equal((await fetchRides(makeEnv(), NOW)).error, 'no_alliance'); // an env of its own: the roster read above is in the cache
    const api = caravanApi();
    assert.deepEqual(await fetchRides(makeEnv({ LAT_API_KEYS: '' }), NOW), { ok: false, error: 'no_key' });
    assert.deepEqual(api.calls, []);
    assert.equal(count(env, 'caravan_rides'), 0);
    assert.equal(await getDoc(env.DB, 'caravan_rides', 'job'), null);
});

test('our alliance id is the roster\'s union_id, else a member\'s aid', () => {
    assert.equal(allianceIdOf({ union_id: 7, members: [{ aid: 9 }] }), 7);
    assert.equal(allianceIdOf({ members: [{ nick_name: 'x' }, { aid: 9 }] }), 9);
    assert.equal(allianceIdOf({ union_id: '7' }), null);
    assert.equal(allianceIdOf(null), null);
});

test('the cron runs it at 02:34 and keeps what came of it; at 02:36 nothing happens', async () => {
    const env = makeEnvScansOff(); // the home map's scan, which every other firing makes, is switched off: it would ask the tracker
    const api = caravanApi({ pages: [[trip(1)]] });
    await runCron(new Date('2026-12-30T02:36:00Z'), env);
    assert.deepEqual(api.calls, []);
    await runCron(NOW, env);
    assert.equal(count(env, 'caravan_rides'), 1);
    assert.deepEqual(await getDoc(env.DB, 'runs', 'caravanRides'), { at: NOW.toISOString(), ok: true, read: 1, pages: 1 });
});
