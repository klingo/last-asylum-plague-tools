import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import worker, { runTick } from '../src/index.js';

const NOON = new Date('2026-11-30T12:00:00Z');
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
 * A world the tracker and Discord answer from: `shield` maps uid > shielding, `abbr` uid > alliance tag (STBF unless
 * set), `pos` uid > [x, y] (500 + uid, 400 + uid unless set), `roster` is STBF's member uids, `names` maps a name >
 * uid. `calls` records every request, `hooks` the webhook paths posted to (`failHooks`: those that answer 500),
 * `telegram` the bot's messages (`telegramStatus` is its answer), `keys` the API key of every tracker request;
 * `override(path, key)` may return `{ status, body }` first.
 */
function world({ shield, roster = [1, 2], names = { Solo: 3 }, override = () => null }) {
    const w = { shield, roster, abbr: {}, pos: {}, calls: [], keys: [], webhook: [], hooks: [], failHooks: [], telegram: [] };
    w.webhookStatus = 204;
    w.telegramStatus = 200;
    w.remainingHeader = '500';
    const reply = (status, body) =>
        new Response(typeof body === 'string' ? body : JSON.stringify(body), {
            status,
            headers: { 'x-ratelimit-remaining': w.remainingHeader },
        });
    const profile = (uid) => ({
        uid,
        nick: `P${uid}`,
        shielding: w.shield[uid],
        x: w.pos[uid]?.[0] ?? 500 + uid,
        y: w.pos[uid]?.[1] ?? 400 + uid,
        sid: 127,
        union_abbr: w.abbr[uid] ?? 'STBF',
        power: 100_000_000,
        map_updated_at: Date.now() / 1000 - 3600,
    });
    globalThis.fetch = async (url, init = {}) => {
        const { pathname, hostname } = new URL(url);
        if (hostname === 'discord.test') {
            w.webhook.push(JSON.parse(init.body).content);
            w.hooks.push(pathname);
            return new Response(null, { status: w.failHooks.includes(pathname) ? 500 : w.webhookStatus });
        }
        if (hostname === 'api.telegram.org') {
            w.telegram.push({ path: pathname, ...JSON.parse(init.body) });
            return new Response('{}', { status: w.telegramStatus });
        }
        w.calls.push(pathname);
        w.keys.push(init.headers['X-API-Key']);
        const forced = override(pathname, init.headers['X-API-Key']);
        if (forced) return reply(forced.status, forced.body);
        if (pathname === '/v1/alliances/127/STBF') return reply(200, { members: w.roster.map((uid) => ({ uid })) });
        const named = pathname.match(/^\/v1\/players\/127\/(.+)$/);
        if (named) {
            const uid = names[decodeURIComponent(named[1])];
            return uid ? reply(200, profile(uid)) : reply(404, { detail: 'not_found' });
        }
        const uid = Number(pathname.match(/^\/v1\/players\/(\d+)$/)?.[1]);
        return uid in w.shield ? reply(200, profile(uid)) : reply(404, { detail: 'not_found' });
    };
    return w;
}

const envFor = (kv, extra = {}) => ({
    SERVER: 127,
    ALLIANCES: ['STBF'],
    PLAYERS: ['Solo'],
    DAILY_BUDGET: 900,
    FRESH: true,
    LAT_API_KEY: 'key',
    DISCORD_WEBHOOK_URL: 'https://discord.test/hook',
    STATE: kv,
    ...extra,
});

const quiet = () => {
    const { log, warn, error } = console;
    console.log = console.warn = console.error = () => {};
    return () => Object.assign(console, { log, warn, error });
};

test('the first tick reads the roster and the name, stores every shield state and alerts on who is open', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1, 2: 1, 3: 0 } });
    await runTick(envFor(kv), NOON);
    restore();

    assert.equal(w.calls.filter((path) => path === '/v1/alliances/127/STBF').length, 1);
    assert.ok(w.calls.includes('/v1/players/127/Solo'));
    assert.equal(w.webhook.length, 1); // P3 is unshielded at the first sighting, once
    assert.match(w.webhook[0], /\*\*P3\*\*.*unshielded at \*\*X 503 : Y 403\*\*/);
    assert.equal(w.webhook[0].split('\n').length, 1);
    const state = await kv.get('state');
    assert.deepEqual(Object.keys(state.players).sort(), ['1', '2', '3']);
    assert.deepEqual(
        Object.values(state.players).map((p) => p.shielding),
        [1, 1, 0],
    );
    assert.deepEqual(state.used, [w.calls.length]);
    assert.deepEqual(state.remaining, [500]);
});

test('a shielded player who drops the shield alerts once, with the coordinates', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1, 2: 1, 3: 1 } });
    await runTick(envFor(kv), NOON);
    w.shield[2] = 0;
    await runTick(envFor(kv), minutes(NOON, 5));
    await runTick(envFor(kv), minutes(NOON, 10));
    restore();

    assert.equal(w.webhook.length, 1);
    assert.match(w.webhook[0], /\*\*P2\*\* \[STBF\] unshielded at \*\*X 502 : Y 402\*\* \(K127\)/);
    // the roster is read once a day, not every tick
    assert.equal(w.calls.filter((path) => path === '/v1/alliances/127/STBF').length, 1);
});

test('a failed webhook keeps the player as shielded, so the alert comes again', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1, 2: 1, 3: 1 } });
    await runTick(envFor(kv), NOON);
    w.shield[2] = 0;
    w.webhookStatus = 500;
    await runTick(envFor(kv), minutes(NOON, 5));
    assert.equal((await kv.get('state')).players['2'].shielding, 1);

    w.webhookStatus = 204;
    await runTick(envFor(kv), minutes(NOON, 10));
    restore();
    assert.equal(w.webhook.length, 2);
    assert.equal((await kv.get('state')).players['2'].shielding, 0);
});

test('a new UTC day reads the roster again and starts the budget over', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1, 2: 1, 3: 1 } });
    await runTick(envFor(kv), new Date('2026-11-30T23:55:00Z'));
    const spent = (await kv.get('state')).used[0];
    await runTick(envFor(kv), new Date('2026-12-01T00:00:00Z'));
    restore();

    assert.equal(w.calls.filter((path) => path === '/v1/alliances/127/STBF').length, 2);
    const state = await kv.get('state');
    assert.equal(state.day, '2026-12-01');
    assert.ok(state.used[0] < spent + 10);
});

test('a name that is missing or shared is tried once a day, a 502 text answer is only skipped', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const env = envFor(kv, { PLAYERS: ['Ghost', 'Twin'], ALLIANCES: [] });
    const w = world({
        shield: {},
        names: {},
        override: (path) => {
            if (path.endsWith('/Twin')) return { status: 409, body: { matches: [] } };
            if (path.endsWith('/Ghost')) return { status: 502, body: 'error code: 502' };
            return null;
        },
    });
    await runTick(env, NOON);
    await runTick(env, minutes(NOON, 5)); // Twin (409) waits for tomorrow, Ghost (502) for 30 minutes
    assert.equal(w.calls.length, 2);
    await runTick(env, minutes(NOON, 40)); // Ghost is tried again
    restore();
    assert.equal(w.calls.length, 3);
    assert.equal(w.webhook.length, 0);
});

test('a rejected key is reported once a day', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: {}, override: () => ({ status: 401, body: { detail: 'missing_api_key' } }) });
    await runTick(envFor(kv), NOON);
    await runTick(envFor(kv), minutes(NOON, 5));
    restore();
    assert.equal(w.webhook.length, 1);
    assert.match(w.webhook[0], /API key rejected/);
});

test('nothing is requested when the budget is spent', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1, 2: 1, 3: 1 } });
    await runTick(envFor(kv, { DAILY_BUDGET: 0 }), NOON);
    restore();
    assert.equal(w.calls.length, 0);
});

test('a changed watch list forgets the players no longer watched and keeps counting today\'s requests', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1, 2: 1, 3: 1 } });
    await runTick(envFor(kv), NOON);
    const before = (await kv.get('state')).used[0];
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['Solo'] }), minutes(NOON, 5));
    restore();

    const state = await kv.get('state');
    assert.deepEqual(Object.keys(state.players), ['3']);
    assert.ok(state.used[0] > before);
    assert.equal(w.calls.filter((path) => path === '/v1/alliances/127/STBF').length, 1);
});

test('a name that stays on an edited list keeps its id: no new lookup, and a rename is followed', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const names = { P1: 1, P2: 2 };
    const w = world({ shield: { 1: 1, 2: 1 }, names });
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['P1'] }), NOON);

    delete names.P1; // renamed in the game: the old name is gone from the tracker
    w.shield[1] = 0;
    w.calls.length = 0;
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['P1', 'P2'] }), minutes(NOON, 5));
    restore();

    assert.ok(!w.calls.includes('/v1/players/127/P1')); // not looked up again
    assert.ok(w.calls.includes('/v1/players/127/P2')); // the new name is
    assert.equal(w.webhook.length, 2); // the new list, and P1 is still followed by id
    assert.match(w.webhook[1], /unshielded/);
});

test('a changed server looks every name up again', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1 }, names: { P1: 1 } });
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['P1'] }), NOON);
    w.calls.length = 0;
    await runTick(envFor(kv, { SERVER: 128, ALLIANCES: [], PLAYERS: ['P1'] }), minutes(NOON, 5));
    restore();
    assert.ok(w.calls.includes('/v1/players/128/P1'));
});

test('a player with :TAG who is in another alliance alerts once, then is no longer checked', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const env = envFor(kv, { ALLIANCES: [], PLAYERS: ['P1:STBF', 'P2'] });
    const w = world({ shield: { 1: 1, 2: 1 }, names: { P1: 1, P2: 2 } });
    await runTick(env, NOON);
    assert.equal(w.webhook.length, 0);

    w.abbr[1] = 'NML';
    await runTick(env, minutes(NOON, 5));
    assert.equal(w.webhook.length, 1);
    assert.match(w.webhook[0], /\*\*P1\*\* left \[STBF\] → \[NML\] · last seen at \*\*X 501 : Y 401\*\*/);
    assert.match(w.webhook[0], /no longer watched/);
    const state = await kv.get('state');
    assert.deepEqual(state.dropped, { P1: 'STBF' });
    assert.deepEqual(Object.keys(state.players), ['2']);

    w.calls.length = 0;
    await runTick(env, minutes(NOON, 10));
    await runTick(env, minutes(NOON, 15));
    restore();
    assert.equal(w.webhook.length, 1); // no second alert
    assert.ok(w.calls.length > 0 && w.calls.every((path) => path === '/v1/players/2')); // P1 is not asked for again
});

test('a failed webhook keeps the player who left watched, so the alert comes again', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const env = envFor(kv, { ALLIANCES: [], PLAYERS: ['P1:STBF'] });
    const w = world({ shield: { 1: 1 }, names: { P1: 1 } });
    await runTick(env, NOON);
    w.abbr[1] = 'NML';
    w.webhookStatus = 500;
    await runTick(env, minutes(NOON, 5));
    assert.deepEqual((await kv.get('state')).dropped, {});

    w.webhookStatus = 204;
    await runTick(env, minutes(NOON, 10));
    restore();
    assert.equal(w.webhook.length, 2);
    assert.deepEqual((await kv.get('state')).dropped, { P1: 'STBF' });
});

test('a player without :TAG is checked whatever alliance they are in', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const env = envFor(kv, { ALLIANCES: [], PLAYERS: ['P1'] });
    const w = world({ shield: { 1: 1 }, names: { P1: 1 } });
    w.abbr[1] = 'NML';
    await runTick(env, NOON);
    w.shield[1] = 0;
    await runTick(env, minutes(NOON, 5));
    restore();
    assert.equal(w.webhook.length, 1);
    assert.match(w.webhook[0], /unshielded/);
});

test('editing the list keeps a player who left dropped, until their entry itself changes', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1, 2: 1 }, names: { P1: 1, P2: 2 } });
    w.abbr[1] = 'NML';
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['P1:STBF'] }), NOON);
    assert.deepEqual((await kv.get('state')).dropped, { P1: 'STBF' });

    // another player added: P1 stays dropped and is not asked for again
    w.calls.length = 0;
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['P1:STBF', 'P2'] }), minutes(NOON, 5));
    assert.ok(!w.calls.some((path) => path.endsWith('/P1') || path === '/v1/players/1'));
    assert.deepEqual((await kv.get('state')).dropped, { P1: 'STBF' });

    // the tag removed: P1 is watched again
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['P1', 'P2'] }), minutes(NOON, 10));
    restore();
    const state = await kv.get('state');
    assert.deepEqual(state.dropped, {});
    assert.ok('1' in state.players);
});

test('a change seen by the name lookup and by the rotation in one tick alerts once', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1 }, roster: [1], names: { P1: 1 } });
    // P1 is first watched as a member of the roster ...
    await runTick(envFor(kv, { PLAYERS: [] }), NOON);
    w.shield[1] = 0;
    // ... then also named: the name lookup and the rotation both reach them in the same tick
    await runTick(envFor(kv, { PLAYERS: ['P1'] }), minutes(NOON, 5));
    restore();
    assert.equal(w.webhook.length, 2); // the new list, and one alert
    assert.match(w.webhook[1], /unshielded/);
    assert.equal(w.webhook[1].split('\n').length, 1);
});

test('a changed watch list is told once, as what was added and removed, before the alerts', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1, 2: 0 }, names: { P1: 1, P2: 2 } });
    await runTick(envFor(kv, { ALLIANCES: ['NML'], PLAYERS: ['P1:STBF'] }), NOON);
    assert.equal(w.webhook.length, 0); // the first list is not announced
    const env = envFor(kv, { ALLIANCES: [], PLAYERS: ['P1', 'P2:STBF'] });
    await runTick(env, minutes(NOON, 5));
    await runTick(env, minutes(NOON, 10));
    restore();
    assert.equal(w.webhook[0], '📋 **Watch list changed**\n− alliance **NML**\n+ **P1**\n+ **P2** [STBF]\n− **P1** [STBF]');
    assert.match(w.webhook[1], /\*\*P2\*\*.*unshielded/); // P2 is open when added
    assert.equal(w.webhook.length, 2); // and nothing more at the next tick
});

test('a change of the list is sent to Telegram too, and tried again until a channel takes it', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1, 2: 1 }, names: { P1: 1, P2: 2 } });
    await runTick(telegramEnv(kv, { DISCORD_WEBHOOK_URL: '', PLAYERS: ['P1'] }), NOON);
    w.telegramStatus = 500;
    const env = telegramEnv(kv, { DISCORD_WEBHOOK_URL: '', PLAYERS: ['P1', 'P2'] });
    await runTick(env, minutes(NOON, 5)); // nothing takes it
    assert.equal((await kv.get('state')).announced, JSON.stringify([127, [], ['P1']])); // still the old list
    w.telegramStatus = 200;
    w.telegram.length = 0;
    await runTick(env, minutes(NOON, 10));
    await runTick(env, minutes(NOON, 15));
    restore();
    assert.deepEqual(
        w.telegram.map((m) => [m.chat_id, m.text]),
        [
            ['111', '📋 <b>Watch list changed</b>\n+ <b>P2</b>'],
            ['-222', '📋 <b>Watch list changed</b>\n+ <b>P2</b>'],
        ],
    );
});

test('the list of a state saved before lists were announced is not announced, nor is a mere reordering', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1, 2: 1 }, names: { P1: 1, P2: 2 } });
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['P1', 'P2'] }), NOON);
    const saved = await kv.get('state');
    delete saved.announced;
    kv.store.set('state', JSON.stringify(saved));
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['P1', 'P2'] }), minutes(NOON, 5));
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['P2', 'P1'] }), minutes(NOON, 10));
    restore();
    assert.equal(w.webhook.length, 0);
});

test('another server is announced too', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1 }, names: { P1: 1 } });
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['P1'] }), NOON);
    await runTick(envFor(kv, { SERVER: 128, ALLIANCES: [], PLAYERS: ['P1'] }), minutes(NOON, 5));
    restore();
    assert.equal(w.webhook[0], '📋 **Watch list changed**\nserver K127 → K128');
});

test('a player who stays unshielded and moves is told at every move, and not while standing still', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const env = envFor(kv, { ALLIANCES: [], PLAYERS: ['P1'] });
    const w = world({ shield: { 1: 0 }, names: { P1: 1 } });
    await runTick(env, NOON);
    assert.equal(w.webhook.length, 1); // the first sighting, unshielded
    await runTick(env, minutes(NOON, 5));
    assert.equal(w.webhook.length, 1); // same place: nothing

    w.pos[1] = [670, 300];
    await runTick(env, minutes(NOON, 10));
    assert.equal(w.webhook.length, 2);
    assert.match(w.webhook[1], /^📍⚔️ \*\*P1\*\* \[STBF\] moved to X 670 : Y 300 \(was X 501 : Y 401\) · scan \d+ min old · \d\d:\d\d ST$/);

    w.pos[1] = [700, 310];
    await runTick(env, minutes(NOON, 15));
    await runTick(env, minutes(NOON, 20));
    restore();
    assert.equal(w.webhook.length, 3);
    assert.match(w.webhook[2], /^📍⚔️ \*\*P1\*\* \[STBF\] moved to X 700 : Y 310 \(was X 670 : Y 300\) · scan \d+ min old · \d\d:\d\d ST$/);
});

test('a move while shielded is told with a note, and a drop that comes with a move is the unshielded alert', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const env = envFor(kv, { ALLIANCES: [], PLAYERS: ['P1'] });
    const w = world({ shield: { 1: 1 }, names: { P1: 1 } });
    await runTick(env, NOON);
    assert.equal(w.webhook.length, 0); // the first sighting, shielded: nothing
    await runTick(env, minutes(NOON, 5));
    assert.equal(w.webhook.length, 0); // same place: nothing
    w.pos[1] = [600, 300];
    await runTick(env, minutes(NOON, 10));
    assert.equal(w.webhook.length, 1);
    assert.match(w.webhook[0], /^📍🛡️ \*\*P1\*\* \[STBF\] moved to X 600 : Y 300 \(was X 501 : Y 401\) · scan \d+ min old · \d\d:\d\d ST$/);

    w.shield[1] = 0;
    w.pos[1] = [610, 310];
    await runTick(env, minutes(NOON, 15));
    restore();
    assert.equal(w.webhook.length, 2); // one alert, not a move as well
    assert.match(w.webhook[1], /unshielded at \*\*X 610 : Y 310\*\*/);
});

test('with SHIELDED_MOVES off only an unshielded player move is told', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const env = envFor(kv, { ALLIANCES: [], PLAYERS: ['P1', 'P2'], SHIELDED_MOVES: false });
    const w = world({ shield: { 1: 1, 2: 0 }, names: { P1: 1, P2: 2 } });
    await runTick(env, NOON);
    assert.equal(w.webhook.length, 1); // P2 open at the first sighting
    w.pos[1] = [600, 300];
    w.pos[2] = [610, 310];
    await runTick(env, minutes(NOON, 5));
    restore();
    assert.equal(w.webhook.length, 2);
    assert.match(w.webhook[1], /\*\*P2\*\* \[STBF\] moved to X 610 : Y 310/);
});

test('a failed webhook keeps the old position, so the move is told again', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const env = envFor(kv, { ALLIANCES: [], PLAYERS: ['P1'] });
    const w = world({ shield: { 1: 0 }, names: { P1: 1 } });
    await runTick(env, NOON);
    w.pos[1] = [670, 300];
    w.webhookStatus = 500;
    await runTick(env, minutes(NOON, 5));
    w.webhookStatus = 204;
    await runTick(env, minutes(NOON, 10));
    restore();
    assert.equal(w.webhook.length, 3); // first sighting, the failed move, the move again
    assert.match(w.webhook[2], /^📍⚔️ \*\*P1\*\* \[STBF\] moved to X 670 : Y 300 \(was X 501 : Y 401\) · scan \d+ min old · \d\d:\d\d ST$/);
});

test('every message goes to every webhook', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const env = envFor(kv, {
        ALLIANCES: [],
        PLAYERS: ['P1'],
        DISCORD_WEBHOOK_URL: 'https://discord.test/a, https://discord.test/b',
    });
    const w = world({ shield: { 1: 0 }, names: { P1: 1 } });
    await runTick(env, NOON);
    restore();
    assert.deepEqual(w.hooks.sort(), ['/a', '/b']);
    assert.equal(w.webhook[0], w.webhook[1]);
});

test('one webhook failing does not hold the alert back: another took it', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const env = envFor(kv, {
        ALLIANCES: [],
        PLAYERS: ['P1'],
        DISCORD_WEBHOOK_URL: 'https://discord.test/a,https://discord.test/b',
    });
    const w = world({ shield: { 1: 0 }, names: { P1: 1 } });
    w.failHooks.push('/a');
    await runTick(env, NOON);
    await runTick(env, minutes(NOON, 5));
    restore();
    assert.equal(w.hooks.filter((path) => path === '/b').length, 1); // told once, not again
    assert.equal((await kv.get('state')).players['1'].shielding, 0);
});

test('with no webhook set the alerts stay pending', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 0 }, names: { P1: 1 } });
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['P1'], DISCORD_WEBHOOK_URL: '' }), NOON);
    restore();
    assert.equal(w.hooks.length, 0);
    assert.deepEqual((await kv.get('state')).players, {}); // not stored as seen: it alerts at the next check
});

const telegramEnv = (kv, extra = {}) =>
    envFor(kv, {
        ALLIANCES: [],
        PLAYERS: ['P1'],
        TELEGRAM_BOT_TOKEN: '123:abc',
        TELEGRAM_CHAT_ID: '111, -222',
        ...extra,
    });

test('an alert also goes to every Telegram chat, as HTML', async () => {
    const restore = quiet();
    const w = world({ shield: { 1: 0 }, names: { P1: 1 } });
    await runTick(telegramEnv(fakeKv()), NOON);
    restore();
    assert.equal(w.webhook.length, 1);
    assert.deepEqual(
        w.telegram.map((m) => [m.path, m.chat_id, m.parse_mode]),
        [
            ['/bot123:abc/sendMessage', '111', 'HTML'],
            ['/bot123:abc/sendMessage', '-222', 'HTML'],
        ],
    );
    assert.match(w.telegram[0].text, /^⚔️ <b>P1<\/b> \[STBF\] unshielded at <b>X 501 : Y 401<\/b> \(K127\)/);
});

test('Telegram alone is enough: it takes the alert when no webhook is set', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 0 }, names: { P1: 1 } });
    const env = telegramEnv(kv, { DISCORD_WEBHOOK_URL: '' });
    await runTick(env, NOON);
    await runTick(env, minutes(NOON, 5));
    restore();
    assert.equal(w.telegram.length, 2); // two chats, told once
    assert.equal((await kv.get('state')).players['1'].shielding, 0);
});

test('a failing Telegram keeps the alert pending when it is the only channel, and the token is not logged', async () => {
    const kv = fakeKv();
    const w = world({ shield: { 1: 0 }, names: { P1: 1 } });
    w.telegramStatus = 500;
    const env = telegramEnv(kv, { DISCORD_WEBHOOK_URL: '' });
    const logged = [];
    const { log, warn, error } = console;
    console.log = console.warn = console.error = (...args) => logged.push(args.join(' '));
    await runTick(env, NOON);
    Object.assign(console, { log, warn, error });
    assert.deepEqual((await kv.get('state')).players, {});
    assert.ok(logged.some((line) => line.includes('Telegram chat 111 answered 500')));
    assert.ok(!logged.some((line) => line.includes('123:abc')));
});

test('without a bot token the Telegram chats are not called', async () => {
    const restore = quiet();
    const w = world({ shield: { 1: 0 }, names: { P1: 1 } });
    await runTick(telegramEnv(fakeKv(), { TELEGRAM_BOT_TOKEN: '' }), NOON);
    restore();
    assert.equal(w.telegram.length, 0);
    assert.equal(w.webhook.length, 1);
});

test('the limit warning reaches Telegram with the reset as a UTC date', async () => {
    const restore = quiet();
    const w = world({ shield: { 1: 1 }, names: { P1: 1 } });
    w.remainingHeader = '0';
    await runTick(telegramEnv(fakeKv(), { TELEGRAM_CHAT_ID: '111' }), NOON);
    restore();
    assert.equal(w.telegram.length, 1);
    assert.match(w.telegram[0].text, /paused until 2026-12-01 00:00 UTC\.$/);
});

/** A Telegram update sent to the Worker's webhook; `secret` is the header Telegram adds. */
const startFrom = (env, chat, { secret = 's3cret', text = '/start' } = {}) => {
    const headers = secret === null ? {} : { 'X-Telegram-Bot-Api-Secret-Token': secret };
    const body = JSON.stringify({ message: { text, chat: { id: chat } } });
    return worker.fetch(new Request('https://w.test/telegram', { method: 'POST', headers, body }), env);
};
const greetingEnv = (kv, extra = {}) => telegramEnv(kv, { TELEGRAM_WEBHOOK_SECRET: 's3cret', ...extra });

test('/start from a known chat lists what is watched', async () => {
    const w = world({ shield: {} });
    const kv = fakeKv();
    const env = greetingEnv(kv, { ALLIANCES: ['STBF'], PLAYERS: ['Anna:STBF'] });
    kv.store.set('state', JSON.stringify({ alliances: { STBF: ['1', '2'] }, nameToUid: {}, dropped: {} }));
    const response = await startFrom(env, 111);
    assert.equal(response.status, 200);
    assert.equal(w.telegram.length, 1);
    assert.equal(w.telegram[0].chat_id, '111');
    assert.match(w.telegram[0].text, /^🏴 <b>STBF Watcher<\/b> alerts you/);
    assert.match(w.telegram[0].text, /• alliance <b>STBF<\/b> \(2 members\)\n• <b>Anna<\/b> \[STBF\]\n\n⏱ Each player is checked about every 5 min\.$/);
});

test('/start works before the first tick, and with the bot name in a group', async () => {
    const w = world({ shield: {} });
    const response = await startFrom(greetingEnv(fakeKv()), 111, { text: '/start@my_bot' });
    assert.equal(response.status, 200);
    assert.match(w.telegram[0].text, /• <b>P1<\/b>$/);
});

test('/start from a chat that is not listed only gets its own id, not the list', async () => {
    const w = world({ shield: {} });
    await startFrom(greetingEnv(fakeKv()), 999);
    assert.deepEqual(
        w.telegram.map((m) => [m.chat_id, m.text]),
        [['999', 'Private bot. Your chat id is 999: ask the owner to add it to TELEGRAM_CHAT_ID.']],
    );
});

test('other messages are ignored', async () => {
    const w = world({ shield: {} });
    const response = await startFrom(greetingEnv(fakeKv()), 111, { text: 'hello' });
    assert.equal(response.status, 200);
    assert.equal(w.telegram.length, 0);
});

test('a request without the right secret, or with none configured, is refused', async () => {
    const w = world({ shield: {} });
    const env = greetingEnv(fakeKv());
    assert.equal((await startFrom(env, 111, { secret: 'wrong' })).status, 404);
    assert.equal((await startFrom(env, 111, { secret: null })).status, 404);
    assert.equal((await startFrom(telegramEnv(fakeKv()), 111, { secret: '' })).status, 404); // no secret set
    assert.equal((await startFrom({ ...env, TELEGRAM_BOT_TOKEN: '' }, 111)).status, 404);
    assert.equal(w.telegram.length, 0);
});

test('only a POST to /telegram reaches the greeting', async () => {
    const env = greetingEnv(fakeKv());
    assert.equal((await worker.fetch(new Request('https://w.test/telegram'), env)).status, 404);
    assert.equal((await worker.fetch(new Request('https://w.test/', { method: 'POST' }), env)).status, 404);
});

const RESET = Date.parse('2026-12-01T00:00:00Z') / 1000;

test('a 429 warns once that the checks are paused until the UTC reset, and nothing more is requested', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({
        shield: { 1: 1 },
        names: { P1: 1 },
        override: (path) => (path.startsWith('/v1/players') ? { status: 429, body: { detail: 'daily_limit' } } : null),
    });
    const env = envFor(kv, { ALLIANCES: [], PLAYERS: ['P1'] });
    await runTick(env, NOON);
    const asked = w.calls.length;
    await runTick(env, minutes(NOON, 5));
    await runTick(env, minutes(NOON, 10));
    restore();

    assert.equal(w.webhook.length, 1);
    assert.match(w.webhook[0], /paused until <t:\d+:f>/);
    assert.ok(w.webhook[0].includes(`<t:${RESET}:f>`));
    assert.equal(w.calls.length, asked); // paused: no more requests today
    assert.deepEqual((await kv.get('state')).remaining, [0]);
});

/** Collects what the code logs (instead of `quiet`, which drops it). */
function capture() {
    const logged = { log: [], warn: [], error: [] };
    const original = { ...console };
    for (const level of Object.keys(logged)) console[level] = (...args) => logged[level].push(args.join(' '));
    return { logged, restore: () => Object.assign(console, original) };
}

test('the log has one readable line per tick, and says what was posted', async () => {
    const { logged, restore } = capture();
    const w = world({ shield: { 1: 1, 2: 1, 3: 0 } });
    await runTick(envFor(fakeKv()), NOON);
    restore();
    assert.equal(w.webhook.length, 1);
    assert.match(
        logged.log.at(-1),
        /^checked \d+ of 3 watched · 0 failed · 1 unshielded · 0 moved · 0 left their alliance · requests today: \d+\/900 used, 500 left at the API$/,
    );
    assert.ok(logged.log.some((line) => line.startsWith('posted to 1 of 1 channels: ⚔️ **P3**')));
});

test('a failed profile is logged with who, why and when it is tried again', async () => {
    const kv = fakeKv();
    const env = envFor(kv, { PLAYERS: [] });
    const restoreQuiet = quiet();
    world({ shield: { 1: 1, 2: 1 } });
    await runTick(env, NOON); // learns the nicks
    restoreQuiet();

    // the tracker now answers with a proxy's error page for P1
    const w = world({
        shield: { 1: 1, 2: 1 },
        override: (path) => (path === '/v1/players/1' ? { status: 502, body: 'error code: 502' } : null),
    });
    const { logged, restore } = capture();
    await runTick(env, minutes(NOON, 5));
    restore();
    assert.ok(logged.warn.includes('profile P1 (1) failed: 502 (error code: 502); checked again next round'));
    assert.match(logged.log.at(-1), /^checked \d of 2 watched · 1 failed \(P1\) · /);
    assert.equal(w.webhook.length, 0);
});

test('a failed name lookup says why and for how long it waits', async () => {
    const { logged, restore } = capture();
    world({ shield: {}, names: {} });
    await runTick(envFor(fakeKv(), { ALLIANCES: [], PLAYERS: ['Ghost'] }), NOON);
    restore();
    assert.ok(logged.warn.includes('lookup name:Ghost failed: 404 (not_found); tried again tomorrow'));
});

test('with several keys a failure names the key, and a key that fails is logged', async () => {
    const { logged, restore } = capture();
    world({
        shield: { 1: 1, 2: 1 },
        override: (path, key) => {
            if (key === 'a') return { status: 401, body: { detail: 'invalid_api_key' } };
            return path === '/v1/players/2' ? { status: 503, body: { detail: 'upstream_down' } } : null;
        },
    });
    await runTick(envFor(fakeKv(), { ...{ LAT_API_KEY: 'a,b', DAILY_BUDGET: [1900, 900] }, PLAYERS: [] }), NOON);
    restore();
    assert.ok(logged.warn.includes('API key 1 rejected by the tracker (401), trying another key'));
    assert.ok(logged.warn.some((line) => /^profile P?2 \(2\) failed: 503 \(upstream_down\) via key 2;/.test(line)));
    assert.match(logged.log.at(-1), /requests today: key 1: \d+\/1900 used.*; key 2: \d+\/900 used/);
});

const KEYS = { LAT_API_KEY: 'a,b', DAILY_BUDGET: [1900, 900] };

test('several keys share the requests, each within its own budget', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const uids = Array.from({ length: 30 }, (_, i) => i + 1);
    const w = world({ shield: Object.fromEntries(uids.map((uid) => [uid, 1])), roster: uids });
    await runTick(envFor(kv, { ...KEYS, PLAYERS: [] }), NOON);
    restore();
    const { used } = await kv.get('state');
    assert.equal(used.length, 2);
    assert.deepEqual(used, [w.keys.filter((key) => key === 'a').length, w.keys.filter((key) => key === 'b').length]);
    assert.ok(used[0] > used[1] && used[1] > 0); // the bigger budget takes more
    assert.ok(used[0] <= 14 && used[1] <= 7); // 1900 and 900 over the 144 ticks left, rounded up
});

test('a budget of 0 keeps a key out of use', async () => {
    const restore = quiet();
    const w = world({ shield: { 1: 1, 2: 1 } });
    await runTick(envFor(fakeKv(), { LAT_API_KEY: 'a,b', DAILY_BUDGET: [1900, 0] }), NOON);
    restore();
    assert.ok(w.keys.length > 0 && w.keys.every((key) => key === 'a'));
});

test('a rejected key is reported once, by its number, and the other key carries on', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({
        shield: { 1: 1, 2: 0 },
        override: (path, key) => (key === 'a' ? { status: 401, body: { detail: 'invalid_api_key' } } : null),
    });
    const env = envFor(kv, { ...KEYS, PLAYERS: [] });
    await runTick(env, NOON);
    await runTick(env, minutes(NOON, 5));
    restore();
    assert.equal(w.webhook.filter((text) => /API key 1 rejected \(401\)/.test(text)).length, 1);
    assert.ok(w.webhook.some((text) => /\*\*P2\*\*.*unshielded/.test(text))); // key b still did the checks
    assert.ok(w.keys.includes('b'));
});

test('a key with no requests left stops alone, and the limit warning waits until every key is out', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const out = new Set(['a']);
    const w = world({
        shield: { 1: 1, 2: 1 },
        override: (path, key) => (out.has(key) && path.startsWith('/v1/players') ? { status: 429, body: {} } : null),
    });
    const env = envFor(kv, { ...KEYS, PLAYERS: [] });
    await runTick(env, NOON);
    assert.deepEqual((await kv.get('state')).remaining, [0, 500]);
    w.keys.length = 0;
    await runTick(env, minutes(NOON, 5));
    assert.ok(w.keys.length > 0 && !w.keys.includes('a')); // key a rests until tomorrow
    assert.equal(w.webhook.length, 0); // key b is still there: no warning

    out.add('b');
    await runTick(env, minutes(NOON, 10));
    await runTick(env, minutes(NOON, 15));
    restore();
    assert.equal(w.webhook.length, 1);
    assert.match(w.webhook[0], /paused until/);
});

test('a state saved with one key carries over, and a key added later starts at 0', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1, 2: 1 } });
    await runTick(envFor(kv), NOON);
    const saved = await kv.get('state');
    kv.store.set('state', JSON.stringify({ ...saved, used: 40, remaining: 460, warnedDay: '2026-11-30' }));
    await runTick(envFor(kv, KEYS), minutes(NOON, 5));
    restore();
    const state = await kv.get('state');
    assert.ok(state.used[0] >= 40);
    assert.equal(state.used.length, 2);
    assert.equal(state.warnedDay.length, 2);
    assert.equal(state.warnedDay[0], '2026-11-30');
    assert.ok(w.keys.length > 0);
});

test('without a key nothing is requested and the tick still ends cleanly', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1, 2: 1 } });
    await runTick(envFor(kv, { LAT_API_KEY: '' }), NOON);
    restore();
    assert.equal(w.calls.length, 0);
    assert.deepEqual((await kv.get('state')).used, []);
});

test('the last request leaving nothing also warns, and the next day starts again', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1 }, names: { P1: 1 } });
    const env = envFor(kv, { ALLIANCES: [], PLAYERS: ['P1'] });
    w.remainingHeader = '0';
    await runTick(env, NOON);
    assert.equal(w.webhook.length, 1);
    assert.match(w.webhook[0], /paused until/);

    w.remainingHeader = '500';
    w.calls.length = 0;
    await runTick(env, minutes(NOON, 5));
    assert.equal(w.calls.length, 0); // still paused today

    await runTick(env, new Date('2026-12-01T00:05:00Z'));
    restore();
    assert.ok(w.calls.length > 0); // the new UTC day: checking again
    assert.equal(w.webhook.length, 1);
});

test('the limit warning is tried again at the next tick when no webhook took it', async () => {
    const restore = quiet();
    const kv = fakeKv();
    const w = world({ shield: { 1: 1 }, names: { P1: 1 } });
    w.remainingHeader = '0';
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['P1'], DISCORD_WEBHOOK_URL: '' }), NOON);
    assert.equal(w.webhook.length, 0);
    await runTick(envFor(kv, { ALLIANCES: [], PLAYERS: ['P1'] }), minutes(NOON, 5));
    restore();
    assert.equal(w.webhook.length, 1);
    assert.match(w.webhook[0], /paused until/);
});
