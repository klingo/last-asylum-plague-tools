import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getDoc, putDoc } from '../../src/db.js';
import { refreshAll, refreshBase } from '../../src/tools/plunder/index.js';
import { MAX_TARGETS, REFRESH_COOLDOWN } from '../../src/tools/plunder/watchlist.js';
import { call, isolate, makeEnv } from '../helpers.js';

isolate();

const NOON = new Date('2026-12-05T12:00:00Z');
const minutes = (date, n) => new Date(date.getTime() + n * 60_000);

/**
 * A world the tracker answers from: `pos` maps uid > [x, y] (500 + uid, 400 + uid unless set), `names` maps a name >
 * uid, `status` uid > an error status to answer with, `calls` records every request path, `keys` the API key sent.
 */
function world({ names = { Me: 1, Anna: 2, Bob: 3 }, ids = [1, 2, 3] } = {}) {
    const w = { names, ids, pos: {}, abbr: {}, status: {}, calls: [], keys: [], remaining: '900' };
    const profile = (uid) => ({
        uid,
        nick: Object.keys(w.names).find((name) => w.names[name] === uid) ?? `P${uid}`,
        shielding: 0,
        x: w.pos[uid]?.[0] ?? 500 + uid,
        y: w.pos[uid]?.[1] ?? 400 + uid,
        sid: 127,
        union_abbr: uid in w.abbr ? w.abbr[uid] : 'STBF',
        power: 100_000_000,
        map_updated_at: Date.now() / 1000 - 3600,
    });
    globalThis.fetch = async (url, init = {}) => {
        const { pathname } = new URL(url);
        w.calls.push(pathname);
        w.keys.push(init.headers['X-API-Key']);
        const reply = (status, body) =>
            new Response(typeof body === 'string' ? body : JSON.stringify(body), {
                status,
                headers: { 'x-ratelimit-remaining': w.remaining },
            });
        const byName = pathname.match(/^\/v1\/players\/127\/(.+)$/);
        if (byName) {
            const uid = w.names[decodeURIComponent(byName[1])];
            return uid === undefined ? reply(404, { detail: 'not_found' }) : reply(200, profile(uid));
        }
        const byId = pathname.match(/^\/v1\/players\/(\d+)$/);
        if (byId) {
            const uid = Number(byId[1]);
            if (w.status[uid]) return reply(w.status[uid], w.status[uid] === 502 ? 'error code: 502' : { detail: 'x' });
            return w.ids.includes(uid) || uid > 1_000_000_000 ? reply(200, profile(uid)) : reply(404, { detail: 'not_found' });
        }
        return reply(404, {});
    };
    return w;
}


/** One request of the Plunder Watch's routes, with the action password. */
const api = (env, method, path, { body } = {}) => call(env, path, { method, body });

const state = (env) => getDoc(env.DB, 'plunder', 'state');

/** A run of the daily refresh that finds nothing in the shared cache. */
function fresh(env, now) {
    env.DB.sqlite.exec('DELETE FROM tracker_cache');
    return refreshAll(env, now);
}

test('adding a player by name looks them up once and lists them', async () => {
    const w = world();
    const env = makeEnv();
    const { status, body } = await api(env, 'POST', '/api/plunder/targets', { body: { query: ' Anna ' } });
    assert.equal(status, 200);
    assert.equal(body.targets.length, 1);
    assert.deepEqual([body.targets[0].uid, body.targets[0].nick, body.targets[0].x, body.targets[0].y], ['2', 'Anna', 502, 402]);
    assert.deepEqual(w.calls, ['/v1/players/127/Anna']);
    assert.deepEqual(w.keys, ['lap_test']);
    assert.equal((await state(env)).targets['2'].ratio, null);
});

test('adding by a player id looks the id up, and a second add of the same id costs no request', async () => {
    const w = world();
    const env = makeEnv();
    assert.equal((await api(env, 'POST', '/api/plunder/targets', { body: { query: '114812657791' } })).status, 200);
    assert.deepEqual(w.calls, ['/v1/players/114812657791']);
    const again = await api(env, 'POST', '/api/plunder/targets', { body: { query: '114812657791' } });
    assert.deepEqual([again.status, again.body.error], [409, 'exists']);
    assert.equal(w.calls.length, 1);
});

test('adding a name that is already listed is refused after the lookup (the name is not an id)', async () => {
    world();
    const env = makeEnv();
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna' } });
    const again = await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna' } });
    assert.deepEqual([again.status, again.body.error], [409, 'exists']);
});

test('adding: an empty text, a player not found, a rejected key, a used up limit and a failing tracker', async () => {
    const w = world();
    let env = makeEnv();
    assert.equal((await api(env, 'POST', '/api/plunder/targets', { body: { query: '  ' } })).body.error, 'bad_query');
    assert.equal((await api(env, 'POST', '/api/plunder/targets', { body: 'oops' })).body.error, 'bad_query');
    const missing = await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Ghost' } });
    assert.deepEqual([missing.status, missing.body.error], [404, 'not_found']);
    w.status[111111111] = 401;
    assert.equal((await api(env, 'POST', '/api/plunder/targets', { body: { query: '111111111' } })).body.error, 'tracker_rejected');
    env = makeEnv(); // a used up key stays out for the day
    w.status[111111111] = 429;
    const limited = await api(env, 'POST', '/api/plunder/targets', { body: { query: '111111111' } });
    assert.deepEqual([limited.status, limited.body], [502, { error: 'tracker_limit', upstream: 429 }]); // the tracker said so
    env = makeEnv();
    w.status[111111111] = 502;
    const down = await api(env, 'POST', '/api/plunder/targets', { body: { query: '111111111' } });
    assert.deepEqual([down.status, down.body], [502, { error: 'lookup_failed', upstream: 502 }]);
    const sent = w.calls.length;
    const none = await api(makeEnv({ PRO_DAILY_BUDGET: 0 }), 'POST', '/api/plunder/targets', { body: { query: '111111111' } });
    assert.deepEqual([none.status, none.body, w.calls.length], [502, { error: 'keys_used_up' }, sent]); // our own budget: nothing was sent
    assert.deepEqual((await state(env))?.targets ?? {}, {});
});

test('adding without a LAT_API_KEYS says so', async () => {
    world();
    const result = await api(makeEnv({ LAT_API_KEYS: '' }), 'POST', '/api/plunder/targets', { body: { query: 'Anna' } });
    assert.deepEqual([result.status, result.body.error], [500, 'no_key']);
});

test('the list has a limit, checked before any request is spent', async () => {
    const w = world();
    const env = makeEnv();
    const targets = {};
    for (let i = 0; i < MAX_TARGETS; i++) targets[`2000000${i}`] = { uid: `2000000${i}`, nick: `T${i}`, x: i, y: i, kid: 127 };
    await putDoc(env.DB, 'plunder', 'state', { targets });
    const result = await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna' } });
    assert.deepEqual([result.status, result.body.error], [400, 'full']);
    assert.equal(w.calls.length, 0);
});

test('removing a target; an unknown one is a 404', async () => {
    world();
    const env = makeEnv();
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna' } });
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Bob' } });
    const removed = await api(env, 'DELETE', '/api/plunder/targets/2');
    assert.deepEqual(removed.body.targets.map((t) => t.nick), ['Bob']);
    assert.deepEqual(Object.keys((await state(env)).targets), ['3']);
    assert.equal((await api(env, 'DELETE', '/api/plunder/targets/2')).status, 404);
});

test('the share is read-only: there is no route to change it', async () => {
    world();
    const env = makeEnv();
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna', amounts: { grain: 1, timber: 1, herb: 2 } } });
    const body = { grain: 100, timber: 0, herb: 0 };
    assert.equal((await api(env, 'PUT', '/api/plunder/targets/2/ratio', { body })).status, 404);
    assert.equal((await api(env, 'PUT', '/api/plunder/targets/2', { body })).status, 404);
    assert.equal((await api(env, 'POST', '/api/plunder/targets/2', { body })).status, 404);
    assert.deepEqual((await state(env)).targets['2'].ratio, { grain: 25, timber: 25, herb: 50 });
});

test('a refresh reads the base and every target, sorts by distance and keeps the share', async () => {
    const w = world();
    const env = makeEnv();
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna' } });
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Bob', amounts: { grain: 1, timber: 1, herb: 8 } } });
    w.pos[2] = [900, 900];
    w.pos[3] = [505, 405];
    w.calls.length = 0;
    const result = await fresh(env, NOON);
    assert.deepEqual(result, { ok: true, stopped: null, read: 2, failed: 0, failures: [] });
    assert.deepEqual(w.calls.sort(), ['/v1/players/127/Me', '/v1/players/2', '/v1/players/3']);
    const saved = await state(env);
    assert.deepEqual([saved.me.uid, saved.me.x, saved.meName], ['1', 501, 'Me']);
    assert.deepEqual([saved.targets['2'].x, saved.targets['2'].moved.x], [900, 502]);
    assert.deepEqual(saved.targets['3'].ratio, { grain: 10, timber: 10, herb: 80 });
    assert.equal(saved.refreshedAt, NOON.toISOString());
    const list = await api(env, 'GET', '/api/plunder/list');
    assert.deepEqual(list.body.targets.map((t) => t.nick), ['Bob', 'Anna']);
    assert.ok(list.body.targets[0].distance < list.body.targets[1].distance);
});

test('the base is looked up by name once, then by its id; a changed ME is looked up by name again', async () => {
    const w = world({ names: { Me: 1, Other: 4 }, ids: [1, 4] });
    const env = makeEnv();
    await fresh(env, NOON);
    assert.deepEqual(w.calls, ['/v1/players/127/Me']);
    w.calls.length = 0;
    await fresh(env, minutes(NOON, 10));
    assert.deepEqual(w.calls, ['/v1/players/1']);
    w.calls.length = 0;
    await fresh({ ...env, ME: 'Other' }, minutes(NOON, 20));
    assert.deepEqual(w.calls, ['/v1/players/127/Other']);
    assert.deepEqual([(await state(env)).me.uid, (await state(env)).meName], ['4', 'Other']);
});

test('a failed profile keeps its old entry and is marked; the others are refreshed', async () => {
    const w = world();
    const env = makeEnv();
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna' } });
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Bob' } });
    w.status[2] = 502;
    w.pos[3] = [700, 700];
    const run = await fresh(env, NOON);
    assert.deepEqual(run.failures, [{ uid: '2', nick: 'Anna', status: 502, answer: 'error code: 502' }]); // what the tracker said, for the admin page
    const saved = await state(env);
    assert.deepEqual([saved.targets['2'].x, saved.targets['2'].failed_at], [502, NOON.toISOString()]);
    assert.deepEqual([saved.targets['3'].x, saved.targets['3'].failed_at], [700, null]);
    delete w.status[2];
    await fresh(env, minutes(NOON, 10));
    assert.equal((await state(env)).targets['2'].failed_at, null);
});

test('a rejected key or a used up limit stops the run and leaves the rest as it was', async () => {
    const w = world();
    const env = makeEnv();
    for (const name of ['Anna', 'Bob']) await api(env, 'POST', '/api/plunder/targets', { body: { query: name } });
    w.status[2] = 429;
    w.pos[3] = [700, 700];
    w.calls.length = 0;
    // both targets are in one batch of five, so Bob is asked in parallel; a later batch would not be
    const result = await fresh(env, NOON);
    assert.equal(result.stopped, 429);
    assert.equal((await state(env)).targets['2'].failed_at, NOON.toISOString());
});

test('a run stopped by a 401 sends no further batch', async () => {
    const w = world();
    const env = makeEnv();
    const targets = {};
    for (let i = 0; i < 12; i++) targets[`${i + 10}`] = { uid: `${i + 10}`, nick: `T${i}`, x: i, y: i, kid: 127 };
    await putDoc(env.DB, 'plunder', 'state', { targets });
    for (let i = 0; i < 12; i++) w.status[i + 10] = 401;
    w.ids = Array.from({ length: 12 }, (_, i) => i + 10);
    w.calls.length = 0;
    const result = await fresh(env, NOON);
    assert.equal(result.stopped, 401);
    // the base and four targets went out together; the 401 stopped the rest
    assert.equal(w.calls.length, 5);
});

test('a target added and one removed while a refresh runs are not lost', async () => {
    const w = world({ names: { Me: 1, Anna: 2, Bob: 3, Cleo: 4 }, ids: [1, 2, 3, 4] });
    const env = makeEnv();
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna' } });
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Bob' } });
    const inner = globalThis.fetch;
    let once = true;
    globalThis.fetch = async (url, init) => {
        if (once && new URL(url).pathname === '/v1/players/2') {
            once = false;
            await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Cleo', amounts: { grain: 1, timber: 2, herb: 97 } } });
            await api(env, 'DELETE', '/api/plunder/targets/3');
        }
        return inner(url, init);
    };
    w.pos[2] = [600, 600];
    await fresh(env, NOON);
    const saved = await state(env);
    assert.deepEqual(Object.keys(saved.targets).sort(), ['2', '4']);
    assert.equal(saved.targets['2'].x, 600);
    assert.deepEqual(saved.targets['4'].ratio, { grain: 1, timber: 2, herb: 97 });
});

test('the manual refresh is refused during the cooldown and allowed after it', async () => {
    const w = world();
    const env = makeEnv();
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna' } });
    await fresh(env, new Date());
    const refused = await api(env, 'POST', '/api/plunder/refresh');
    assert.equal(refused.status, 429);
    assert.equal(refused.body.error, 'cooldown');
    assert.equal(refused.body.targets.length, 1);
    assert.ok(refused.body.nextRefreshAllowedAt > new Date().toISOString());
    // an attempt older than the cooldown
    const saved = await state(env);
    saved.lastAttemptAt = new Date(Date.now() - REFRESH_COOLDOWN - 1000).toISOString();
    await putDoc(env.DB, 'plunder', 'state', saved);
    env.DB.sqlite.exec('UPDATE tracker_cache SET fetched_at = fetched_at - 600000');
    w.calls.length = 0;
    const allowed = await api(env, 'POST', '/api/plunder/refresh');
    assert.equal(allowed.status, 200);
    assert.ok(w.calls.length >= 2);
    assert.equal(allowed.body.targets.length, 1);
});

test('a manual refresh without a key is an error', async () => {
    world();
    const result = await api(makeEnv({ LAT_API_KEYS: '' }), 'POST', '/api/plunder/refresh');
    assert.deepEqual([result.status, result.body.error], [500, 'no_key']);
});

test('a target in another kingdom has no distance and is listed last', async () => {
    const w = world();
    const env = makeEnv();
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna' } });
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Bob' } });
    await fresh(env, NOON);
    const saved = await state(env);
    saved.targets['2'].kid = 99;
    await putDoc(env.DB, 'plunder', 'state', saved);
    const list = await api(env, 'GET', '/api/plunder/list');
    assert.deepEqual(list.body.targets.map((t) => [t.nick, t.distance === null]), [['Bob', false], ['Anna', true]]);
    void w;
});

test('adding with the amounts a player holds keeps only their share', async () => {
    world();
    const env = makeEnv();
    const amounts = { grain: 6_000_000, timber: 3_000_000, herb: 1_000_000 };
    const { status, body } = await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna', amounts } });
    assert.equal(status, 200);
    assert.deepEqual(body.targets[0].ratio, { grain: 60, timber: 30, herb: 10 });
    const saved = (await state(env)).targets['2'];
    assert.deepEqual(saved.ratio, { grain: 60, timber: 30, herb: 10 });
    assert.ok(!JSON.stringify(saved).includes('6000000'), 'the amounts are not kept');
});

test('bad amounts are refused before any request is spent', async () => {
    const w = world();
    const env = makeEnv();
    for (const amounts of [{ grain: 0, timber: 0, herb: 0 }, { grain: -1, timber: 2, herb: 3 }, { grain: null, timber: 2, herb: 3 }, 'lots']) {
        const result = await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna', amounts } });
        assert.deepEqual([result.status, result.body.error], [400, 'bad_amounts']);
    }
    assert.equal(w.calls.length, 0);
    // without amounts (or null) the player is added with no share
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna', amounts: null } });
    assert.equal((await state(env)).targets['2'].ratio, null);
});

test('a refresh keeps the share set when adding', async () => {
    world();
    const env = makeEnv();
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna', amounts: { grain: 1, timber: 0, herb: 1 } } });
    await fresh(env, NOON);
    assert.deepEqual((await state(env)).targets['2'].ratio, { grain: 50, timber: 0, herb: 50 });
});

test('a refresh marks a target who joined an alliance since they were added, and clears it when they leave', async () => {
    const w = world();
    const env = makeEnv();
    w.abbr[2] = '';
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna' } });
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Bob' } });
    assert.equal((await state(env)).targets['2'].alliance_joined_at, null);
    w.abbr[2] = 'NML';
    await fresh(env, NOON);
    const marked = (await api(env, 'GET', '/api/plunder/list')).body.targets;
    assert.deepEqual(marked.map((t) => [t.nick, t.alliance_joined_at]), [['Anna', NOON.toISOString()], ['Bob', null]]);
    w.abbr[2] = '';
    await fresh(env, minutes(NOON, 10));
    assert.equal((await state(env)).targets['2'].alliance_joined_at, null);
});

test('a profile another tool read costs nothing within the hour; the button takes none older than its cooldown', async () => {
    const w = world();
    const env = makeEnv();
    await api(env, 'POST', '/api/plunder/targets', { body: { query: 'Anna' } });
    await refreshAll(env, new Date()); // reads Anna's id and the own base
    w.calls.length = 0;
    await refreshAll(env, minutes(new Date(), 30));
    assert.deepEqual(w.calls, ['/v1/players/1']); // the base is asked by id from now on; Anna comes from the cache
    w.calls.length = 0;
    await refreshAll(env, minutes(new Date(), 40), REFRESH_COOLDOWN);
    assert.deepEqual(w.calls.sort(), ['/v1/players/1', '/v1/players/2']);
});

test('a refresh stays within a free Worker\'s 50 database queries', async () => {
    const w = world({ ids: Array.from({ length: 60 }, (_, i) => i + 1) });
    const env = makeEnv();
    const targets = {};
    for (let i = 0; i < MAX_TARGETS; i++) targets[i + 10] = { uid: String(i + 10), nick: `T${i}`, x: i, y: i, kid: 127 };
    await putDoc(env.DB, 'plunder', 'state', { targets });
    env.DB.queries = 0;
    const result = await refreshAll(env, NOON);
    assert.equal(w.calls.length, MAX_TARGETS); // a free Worker's 50 requests
    assert.equal(result.baseLeft, true);
    assert.ok(env.DB.queries <= 10, String(env.DB.queries));
});

test('the base of a full list is read in a run of its own', async () => {
    const w = world({ ids: Array.from({ length: 60 }, (_, i) => i + 1) });
    const env = makeEnv();
    const targets = {};
    for (let i = 0; i < MAX_TARGETS; i++) targets[i + 10] = { uid: String(i + 10), nick: `T${i}`, x: i, y: i, kid: 127 };
    await putDoc(env.DB, 'plunder', 'state', { targets });
    assert.deepEqual(await refreshBase(env, NOON), { stopped: null });
    assert.deepEqual(w.calls, ['/v1/players/127/Me']);
    assert.equal((await state(env)).me.uid, '1');
    const answer = await api(env, 'POST', '/api/plunder/refresh/base');
    assert.deepEqual([answer.status, answer.body.me.uid], [200, '1']);
});

test('a list with room left needs no second run for the base', async () => {
    const w = world();
    const env = makeEnv();
    assert.deepEqual(await refreshBase(env, NOON), { stopped: null });
    assert.deepEqual(w.calls, []);
});
