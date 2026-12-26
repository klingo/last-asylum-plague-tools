import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { claimLease } from '../../src/tracker/cache.js';
import { handle, scanForWatch } from '../../src/tools/caravans/index.js';
import { putDoc } from '../../src/db.js';
import { ACTION, ADMIN, VIEW, call, isolate, makeEnv, mapApi } from '../helpers.js';

isolate();

const T0 = Date.parse('2026-12-12T12:00:00Z');
const MINUTE = 60_000;
const at = (minutes) => new Date(T0 + minutes * MINUTE);
const seconds = (ms) => ms / 1000;

/** A caravan of the map's `caravans` list (the shape the docs' field names suggest). */
const caravan = (name, { quality = 'UR+', plundered = 0, arrives = 17 } = {}) => ({
    id: `id-${name}`,
    quality_name: quality,
    times_plundered: plundered,
    owner: { player_id: `uid-${name}`, name, alliance_tag: 'STBF' },
    from: { x: 104, y: 576 },
    to: { x: 855, y: 296 },
    departed_at: seconds(T0) - 360,
    arrives_at: seconds(T0 + arrives * MINUTE),
});
const mapOf = (server, caravans, scannedAgo = 3600) => ({ server, scanned_at: seconds(T0) - scannedAgo, age_sec: scannedAgo, bounds: { min: 1, max: 1000 }, layers: ['caravans'], caravans });
/** A map whose scan was 20 seconds before the minute `minutes` (from T0): what the tracker answers once a scan that finished then is in it. */
const scannedAt = (server, caravans, minutes) => ({ ...mapOf(server, caravans), scanned_at: seconds(T0) + minutes * 60 - 20, age_sec: 20 });
/** A city of the map's `cities`. */
const city = (id, name, home) => ({ player_id: id, name, x: 500, y: 500, level: 30, power: id * 1000, kills: 0, alliance_id: null, alliance_tag: '', home_server: home, shielded: false, permanent_shield: false, skin_id: null });
const citiesOf = (server, cities, thieves = []) => ({ server, scanned_at: seconds(T0) - 360, age_sec: 360, bounds: { min: 1, max: 1000 }, layers: ['cities', 'thieves'], cities, alliances: [], thieves });

/** One request straight to the tool (the router's password check is not part of it), at a moment of our own. */
async function look(env, method, path, now = at(0), password = ACTION) {
    const request = new Request(`https://hub.test/api/caravans${path}`, { method, headers: password ? { Authorization: `Bearer ${password}` } : {} });
    const route = path.split('?')[0];
    const response = await handle(request, env, route, now);
    return { status: response.status, body: await response.json() };
}
const list = (env, kid, now) => look(env, 'GET', `/list?kid=${kid}`, now);

let env;
beforeEach(() => {
    env = makeEnv();
});

test('an unknown route is not found, and only GET reads the views, only POST starts a scan', async () => {
    mapApi({ maps: { 98: mapOf(98, []) } });
    assert.equal((await look(env, 'GET', '/nothing?kid=98')).status, 404);
    assert.equal((await look(env, 'POST', '/list?kid=98')).status, 404);
    assert.equal((await look(env, 'DELETE', '/update?kid=98')).status, 404);
    assert.equal((await call(env, '/api/caravans/list?kid=98', { password: null, method: 'PUT' })).status, 404);
});

test('only the offered servers are looked at, and any other is refused with no cache read and no request to the tracker', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, []), 127: citiesOf(127, []) } });
    for (const query of ['?kid=127', '?kid=99', '?kid=9999', '?kid=0', '?kid=abc', '?kid=1e2', '?kid=', '']) {
        const answer = await look(env, 'GET', `/list${query}`);
        assert.deepEqual([answer.status, answer.body], [400, { error: 'server_not_offered' }], query);
    }
    for (const [route, kid] of [['foreigners', 98], ['foreigners', 99], ['foreigners', 'x'], ['update', 97], ['update', 'x']]) {
        assert.equal((await look(env, 'GET', `/${route}?kid=${kid}`)).body.error, 'server_not_offered', `${route} ${kid}`);
    }
    assert.equal((await look(env, 'POST', '/update?kid=97')).body.error, 'server_not_offered');
    assert.equal((await look(env, 'POST', '/update?kid=127&x=1')).status, 200); // our own server may be scanned
    assert.deepEqual(api.calls.map((c) => c.path), ['/v1/map/127/update']); // the only call that was allowed
    assert.equal(env.DB.queries < 40, true);
});

test('the caravans of a server: top quality, not plundered, still on the way, soonest first', async () => {
    const api = mapApi({
        maps: { 98: mapOf(98, [caravan('Late', { arrives: 30 }), caravan('Soon', { arrives: 3 }), caravan('Plundered', { plundered: 1 }), caravan('Gold', { quality: 'UR' }), caravan('Arrived', { arrives: -2 })]) },
    });
    const answer = await list(env, 98);
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body.caravans.map((c) => c.nick), ['Soon', 'Late']);
    assert.deepEqual([answer.body.kid, answer.body.total, answer.body.serverMs, answer.body.scanAt], [98, 5, T0, T0 - 3_600_000]);
    assert.deepEqual(api.calls.map((c) => [c.method, c.path, c.key]), [['GET', '/v1/map/98?layers=caravans', 'lap_test']]);
    assert.equal((await call(env, '/api/caravans/list?kid=98', { password: null })).headers.get('Cache-Control'), 'no-store');
});

test('a view is kept until a newer map can exist: ten minutes after its scan, by the map clock, and its clock runs on', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, [caravan('A')], 60) } }); // scanned a minute before the read
    assert.equal((await list(env, 98, at(0))).body.readAgoSec, 0);
    const later = await list(env, 98, at(3.9));
    assert.equal(api.calls.length, 1);
    assert.equal(later.body.readAgoSec, 234); // the page says how old what it shows is
    assert.equal(later.body.serverMs, T0 + 3.9 * MINUTE); // not the clock of four minutes ago
    assert.equal(later.body.stale, undefined);
    await list(env, 98, at(9.1)); // the scan is now ten minutes old: a newer map may be there
    assert.equal(api.calls.length, 2);
});

test('a map read just before its ten minutes are up is read again soon after, not ten minutes later; never faster than the tracker reuses its answer', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, [caravan('A')], 595), 100: mapOf(100, [], 599) } });
    await list(env, 98, at(0)); // the map is 9:55 old
    await list(env, 98, at(0.4));
    assert.equal(api.calls.length, 1); // 24 s later: the tracker would still answer from its copy
    await list(env, 98, at(0.6));
    assert.equal(api.calls.length, 2); // 36 s: a newer map may be there
    await list(env, 100, at(0)); // 9:59 old: 1 s would do, the tracker's 30 s are waited for
    await list(env, 100, at(0.4));
    assert.equal(api.calls.length, 3);
    await list(env, 100, at(0.6));
    assert.equal(api.calls.length, 4);
});

test('a map that is already older than ten minutes is read again every minute, the visitors too', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, [caravan('A')]), 127: { ...citiesOf(127, []), scanned_at: seconds(T0) - 660, age_sec: 660 } } }); // scanned an hour and six minutes before the read
    await list(env, 98, at(0));
    await list(env, 98, at(0.9));
    assert.equal(api.calls.length, 1);
    await list(env, 98, at(1.1));
    assert.equal(api.calls.length, 2); // nobody has scanned yet, but somebody may have
    await look(env, 'GET', '/foreigners?kid=127', at(10));
    await look(env, 'GET', '/foreigners?kid=127', at(10.9));
    assert.equal(api.calls.length, 3);
    await look(env, 'GET', '/foreigners?kid=127', at(11.1));
    assert.equal(api.calls.length, 4);
});

test('the views of a server are kept apart: the caravans, and the visitors of our own server', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, [caravan('A')]), 127: citiesOf(127, [city(1, 'Own', 127), city(2, 'Guest', 108), city(3, 'Other', 99)]) } });
    const visitors = await look(env, 'GET', '/foreigners?kid=127');
    assert.deepEqual(visitors.body.players.map((p) => [p.nick, p.home]), [['Other', 99], ['Guest', 108]]); // the stronger first
    assert.deepEqual([visitors.body.kid, visitors.body.total], [127, 3]);
    assert.equal((await list(env, 98)).body.caravans.length, 1);
    assert.deepEqual(api.calls.map((c) => c.path), ['/v1/map/127?layers=cities,thieves,mechs', '/v1/map/98?layers=caravans']);
});

test('the visitors are the home server of the profile, so a move to another server follows it', async () => {
    const api = mapApi({ maps: { 88: citiesOf(88, [city(1, 'Guest', 87)]) } });
    await putDoc(env.DB, 'plunder', 'state', { me: { nick: 'Klingo', abbr: 'SoIM', kid: 88, x: 5, y: 6 }, targets: {} });
    assert.equal((await look(env, 'GET', '/foreigners?kid=127')).body.error, 'server_not_offered');
    assert.equal((await look(env, 'GET', '/foreigners?kid=88')).body.players.length, 1);
    assert.deepEqual(api.calls.map((c) => c.path), ['/v1/map/88?layers=cities,thieves,mechs']);
});

test('what the tracker says is told with its own reason: no Pro key, a limit, no answer, text, a new format, no key left', async () => {
    const reasons = async (answers) => {
        const out = [];
        for (const answer of answers) {
            mapApi({ maps: { 98: answer } });
            const result = await list(makeEnv(), 98);
            out.push([result.status, result.body.error, result.body.upstream]);
        }
        return out;
    };
    assert.deepEqual(await reasons([{ status: 403, body: { detail: { error: 'pro_required' } } }, { status: 429, body: { detail: { error: 'rate_limited' } } }, 'down', { status: 502, body: { error: 'x' } }]), [
        [502, 'pro_required', 403],
        [502, 'tracker_limit', 429],
        [502, 'upstream_failed', 0],
        [502, 'upstream_failed', 502],
    ]);
    assert.deepEqual(await reasons([{ server: 98, scanned_at: 1, age_sec: 0 }, mapOf(98, [{ odd: true }])]), [[502, 'upstream_changed', undefined], [502, 'upstream_changed', undefined]]);
    const none = await list(makeEnv({ LAT_API_KEYS: '' }), 98);
    assert.deepEqual([none.status, none.body.error], [502, 'keys_used_up']);
    const unknown = (mapApi({}), await list(makeEnv(), 98));
    assert.deepEqual([unknown.status, unknown.body], [404, { error: 'unknown_server' }]);
});

test('when the tracker fails the last kept view is shown, marked old; an unknown server is never covered up', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, [caravan('A')]) } });
    await list(env, 98, at(0));
    api.maps[98] = { status: 502, body: { error: 'x' } };
    const old = await list(env, 98, at(40));
    assert.deepEqual([old.status, old.body.stale, old.body.caravans.length, old.body.serverMs], [200, 'failed', 1, T0 + 40 * MINUTE]);
    api.maps[98] = undefined; // the tracker no longer knows the server
    delete api.maps[98];
    assert.equal((await list(env, 98, at(80))).status, 404);
});

test('a failed read holds the lease for a short while, so the tracker is not asked over and over', async () => {
    const api = mapApi({ maps: { 98: { status: 502, body: {} } } });
    assert.equal((await list(env, 98, at(0))).body.error, 'upstream_failed');
    assert.equal((await list(env, 98, at(0.2))).body.error, 'map_busy');
    assert.equal(api.calls.length, 1);
    api.maps[98] = mapOf(98, []);
    assert.equal((await list(env, 98, at(1))).status, 200); // the lease has run out
});

test("looks have a budget of the day: used up, the last kept view is shown marked old, or an error where there is none; a new day starts again", async () => {
    const small = makeEnv({ MAP_DAILY_BUDGET: 2 });
    const api = mapApi({ maps: { 98: mapOf(98, [caravan('A')]), 100: mapOf(100, []), 107: mapOf(107, []) } });
    await list(small, 98, at(0));
    await list(small, 100, at(1));
    assert.equal(api.calls.length, 2);
    const old = await list(small, 98, at(40)); // old enough to be read again, but the budget is used
    assert.deepEqual([old.status, old.body.stale, old.body.caravans.length], [200, 'budget', 1]);
    const none = await list(small, 107, at(41));
    assert.deepEqual([none.status, none.body], [503, { error: 'map_budget_used' }]);
    assert.equal(api.calls.length, 2); // nothing was sent
    assert.equal((await list(small, 107, at(24 * 60 + 5))).status, 200); // the next day
});

test('of several looks at once one reads the map and the others get what is kept (marked busy) or are asked to wait', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, [caravan('A')]) } });
    const [first, second] = await Promise.all([list(env, 98, at(0)), list(env, 98, at(0))]);
    assert.equal(api.calls.length, 1);
    assert.deepEqual([first.status, second.status].sort(), [200, 503]);
    assert.equal([first, second].find((a) => a.status === 503).body.error, 'map_busy');
    // with an old view in the cache the other run gets that
    assert.equal(await claimLease(env.DB, 'lease:view:list:98', 30_000, at(40)), true);
    const waiting = await list(env, 98, at(40.1));
    assert.deepEqual([waiting.status, waiting.body.stale, waiting.body.caravans.length], [200, 'busy', 1]);
    assert.equal(api.calls.length, 1);
});

test('a scan that was seen to finish makes the kept view old at once, for everybody', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, [caravan('A')], 660) }, jobs: { 7: { status: 'done', progress_pct: 100 } } }); // the last scan is over ten minutes old
    await list(env, 98, at(0));
    await look(env, 'POST', '/update?kid=98', at(0.2), ACTION);
    assert.equal(api.calls.length, 2); // the view and the POST
    await list(env, 98, at(0.4));
    assert.equal(api.calls.length, 2); // a scan going on changes nothing yet
    await look(env, 'GET', '/update?kid=98', at(0.6), ACTION); // followed: done
    api.maps[98] = scannedAt(98, [caravan('A')], 0.6); // and the map has that scan
    await list(env, 98, at(0.8));
    assert.deepEqual(api.calls.map((c) => c.path), ['/v1/map/98?layers=caravans', '/v1/map/98/update', '/v1/map/jobs/7', '/v1/map/98?layers=caravans']);
    await list(env, 98, at(1.5));
    assert.equal(api.calls.length, 4); // and the new view is kept again
});

test('the status of a server is public: a poll of our own server with the action password starts the scan that is due and follows its job for anybody, and asks the tracker for nothing else', async () => {
    const api = mapApi({ jobs: { 7: { status: 'scanning', progress_pct: 40 } } });
    const first = await look(env, 'GET', '/update?kid=127'); // somebody opens the page: the first scan is due at once
    assert.deepEqual([first.body.job.status, first.body.cooldownSec, first.body.nextAutoSec], ['queued', 600, null]); // a scan going has no next one to count down to
    for (const password of [null, VIEW]) {
        const going = await look(env, 'GET', '/update?kid=127', at(0.5), password);
        assert.deepEqual([going.body.job.status, going.body.cooldownSec], ['scanning', 570]);
    }
    assert.deepEqual(api.calls.map((c) => [c.method, c.path]), [['POST', '/v1/map/127/update'], ['GET', '/v1/map/jobs/7']]); // no second start, one look at the job (the other came too soon)
});

test('starting a scan: only the action password, one request of the key, the job comes back, and no second start while it goes', async () => {
    const api = mapApi({});
    for (const [password, status] of [[null, 401], [VIEW, 403]]) assert.equal((await call(env, '/api/caravans/update?kid=98', { method: 'POST', password })).status, status);
    assert.deepEqual(api.calls, []);
    const started = await call(env, '/api/caravans/update?kid=98', { method: 'POST', password: ACTION });
    assert.equal(started.status, 200);
    assert.deepEqual(started.body.job, { status: 'queued', progressPct: 0, queuePosition: 1, etaSec: 30 });
    assert.equal(started.body.cooldownSec, 600);
    const again = await call(env, '/api/caravans/update?kid=98', { method: 'POST', password: ADMIN });
    assert.equal(again.body.job.status, 'queued');
    assert.deepEqual(api.calls.map((c) => [c.method, c.path, c.key]), [['POST', '/v1/map/98/update', 'lap_test']]);
});

test("a scan is not started before the server's ten minutes are over, even once its job is done", async () => {
    const api = mapApi({ jobs: { 7: { status: 'done', progress_pct: 100 } } });
    await look(env, 'POST', '/update?kid=98', at(0), ACTION);
    await look(env, 'GET', '/update?kid=98', at(1), ACTION); // followed: done
    const early = await look(env, 'POST', '/update?kid=98', at(5), ACTION);
    assert.deepEqual([early.body.job.status, early.body.cooldownSec], ['done', 300]);
    assert.deepEqual(api.calls.map((c) => c.method), ['POST', 'GET']);
    api.update[98] = { status: 202, body: { job_id: 8, status: 'queued' } };
    const later = await look(env, 'POST', '/update?kid=98', at(10.5), ACTION);
    assert.deepEqual([later.body.job.status, api.calls.length], ['queued', 3]);
});

test('what the tracker answers to a start: a fresh map, its cooldown, an outage, no Pro key, a limit', async () => {
    const startWith = async (answer) => {
        mapApi({ update: { 98: answer } });
        const result = await look(makeEnv(), 'POST', '/update?kid=98', at(0), ACTION);
        return [result.status, result.body.error ?? result.body.cooldownSec, result.body.problem];
    };
    assert.deepEqual(await startWith({ status: 200, body: { fresh: true, next_update_after_sec: 240 } }), [200, 240, null]);
    assert.deepEqual(await startWith({ status: 429, body: { detail: { error: 'update_cooldown', retry_after_sec: 300 } } }), [200, 300, null]);
    assert.deepEqual(await startWith({ status: 503, body: { detail: { error: 'game_outage' } } }), [200, 0, 'game_outage']);
    assert.deepEqual(await startWith({ status: 403, body: { detail: { error: 'pro_required' } } }), [502, 'pro_required', undefined]);
    assert.deepEqual(await startWith({ status: 429, body: { detail: { error: 'rate_limited' } } }), [502, 'tracker_limit', undefined]);
    assert.deepEqual(await startWith({ status: 202, body: { status: 'queued' } }), [502, 'upstream_changed', undefined]); // a job without an id
    assert.deepEqual(await startWith('down'), [502, 'upstream_failed', undefined]);
});

test('a start that is only a cooldown does not use the key up for the day', async () => {
    const api = mapApi({ update: { 98: { status: 429, body: { detail: { error: 'update_cooldown', retry_after_sec: 300 } } } }, maps: { 100: mapOf(100, []) } });
    await look(env, 'POST', '/update?kid=98', at(0), ACTION);
    assert.equal((await list(env, 100, at(1))).status, 200);
    assert.equal(api.calls.length, 2);
});

test('the job is followed by any request, not faster than once a second, and costs nothing of the key', async () => {
    const api = mapApi({ jobs: { 7: { status: 'scanning', progress_pct: 40 } } });
    await look(env, 'POST', '/update?kid=98', at(0), ACTION);
    const quota = async () => (await env.DB.prepare('SELECT used FROM key_usage').all()).results.map((r) => r.used);
    assert.deepEqual(await quota(), [1]); // the start
    const sixSeconds = (n) => new Date(T0 + 6_000 * n);
    const first = await look(env, 'GET', '/update?kid=98', sixSeconds(1));
    assert.deepEqual([first.body.job.status, first.body.job.progressPct], ['scanning', 40]);
    await look(env, 'GET', '/update?kid=98', new Date(sixSeconds(1).getTime() + 300), VIEW); // 0.3 s later: too soon
    await look(env, 'GET', '/update?kid=98', sixSeconds(2), ACTION);
    assert.deepEqual(api.calls.map((c) => c.path), ['/v1/map/98/update', '/v1/map/jobs/7', '/v1/map/jobs/7']);
    assert.deepEqual(await quota(), [1]); // the job looks were free
});

test('a job nobody follows is given up after three minutes, and the map may be newer then', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, [caravan('A')]) }, jobs: { 7: { status: 'scanning', progress_pct: 10 } } });
    await list(env, 98, at(0));
    await look(env, 'POST', '/update?kid=98', at(1), ACTION);
    assert.equal((await look(env, 'GET', '/update?kid=98', at(2))).body.job.status, 'scanning'); // followed
    assert.equal((await look(env, 'GET', '/update?kid=98', at(5.2))).body.job.status, 'lost'); // nobody asked for 3 minutes
    await list(env, 98, at(5.3));
    assert.equal(api.calls.filter((c) => c.path.startsWith('/v1/map/98?')).length, 2); // read again though it is young
});

test('a scan is not started when the day\'s map budget is used up, and the page is told', async () => {
    const small = makeEnv({ MAP_DAILY_BUDGET: 1 });
    const api = mapApi({ maps: { 98: mapOf(98, []) } });
    await list(small, 98, at(0));
    const refused = await look(small, 'POST', '/update?kid=98', at(1), ACTION);
    assert.deepEqual([refused.status, refused.body], [503, { error: 'map_budget_used' }]);
    assert.equal((await look(small, 'GET', '/update?kid=98', at(1))).body.budgetUsed, true);
    assert.equal(api.calls.length, 1);
});

test('two starts at once send one POST', async () => {
    const api = mapApi({});
    const [a, b] = await Promise.all([look(env, 'POST', '/update?kid=98', at(0), ACTION), look(env, 'POST', '/update?kid=98', at(0), ACTION)]);
    assert.deepEqual([a.status, b.status], [200, 200]);
    assert.equal(api.calls.filter((c) => c.method === 'POST').length, 1);
});

test('the map calls of the day are counted for the Admin page: looks and scans, with the last ones', async () => {
    mapApi({ maps: { 98: mapOf(98, []), 127: citiesOf(127, []) } });
    await list(env, 98, at(0));
    await look(env, 'GET', '/foreigners?kid=127', at(1));
    await look(env, 'POST', '/update?kid=98', at(2), ACTION);
    const { views, scans, recent, day } = JSON.parse((await env.DB.prepare("SELECT json FROM documents WHERE tool = 'map' AND id = 'usage'").first()).json);
    assert.deepEqual([views, scans, day], [2, 1, '2026-12-12']);
    assert.deepEqual(recent.map((r) => [r.what, r.kid]), [['list', 98], ['foreigners', 127], ['scan', 98]]);
});

test('every public route asks the tracker for nothing but one map of an offered server whose kept view has run out', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, []), 100: mapOf(100, []), 127: citiesOf(127, []) } });
    const paths = ['/list?kid=98', '/list?kid=127', '/list?kid=99', '/foreigners?kid=127', '/foreigners?kid=98', '/update?kid=99'];
    for (const round of [0, 1]) {
        for (const path of paths) await look(env, 'GET', path, at(round * 0.5));
        for (const path of ['/api/squads/data', '/api/ranks/latest', '/api/config']) await call(env, path, { password: null });
    }
    assert.deepEqual(api.calls.map((c) => c.path).sort(), ['/v1/map/127?layers=cities,thieves,mechs', '/v1/map/98?layers=caravans']); // once each, the second round was kept
});

test('a scan that finishes soon after the page was loaded still gets its new map: the lease of a finished read is let go', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, [caravan('A')]) }, jobs: { 7: { status: 'done', progress_pct: 100 } } });
    await list(env, 98, at(0)); // the page is loaded
    await look(env, 'POST', '/update?kid=98', at(0.1), ACTION);
    await look(env, 'GET', '/update?kid=98', at(0.3), ACTION); // the scan was quick: done
    api.maps[98] = scannedAt(98, [caravan('A')], 0.3);
    const after = await list(env, 98, at(0.4)); // 24 s after the first read, which held the lease
    assert.deepEqual([after.status, after.body.stale], [200, undefined]);
    assert.equal(api.calls.filter((c) => c.path.startsWith('/v1/map/98?')).length, 2);
});

test('no scan is asked for while the map was scanned less than ten minutes ago, by anybody: the kept view says so, and nothing is sent', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, [], 120) } }); // scanned two minutes before the look
    await list(env, 98, at(0));
    const refused = await look(env, 'POST', '/update?kid=98', at(1), ACTION);
    assert.deepEqual([refused.status, refused.body.job, refused.body.cooldownSec], [200, null, 420]); // 10 min from the scan, which was 3 min ago by now
    assert.equal(api.calls.filter((c) => c.method === 'POST').length, 0);
    assert.equal((await look(env, 'GET', '/update?kid=98', at(2))).body.cooldownSec, 360); // and it stays: the next one waits, and no scan is started by the poll
    assert.equal(api.calls.filter((c) => c.method === 'POST').length, 0);
    await look(env, 'POST', '/update?kid=98', at(8.1), ACTION);
    assert.equal(api.calls.filter((c) => c.method === 'POST').length, 1); // ten minutes after the scan it may be asked for
});

test('a kept view that is old says nothing against a scan: it is asked, and the tracker has the say', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, [], 30) } });
    await list(env, 98, at(0));
    await look(env, 'POST', '/update?kid=98', at(30), ACTION); // the scan of the view was 30 s old, but that was half an hour ago
    assert.equal(api.calls.filter((c) => c.method === 'POST').length, 1);
});

test('a scan that finished but is not in the map yet (the tracker reuses its answers for a while) is asked for again, not faster than every 30 s, until it shows', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, []) }, jobs: { 7: { status: 'done', progress_pct: 100 } } });
    const reads = () => api.calls.filter((c) => c.path.startsWith('/v1/map/98?')).length;
    await list(env, 98, at(0));
    await look(env, 'POST', '/update?kid=98', at(0.1), ACTION);
    await look(env, 'GET', '/update?kid=98', at(0.5), ACTION); // done, seen at T0 + 30 s
    const first = await list(env, 98, at(0.6)); // read again, and it is still the old map (scanned an hour ago)
    assert.deepEqual([first.body.stale, reads()], ['pending', 2]);
    const soon = await list(env, 98, at(0.8)); // 12 s later: not asked again so fast
    assert.deepEqual([soon.body.stale, reads()], ['pending', 2]);
    assert.equal((await list(env, 98, at(1.2))).body.stale, 'pending'); // 36 s after the read: asked, and still old
    assert.equal(reads(), 3);
    api.maps[98] = scannedAt(98, [caravan('A')], 1.5); // now the tracker has it
    const shown = await list(env, 98, at(1.8));
    assert.deepEqual([shown.body.stale, shown.body.caravans.length, reads()], [undefined, 1, 4]);
    await list(env, 98, at(2));
    assert.equal(reads(), 4); // and it is kept again
});

test('a scan that was noticed long after it finished is not waited for: its map was scanned after the job started, whenever it was seen done', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, []) }, jobs: { 7: { status: 'done', progress_pct: 100 } } });
    const reads = () => api.calls.filter((c) => c.path.startsWith('/v1/map/98?')).length;
    await list(env, 98, at(0));
    await look(env, 'POST', '/update?kid=98', at(0.1), ACTION); // started at 6 s
    api.maps[98] = scannedAt(98, [caravan('A')], 0.5); // scanned at 30 s: the new map
    await look(env, 'GET', '/update?kid=98', at(4), ACTION); // nobody looked until four minutes later: done, seen at 4:00
    const shown = await list(env, 98, at(4.1));
    assert.deepEqual([shown.body.stale, shown.body.caravans.length], [undefined, 1]); // not "pending": the scan is in the map
    assert.equal((await list(env, 98, at(4.4))).body.stale, undefined);
    assert.equal(reads(), 2);
});

test('a scan that never shows in the map is waited for ten minutes, not for ever', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, []) }, jobs: { 7: { status: 'done', progress_pct: 100 } } });
    const reads = () => api.calls.filter((c) => c.path.startsWith('/v1/map/98?')).length;
    await list(env, 98, at(0));
    await look(env, 'POST', '/update?kid=98', at(0.1), ACTION);
    await look(env, 'GET', '/update?kid=98', at(0.5), ACTION);
    await list(env, 98, at(0.6));
    assert.equal((await list(env, 98, at(10))).body.stale, 'pending');
    assert.equal((await list(env, 98, at(11))).body.stale, undefined); // ten minutes after it was seen: given up
    const before = reads();
    await list(env, 98, at(11.5));
    assert.equal(reads(), before); // an ordinary kept view again
});

test('a poll without the action password (the view password too) is told so (auto: false), marks nothing as watched and starts no scan, even of a caravan server somebody armed', async () => {
    const api = mapApi({ jobs: { 7: { status: 'scanning', progress_pct: 40 } } });
    for (const password of [null, VIEW]) {
        for (const query of ['?kid=127', '?kid=127&auto=1', '?kid=98&auto=1']) {
            const answer = await look(env, 'GET', `/update${query}`, at(0), password);
            assert.deepEqual([answer.status, answer.body.auto, answer.body.job], [200, false, null], `${password} ${query}`);
        }
    }
    assert.deepEqual(api.calls, []); // nothing was started or looked at
    assert.equal((await look(env, 'GET', '/update?kid=127')).body.auto, true); // the first poll with the password starts the first scan
    assert.deepEqual(posts(api), [['/v1/map/127/update', 'lap_test']]);
    // a public poll does not start the scan that is due for a server the action password's polls watch
    await look(env, 'GET', '/update?kid=127&auto=1', at(10.5));
    const before = posts(api).length;
    await look(env, 'GET', '/update?kid=127', at(21), null);
    assert.equal(posts(api).length, before);
    assert.equal((await look(env, 'POST', '/update?kid=127', at(21), ACTION)).body.auto, true); // the button's own answer
});

// ---- the scans the Worker starts by itself, for the servers somebody has a page open on -----------------------------------------------

const posts = (api) => api.calls.filter((c) => c.method === 'POST').map((c) => [c.path, c.key]);
// what the pages send: `auto=1`, which a caravan server only counts once a scan of it was started by hand
const poll = (env, kid, minutes, password = ACTION) => look(env, 'GET', `/update?kid=${kid}&auto=1`, at(minutes), password);

test('nobody is scanned for unless somebody polls: the looks at a map start no scan, however stale it is', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, []), 127: citiesOf(127, []) } });
    for (const minutes of [0, 30, 60]) {
        await list(env, 98, at(minutes));
        await look(env, 'GET', '/foreigners?kid=127', at(minutes));
    }
    assert.deepEqual(posts(api), []);
});

test('the first poll of a page starts the scan at once, whoever it is: the job is followed by every poll after, and no second scan starts while it goes', async () => {
    const api = mapApi({ jobs: { 7: { status: 'scanning', progress_pct: 30 } } });
    const first = await poll(env, 127, 0);
    assert.deepEqual([first.body.job.status, first.body.nextAutoSec], ['queued', null]);
    assert.deepEqual(posts(api), [['/v1/map/127/update', 'lap_test']]);
    const second = await poll(env, 127, 0.5, ADMIN);
    assert.deepEqual([second.body.job.status, second.body.job.progressPct], ['scanning', 30]);
    assert.equal(posts(api).length, 1);
});

test('once the scan is done the next one comes ten minutes after it, with two keys as with one (the kingdom\'s gap), and the countdown says when', async () => {
    const one = mapApi({ jobs: { 7: { status: 'done', progress_pct: 100 } } });
    await poll(env, 127, 0);
    const done = await poll(env, 127, 1);
    assert.deepEqual([done.body.job.status, done.body.nextAutoSec], ['done', 540]); // the key's ten minutes from the start
    await poll(env, 127, 9.9);
    assert.equal(posts(one).length, 1);
    await poll(env, 127, 10.1);
    assert.equal(posts(one).length, 2);

    const two = mapApi({ jobs: { 7: { status: 'done', progress_pct: 100 } } });
    const both = makeEnv({ LAT_API_KEYS: 'k1,k2', PRO_DAILY_BUDGET: 900 });
    await poll(both, 127, 0);
    const wait = await poll(both, 127, 1);
    assert.deepEqual([wait.body.nextAutoSec], [540]); // the kingdom's ten minutes from the start, a second key being free doesn't shorten it
    await poll(both, 127, 5.1);
    assert.equal(posts(two).length, 1);
    await poll(both, 127, 10.1);
    assert.deepEqual(posts(two), [['/v1/map/127/update', 'k1'], ['/v1/map/127/update', 'k2']]);
});

test('the button is refused with a countdown while no key may scan, though the kingdom is free again', async () => {
    const api = mapApi({ jobs: { 7: { status: 'done', progress_pct: 100 } } });
    await poll(env, 127, 0);
    await poll(env, 127, 1);
    const early = await look(env, 'POST', '/update?kid=127', at(5.5), ACTION);
    assert.deepEqual([early.status, early.body.cooldownSec, early.body.job.status], [200, 270, 'done']);
    assert.equal(posts(api).length, 1);
    await look(env, 'POST', '/update?kid=127', at(10.1), ACTION);
    assert.equal(posts(api).length, 2);
});

/**
 * Home and server 98 are both watched while the key's slot is taken by the first scan (home's, the only server watched then); `homeAge` and
 * `otherAge` are how old their maps are. Returns what the slot after went to, and what the countdown of 98 said while waiting for it.
 */
async function secondSlot({ homeAge, otherAge }) {
    const own = makeEnv();
    const api = mapApi({
        maps: { 98: mapOf(98, [], otherAge), 127: { ...citiesOf(127, [], []), scanned_at: seconds(T0) - homeAge, age_sec: homeAge } },
        jobs: { 7: { status: 'done', progress_pct: 100 } },
    });
    await list(own, 98, at(0));
    await look(own, 'GET', '/foreigners?kid=127', at(0));
    await look(own, 'POST', '/update?kid=98', at(0.05), ACTION); // the first scan, by hand: it takes the key's slot and starts the automatic ones for 98
    let waiting;
    for (let minutes = 0.6; minutes < 10; minutes += 0.5) {
        const seen = await poll(own, 98, minutes);
        await poll(own, 127, minutes);
        if (Math.abs(minutes - 5.1) < 0.01) waiting = seen; // five minutes in
    }
    await poll(own, 98, 10.1);
    await poll(own, 127, 10.1);
    return { scans: posts(api).map(([path]) => path), waiting };
}

test('of two watched servers the one whose map is older gets the slot, home on a tie, and the other one waits one slot more behind home', async () => {
    const homeOlder = await secondSlot({ homeAge: 3600, otherAge: 600 });
    assert.deepEqual(homeOlder.scans, ['/v1/map/98/update', '/v1/map/127/update']);
    assert.equal(homeOlder.waiting.body.behindHome, true); // 98 comes after home's scan: the slot at 10.05 minutes and one more
    assert.equal(homeOlder.waiting.body.nextAutoSec, 897);
    const otherOlder = await secondSlot({ homeAge: 600, otherAge: 3600 });
    assert.deepEqual(otherOlder.scans, ['/v1/map/98/update', '/v1/map/98/update']);
    assert.deepEqual([otherOlder.waiting.body.behindHome, otherOlder.waiting.body.nextAutoSec], [false, 297]);
    const tie = await secondSlot({ homeAge: 900, otherAge: 900 });
    assert.deepEqual(tie.scans, ['/v1/map/98/update', '/v1/map/127/update']);
});

test('a key without a Pro membership is taken out for the day, and the other one scans', async () => {
    const api = mapApi({ update: { 127: (call) => (call.key === 'k1' ? { status: 403, body: { detail: { error: 'pro_required' } } } : { status: 202, body: { job_id: 7, status: 'queued' } }) } });
    const both = makeEnv({ LAT_API_KEYS: 'k1,k2', PRO_DAILY_BUDGET: 900 });
    const failed = await poll(both, 127, 0); // k1 has the first slot
    assert.deepEqual([failed.status, failed.body.job], [200, null]);
    assert.deepEqual(posts(api), [['/v1/map/127/update', 'k1']]);
    await poll(both, 127, 0.5); // the server is left alone for a minute
    assert.equal(posts(api).length, 1);
    await poll(both, 127, 1.1);
    assert.deepEqual(posts(api), [['/v1/map/127/update', 'k1'], ['/v1/map/127/update', 'k2']]);
});

test('MAP_KEYS names the keys that have Pro: only those start scans', async () => {
    const api = mapApi({});
    const some = makeEnv({ LAT_API_KEYS: 'k1,k2', PRO_DAILY_BUDGET: 900, MAP_KEYS: '1' });
    await poll(some, 127, 0);
    assert.deepEqual(posts(api), [['/v1/map/127/update', 'k2']]);
});

test('no scan starts by itself when the budget of the day is used up, and the poll says so', async () => {
    const api = mapApi({});
    const none = makeEnv({ MAP_DAILY_BUDGET: 0 });
    const answer = await poll(none, 127, 0);
    assert.deepEqual([answer.body.budgetUsed, answer.body.nextAutoSec], [true, null]);
    assert.deepEqual(posts(api), []);
});

test('a failed start is not asked again for a minute, and an outage is waited out', async () => {
    const api = mapApi({ update: { 127: { status: 502, body: { error: 'x' } } } });
    await poll(env, 127, 0);
    await poll(env, 127, 0.5);
    assert.equal(posts(api).length, 1);
    api.update[127] = { status: 503, body: { detail: { error: 'game_outage' } } };
    await poll(env, 127, 1.1);
    const outage = await poll(env, 127, 2);
    assert.deepEqual([outage.body.problem, posts(api).length], ['game_outage', 2]); // asked once more, then the outage is waited out
    await poll(env, 127, 4);
    assert.equal(posts(api).length, 2);
});

test("after a scan the map is read from the address the job names (map_url) while the usual read still gives the old map; an address elsewhere is never used", async () => {
    const api = mapApi({ maps: { 98: mapOf(98, [caravan('A')]) }, jobs: { 7: { status: 'done', progress_pct: 100, map_url: '/v1/map/98?v=new' } } });
    const reads = () => api.calls.filter((c) => c.path.startsWith('/v1/map/98?')).map((c) => c.path);
    await list(env, 98, at(0));
    await look(env, 'POST', '/update?kid=98', at(0.1), ACTION);
    await look(env, 'GET', '/update?kid=98', at(0.5)); // the job is done
    const first = await list(env, 98, at(0.6));
    assert.deepEqual(reads(), ['/v1/map/98?layers=caravans', '/v1/map/98?v=new&layers=caravans']); // the second read was from map_url
    assert.equal(first.body.stale, 'pending'); // (the mock gives the same old map from both)

    const other = makeEnv();
    const api2 = mapApi({ maps: { 98: mapOf(98, []) }, jobs: { 7: { status: 'done', progress_pct: 100, map_url: 'https://evil.example/v1/map/98' } } });
    await list(other, 98, at(0));
    await look(other, 'POST', '/update?kid=98', at(0.1), ACTION);
    await look(other, 'GET', '/update?kid=98', at(0.5));
    await list(other, 98, at(0.6));
    assert.deepEqual(api2.calls.filter((c) => c.path.startsWith('/v1/map/98?')).map((c) => c.path), ['/v1/map/98?layers=caravans', '/v1/map/98?layers=caravans']);
    assert.equal(api2.calls.some((c) => c.path.includes('evil')), false);
});

test('a caravan server is scanned by itself only after a first scan by hand, and only for the page that asks for it', async () => {
    const api = mapApi({ jobs: { 7: { status: 'done', progress_pct: 100 } } });
    for (const query of ['', '&auto=1']) {
        const manual = await look(env, 'GET', `/update?kid=98${query}`, at(0));
        assert.deepEqual([manual.body.manual, manual.body.nextAutoSec, manual.body.job], [true, null, null], query); // a first visit: manual
    }
    assert.deepEqual(posts(api), []);
    const started = await look(env, 'POST', '/update?kid=98', at(0.1), ACTION); // the button
    assert.deepEqual([started.body.manual, started.body.job.status], [false, 'queued']);
    const running = await poll(env, 98, 1);
    assert.deepEqual([running.body.manual, running.body.nextAutoSec], [false, 546]); // from here on the timer runs
    const unasked = await look(env, 'GET', '/update?kid=98', at(2)); // a page that opened it afresh asks without auto=1: manual for it
    assert.deepEqual([unasked.body.manual, unasked.body.nextAutoSec], [true, null]);
    await poll(env, 98, 10.2);
    assert.equal(posts(api).length, 2); // the second scan came by itself
    const other = await poll(env, 100, 10.3); // another server is not armed by it
    assert.deepEqual([other.body.manual, other.body.nextAutoSec], [true, null]);
    assert.equal(posts(api).length, 2);
});

test('the arming of a caravan server runs out half an hour after its last poll: a page that comes back to it later is manual again', async () => {
    const api = mapApi({ jobs: { 7: { status: 'done', progress_pct: 100 } } });
    await look(env, 'POST', '/update?kid=98', at(0), ACTION);
    await poll(env, 98, 1);
    assert.equal((await poll(env, 98, 25)).body.manual, false); // a tab that was hidden for a while
    const late = await poll(env, 98, 25 + 31);
    assert.deepEqual([late.body.manual, late.body.nextAutoSec], [true, null]);
    assert.equal(posts(api).length >= 1, true);
    const before = posts(api).length;
    await poll(env, 98, 25 + 32);
    assert.equal(posts(api).length, before); // and nothing is scanned
});

test('a map is read only with a key that has Pro: MAP_KEYS limits it, and a key that answers pro_required is left out for the day', async () => {
    const reads = (api) => api.calls.filter((c) => c.method === 'GET').map((c) => c.key);
    const some = makeEnv({ LAT_API_KEYS: 'k1,k2', PRO_DAILY_BUDGET: 900, MAP_KEYS: '1' });
    const listed = mapApi({ maps: { 127: citiesOf(127, []) } });
    assert.equal((await look(some, 'GET', '/foreigners?kid=127', at(0))).status, 200);
    assert.deepEqual(reads(listed), ['k2']);

    const api = mapApi({ maps: { 127: (call) => (call.key === 'k1' ? { status: 403, body: { detail: { error: 'pro_required' } } } : citiesOf(127, [])) } });
    const both = makeEnv({ LAT_API_KEYS: 'k1,k2', PRO_DAILY_BUDGET: 900 });
    const failed = await look(both, 'GET', '/foreigners?kid=127', at(0)); // k1 has the most left and is tried first
    assert.deepEqual([failed.status, failed.body.error], [502, 'pro_required']);
    const next = await look(both, 'GET', '/foreigners?kid=127', at(1)); // k1 is out for the day
    assert.equal(next.status, 200);
    assert.deepEqual(reads(api), ['k1', 'k2']);
});

test('Player Watch\'s scan is followed in the same run while it takes (waitMs), and left to the next run without waiting', async () => {
    const jobs = (api) => api.calls.filter((c) => c.path === '/v1/map/jobs/7').length;
    const waited = [];
    const api = mapApi({ jobs: { 7: { status: 'done', progress_pct: 100 } } });
    await scanForWatch(env, 127, at(0), { waitMs: 60_000, sleep: async (ms) => waited.push(ms) });
    assert.deepEqual(posts(api), [['/v1/map/127/update', 'lap_test']]);
    assert.equal(jobs(api), 1); // seen done after one wait
    assert.equal(waited.length, 1);

    const lazy = mapApi({ jobs: { 7: { status: 'done', progress_pct: 100 } } });
    await scanForWatch(makeEnv(), 127, at(0), { waitMs: 0 });
    assert.equal(jobs(lazy), 0); // not followed: the next run does it
});
