import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { claimLease } from '../../src/tracker/cache.js';
import { handle } from '../../src/tools/caravans/index.js';
import { putDoc } from '../../src/db.js';
import { ACTION, call, isolate, makeEnv, mapApi } from '../helpers.js';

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

test('an unknown route is not found, and only GET reads the views', async () => {
    mapApi({ maps: { 98: mapOf(98, []) } });
    assert.equal((await look(env, 'GET', '/nothing?kid=98')).status, 404);
    assert.equal((await look(env, 'POST', '/list?kid=98')).status, 404);
    assert.equal((await look(env, 'GET', '/update?kid=127')).status, 404); // the scans are the map tool's (/api/map/update)
    assert.equal((await call(env, '/api/caravans/list?kid=98', { password: null, method: 'PUT' })).status, 404);
});

test('only the offered servers are looked at, and any other is refused with no cache read and no request to the tracker', async () => {
    const api = mapApi({ maps: { 98: mapOf(98, []), 127: citiesOf(127, []) } });
    for (const query of ['?kid=127', '?kid=99', '?kid=9999', '?kid=0', '?kid=abc', '?kid=1e2', '?kid=', '']) {
        const answer = await look(env, 'GET', `/list${query}`);
        assert.deepEqual([answer.status, answer.body], [400, { error: 'server_not_offered' }], query);
    }
    for (const [route, kid] of [['foreigners', 98], ['foreigners', 99], ['foreigners', 'x']]) {
        assert.equal((await look(env, 'GET', `/${route}?kid=${kid}`)).body.error, 'server_not_offered', `${route} ${kid}`);
    }
    assert.deepEqual(api.calls, []); // nothing was asked of the tracker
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
    assert.deepEqual(api.calls.map((c) => c.path), ['/v1/map/127?layers=cities,thieves,mechs,royal_city', '/v1/map/98?layers=caravans']);
});

test('the visitors are the home server of the profile, so a move to another server follows it', async () => {
    const api = mapApi({ maps: { 88: citiesOf(88, [city(1, 'Guest', 87)]) } });
    await putDoc(env.DB, 'plunder', 'state', { me: { nick: 'Klingo', abbr: 'SoIM', kid: 88, x: 5, y: 6 }, targets: {} });
    assert.equal((await look(env, 'GET', '/foreigners?kid=127')).body.error, 'server_not_offered');
    assert.equal((await look(env, 'GET', '/foreigners?kid=88')).body.players.length, 1);
    assert.deepEqual(api.calls.map((c) => c.path), ['/v1/map/88?layers=cities,thieves,mechs,royal_city']);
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
