import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { getDoc, putDoc } from '../../src/db.js';
import { handle as caravans } from '../../src/tools/caravans/index.js';
import { setScans } from '../../src/tools/map/cron-switch.js';
import { handle as map } from '../../src/tools/map/index.js';
import { tick } from '../../src/tools/playerwatch/index.js';
import { isolate, makeEnv, mapApi } from '../helpers.js';

isolate();

const T0 = new Date('2026-12-26T12:01:00Z'); // an odd minute: Player Watch's
const minutes = (n) => new Date(T0.getTime() + n * 60_000);
const WEBHOOK = 'https://discord.test/hook';

/** A city of the map's `cities` list. */
const city = (uid, name, x, y, shielded, tag = 'STBF') => ({
    player_id: uid,
    name,
    x,
    y,
    level: 30,
    power: 189_600_000,
    kills: 0,
    alliance_id: 1,
    alliance_tag: tag || null,
    home_server: 127,
    shielded,
    permanent_shield: false,
    skin_id: null,
});

/** The home map as the tracker answers it at `now`, scanned a minute before; with `resources` (a list of `field`s) it has that layer too, without it the map has none. */
const mapOf = (now, cities, resources) => ({
    server: 127,
    scanned_at: now.getTime() / 1000 - 60,
    age_sec: 60,
    bounds: { min: 1, max: 1000 },
    layers: ['cities', 'thieves', 'mechs', ...(resources ? ['resources'] : [])],
    cities,
    thieves: [],
    mechs: [],
    ...(resources ? { resources } : {}),
});

/** A field of the map's `resources` list that `uid` has been gathering for `hoursAgo` hours (T0 is the first scan's time): 675'000 at 180'000 an hour, 3.75 hours in all. */
const field = (uid, x, y, hoursAgo = 1, extra = {}) => ({
    x,
    y,
    resource_id: 308,
    type: 'iron',
    level: 8,
    capacity: 675_000,
    amount: 675_000,
    gatherer: { player_id: uid, name: 'x' },
    gather_per_hour: 180_000,
    gather_started_at: T0.getTime() / 1000 - hoursAgo * 3600,
    ...extra,
});

let env;
let api;
let posts;
let webhookStatus;

/** The tracker's key API, plus the Discord webhook (`posts` collects what it was sent, `webhookStatus` what it answers). */
function world(extra = {}) {
    api = mapApi({ jobs: { 7: { status: 'done', progress_pct: 100 } }, ...extra });
    const keyApi = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        if (String(url).startsWith(WEBHOOK)) {
            posts.push(JSON.parse(init.body).content);
            return new Response(null, { status: webhookStatus });
        }
        return keyApi(url, init);
    };
}

const setList = (players, active = true) => putDoc(env.DB, 'playerwatch', 'list', { active, players: Object.fromEntries(players.map(([uid, name]) => [uid, { name, addedAt: T0.toISOString() }])) });
const seen = () => getDoc(env.DB, 'playerwatch', 'seen');
/** Runs a tick at `n` minutes after T0 against the map `cities` (the map is scanned a minute before). */
async function at(n, cities, resources) {
    if (cities) api.maps[127] = mapOf(minutes(n), cities, resources);
    await tick(env, minutes(n), { waitMs: 0 });
}

beforeEach(() => {
    env = makeEnv({ DISCORD_WEBHOOK_URL: WEBHOOK });
    posts = [];
    webhookStatus = 204;
    world();
});

test('the first tick starts the home scan, reads the map once, tells an open player once and keeps what it saw', async () => {
    await setList([['111', 'Anna'], ['222', 'Bob']]);
    await at(0, [city(111, 'Anna', 500, 400, false), city(222, 'Bob', 300, 200, true)]);
    assert.deepEqual(api.calls.map((c) => [c.method, c.path]), [['POST', '/v1/map/127/update'], ['GET', '/v1/map/127']]);
    assert.equal(posts.length, 1);
    assert.match(posts[0], /^⚔️ \*\*Anna\*\* \[STBF\] unshielded at \*\*X 500 : Y 400\*\* \(K127\) · power 189\.6M · scan 1 min old · 10:01 ST$/);
    const kept = await seen();
    assert.deepEqual([kept.players['111'].shielded, kept.players['222'].shielded, kept.kid], [false, true, 127]);
    // the next tick sees the scan finish (the job is followed, free) and reads the map once more; the same news is not told again
    api.calls.length = 0;
    await at(2);
    assert.equal(posts.length, 1);
    assert.deepEqual(api.calls.map((c) => c.path.replace(/\?.*/, '')), ['/v1/map/jobs/7', '/v1/map/127']);
    // and then nothing at all until the next scan: no request of the key
    api.calls.length = 0;
    await at(4);
    assert.deepEqual(api.calls, []);
});

test('a dropped shield, a move, a rename and an alliance change are told, each once', async () => {
    await setList([['111', 'Anna'], ['222', 'Bob'], ['333', 'Cy'], ['444', 'Di']]);
    await at(0, [city(111, 'Anna', 500, 400, true), city(222, 'Bob', 300, 200, true), city(333, 'Cy', 10, 20, true), city(444, 'Di', 50, 60, true)]);
    assert.equal(posts.length, 0); // everybody shielded: the first sighting is silent
    await at(11, [city(111, 'Anna', 501, 401, false), city(222, 'Bob', 305, 205, true), city(333, 'Cyrus', 10, 20, true), city(444, 'Di', 50, 60, true, '')]);
    assert.equal(posts.length, 1);
    const lines = posts[0].split('\n');
    assert.deepEqual(lines, [
        '⚔️ **Anna** [STBF] unshielded at **X 501 : Y 401** (K127) · power 189.6M · scan 1 min old · 10:12 ST', // at the drop the move is part of the alert
        '📍🛡️ **Bob** [STBF] moved to **X 305 : Y 205** (was **X 300 : Y 200**) · scan 1 min old · 10:12 ST',
        '✏️ **Cy** renamed to **Cyrus** [STBF] · at **X 10 : Y 20** (K127) · scan 1 min old · 10:12 ST',
        '🚪 **Di** left [STBF] → no alliance · at **X 50 : Y 60** (K127) · scan 1 min old · 10:12 ST',
    ]);
    await at(22, [city(111, 'Anna', 501, 401, false), city(222, 'Bob', 305, 205, true), city(333, 'Cyrus', 10, 20, true), city(444, 'Di', 50, 60, true, 'NEW1')]);
    assert.equal(posts.length, 2);
    assert.match(posts[1], /^🤝 \*\*Di\*\* joined \[NEW1\] \(had no alliance\) · at /);
    await at(33, [city(111, 'Anna', 501, 401, true), city(222, 'Bob', 305, 205, true), city(333, 'Cyrus', 10, 20, true), city(444, 'Di', 50, 60, true, 'NEW1')]);
    assert.equal(posts.length, 2); // Anna shielded again: nothing to tell
    await at(44, [city(111, 'Anna', 501, 401, false), city(222, 'Bob', 305, 205, true), city(333, 'Cyrus', 10, 20, true), city(444, 'Di', 50, 60, true, 'NEW1')]);
    assert.equal(posts.length, 3);
    assert.match(posts[2], /^⚔️ \*\*Anna\*\*/);
});

test('news that no channel takes stays pending and comes again; with no channel set nothing waits', async () => {
    await setList([['111', 'Anna']]);
    await at(0, [city(111, 'Anna', 500, 400, true)]);
    webhookStatus = 500;
    await at(11, [city(111, 'Anna', 500, 400, false)]);
    assert.equal(posts.length, 1);
    assert.equal((await seen()).players['111'].shielded, true); // still as it was
    await at(22, [city(111, 'Anna', 500, 400, false)]);
    assert.equal(posts.length, 2); // told again
    webhookStatus = 204;
    await at(33, [city(111, 'Anna', 500, 400, false)]);
    assert.equal(posts.length, 3);
    assert.equal((await seen()).players['111'].shielded, false);
    await at(44, [city(111, 'Anna', 500, 400, false)]);
    assert.equal(posts.length, 3); // taken: not again

    env = makeEnv(); // no channel at all
    await setList([['111', 'Anna']]);
    await at(0, [city(111, 'Anna', 500, 400, true)]);
    await at(11, [city(111, 'Anna', 500, 400, false)]);
    assert.equal((await seen()).players['111'].shielded, false);
});

test('a changed list is told once, as a diff; the very first list is not; switching off and on is told too', async () => {
    await setList([['111', 'Anna']]);
    await at(0, [city(111, 'Anna', 500, 400, true)]);
    assert.equal(posts.length, 0);
    await setList([['111', 'Anna'], ['222', 'Bob']]);
    await at(2, [city(111, 'Anna', 500, 400, true), city(222, 'Bob', 1, 2, true)]);
    assert.deepEqual(posts[0].split('\n'), ['📋 **Watch list changed**', '+ **Bob**']);
    await at(4);
    assert.equal(posts.length, 1);
    await setList([['222', 'Bob']], false);
    await at(6);
    assert.deepEqual(posts[1].split('\n'), ['📋 **Watch list changed**', '⏸ notifications off', '− **Anna**']);
    await at(8);
    assert.equal(posts.length, 2);
});

test('with the notifications off the players are followed all the same, nothing is posted, and switching them on tells nothing old', async () => {
    await setList([['111', 'Anna']], false);
    await at(0, [city(111, 'Anna', 500, 400, true)], [field(111, 512, 390)]);
    await at(11, [city(111, 'Anna', 501, 401, false)], [field(111, 512, 390), field(111, 520, 400, 0.2, { resource_id: 105, type: 'food', level: 5 })]); // she moved, dropped her shield and started a second gathering
    assert.deepEqual(posts, []);
    const kept = await seen();
    assert.deepEqual([kept.players['111'].shielded, kept.players['111'].x, kept.gathers['111'].length], [false, 501, 2]); // all of it is kept: the page shows it
    await setList([['111', 'Anna']], true);
    await at(22, [city(111, 'Anna', 501, 401, false)], [field(111, 512, 390), field(111, 520, 400, 0.2, { resource_id: 105, type: 'food', level: 5 })]);
    assert.deepEqual(posts, ['📋 **Watch list changed**\n▶️ notifications on']); // only the switch itself is told, nothing of the shield and the gathering from before
    await at(33, [city(111, 'Anna', 501, 401, true)], [field(111, 512, 390), field(111, 520, 400, 0.2, { resource_id: 105, type: 'food', level: 5 })]);
    assert.equal(posts.length, 1);
});

test('an empty list makes the scan but reads no map, asks no profile and posts nothing', async () => {
    await setList([], true);
    await at(2);
    assert.deepEqual(api.calls.filter((c) => !c.path.startsWith('/v1/map/jobs/')).map((c) => [c.method, c.path]), [['POST', '/v1/map/127/update']]); // the job is followed (free) // the one scan; the home pages read the map when they need it
    assert.equal(posts.some((post) => /unshielded|moved|renamed/.test(post)), false);
    assert.equal(await seen().then((doc) => doc?.scanAt ?? null), null);
});

test('with the cron\'s scans switched off on the admin page the tick scans nothing, with Player Watch on or off', async () => {
    await setScans(env, false);
    await setList([['111', 'Anna']]);
    await at(0, [city(111, 'Anna', 500, 400, true)]);
    assert.deepEqual(api.calls.filter((c) => c.method === 'POST'), []);
    await setList([['111', 'Anna']], false);
    await at(12, [city(111, 'Anna', 500, 400, true)]);
    assert.deepEqual(api.calls.filter((c) => c.method === 'POST'), []);
});

test('a player the home map does not list is read from the profile, at most once an hour, and a renamed one is still found by id', async () => {
    const calls = [];
    const profile = (nick) => ({ uid: 555, nick, shielding: 0, x: 40, y: 50, sid: 128, union_abbr: 'XYZ', power: 90_000_000, map_updated_at: minutes(-30).getTime() / 1000 });
    let nick = 'Eve';
    const inner = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        const { pathname, search } = new URL(url);
        if (pathname === '/v1/players/555') {
            calls.push(pathname + search);
            return new Response(JSON.stringify(profile(nick)), { status: 200, headers: { 'x-ratelimit-remaining': '900' } });
        }
        return inner(url, init);
    };
    await setList([['111', 'Anna'], ['555', 'Eve']]);
    await at(0, [city(111, 'Anna', 500, 400, true)]);
    assert.deepEqual(calls, ['/v1/players/555?fresh=1']);
    assert.match(posts[0], /^⚔️ \*\*Eve\*\* \[XYZ\] unshielded at \*\*X 40 : Y 50\*\* \(K128\) · power 90\.0M · scan 30 min old/);
    nick = 'Eva';
    await at(30, [city(111, 'Anna', 500, 400, true)]);
    assert.equal(calls.length, 1); // not within the hour
    await at(61, [city(111, 'Anna', 500, 400, true)]);
    assert.equal(calls.length, 2);
    assert.match(posts[1], /^✏️ \*\*Eve\*\* renamed to \*\*Eva\*\* \[XYZ\]/);
});

test('no new map for a long time is only logged, once, and again after hours: nothing technical goes to the channels', async () => {
    const logged = [];
    const real = console.error;
    console.error = (line) => logged.push(line);
    await setList([['111', 'Anna']]);
    await at(0, [city(111, 'Anna', 500, 400, true)]);
    api.maps[127] = mapOf(T0, [city(111, 'Anna', 500, 400, true)]); // a map that stays at its old scan
    await at(50);
    assert.equal(logged.length, 0);
    await at(100);
    assert.match(logged[0], /no new map scan for 101 min/);
    await at(110);
    assert.equal(logged.length, 1);
    await at(100 + 6 * 60);
    console.error = real;
    assert.equal(logged.length, 2);
    assert.equal(posts.length, 0);
});

test('a page poll and the cron share the scan: a started scan is not started twice', async () => {
    await setList([['111', 'Anna']]);
    await at(0, [city(111, 'Anna', 500, 400, true)]);
    const starts = () => api.calls.filter((c) => c.method === 'POST').length;
    assert.equal(starts(), 1);
    const poll = await map(new Request('https://hub.test/api/map/update?kid=127&auto=1', { headers: { Authorization: 'Bearer act' } }), env, '/update', minutes(1)); // a page's poll a minute later, by the same clock
    assert.equal(poll.status, 200);
    await at(2);
    assert.equal(starts(), 1);
});

test('with its own key Player Watch scans, reads and looks players up with that key alone, and the other tools\' keys are left alone', async () => {
    env = makeEnv({ DISCORD_WEBHOOK_URL: WEBHOOK, LAT_API_KEYS: 'general', PLAYERWATCH_API_KEY: 'own' });
    api.maps[127] = mapOf(T0, [city(111, 'Anna', 500, 400, true)]);
    await setList([['111', 'Anna'], ['222', 'Bob']]);
    await at(0, [city(111, 'Anna', 500, 400, true)]);
    const used = api.calls.filter((c) => !c.path.startsWith('/v1/map/jobs/')).map((c) => c.key); // a job's status is free and uncounted: any key
    assert.ok(used.length > 0);
    assert.deepEqual([...new Set(used)], ['own']); // Bob is off the map: his profile is read with it as well
    assert.ok(api.calls.some((c) => c.path.startsWith('/v1/players/222')));
});

test('a run that waited for its scan keeps the map as read after the wait, so the next look finds it new and does not read it again', async (t) => {
    await setList([['111', 'Anna']]);
    api.maps[127] = { ...mapOf(T0, [city(111, 'Anna', 500, 400, true)]), scanned_at: T0.getTime() / 1000 + 12, age_sec: 1 }; // the scan ends 12 s into the run
    t.mock.timers.enable({ apis: ['Date'], now: T0.getTime() });
    const running = tick(env, T0, { waitMs: 60_000 });
    await new Promise((resolve) => setTimeout(resolve, 300)); // the run is waiting for its scan (a real pause of two seconds)
    t.mock.timers.tick(13_000);
    await running;
    const reads = () => api.calls.filter((c) => c.method === 'GET' && c.path === '/v1/map/127').length;
    assert.equal(reads(), 1);
    const look = await caravans(new Request('https://hub.test/api/caravans/foreigners?kid=127'), env, '/foreigners', new Date(T0.getTime() + 14_000));
    assert.equal(look.status, 200);
    assert.equal(reads(), 1); // the map the run read is the one shown
});

test('a watched player who starts gathering is told in a message of its own, with the resource\'s emoji and the time left, once per gathering', async () => {
    await setList([['111', 'Anna'], ['222', 'Bob']]);
    const cities = [city(111, 'Anna', 500, 400, true), city(222, 'Bob', 300, 200, true)];
    await at(0, cities, [field(111, 512, 390), field(333, 5, 5), { ...field(null, 6, 6), gatherer: null }]); // 333 isn't watched, the third field has nobody
    assert.deepEqual(posts, ['🌿 **Anna** [STBF] is gathering Herbs (Lv.8) at **X 512 : Y 390** (K127) · ~2 h 45 min left · scan 1 min old · 10:01 ST']);
    const kept = await seen();
    assert.deepEqual(kept.gathers['111'].map((g) => [g.x, g.y, g.kind, g.endsAt - T0.getTime()]), [[512, 390, 'herb', 165 * 60_000]]);
    assert.deepEqual(kept.gathers['222'], []);

    // the next scan with the same gathering tells nothing; a second field, grain, is news; Bob's diamonds too, together in one message
    await at(11, cities, [field(111, 512, 390), field(111, 520, 400, 0.2, { resource_id: 105, type: 'food', level: 5 }), field(222, 301, 201, 2, { resource_id: 501, type: 'diamond', level: 3, amount: 100_000, gather_per_hour: 25_000 })]);
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[1].split('\n'), [
        '🌾 **Anna** [STBF] is gathering Grain (Lv.5) at **X 520 : Y 400** (K127) · ~3 h 22 min left · scan 1 min old · 10:12 ST', // the second tick is 11 minutes after the first
        '💎 **Bob** [STBF] is gathering Diamonds (Lv.3) at **X 301 : Y 201** (K127) · ~1 h 49 min left · scan 1 min old · 10:12 ST',
    ]);

    // one gathering ends, a new one starts on the same field later: the end is silent, the new start is told
    await at(22, cities, [field(111, 520, 400, 0.4, { resource_id: 105, type: 'food', level: 5, gather_started_at: T0.getTime() / 1000 + 20 * 60 }), field(222, 301, 201, 2, { resource_id: 501, type: 'diamond', level: 3, amount: 100_000, gather_per_hour: 25_000 })]);
    assert.equal(posts.length, 3);
    assert.match(posts[2], /^🌾 \*\*Anna\*\* \[STBF\] is gathering Grain \(Lv\.5\) at \*\*X 520 : Y 400\*\*/);
    assert.equal(posts.filter((post) => post.includes('Diamonds')).length, 1);
});

test('the gathering message comes after the shield news, as a message of its own', async () => {
    await setList([['111', 'Anna']]);
    await at(0, [city(111, 'Anna', 500, 400, false)], [field(111, 512, 390)]);
    assert.equal(posts.length, 2);
    assert.match(posts[0], /^⚔️ \*\*Anna\*\* \[STBF\] unshielded at /);
    assert.match(posts[1], /^🌿 \*\*Anna\*\* \[STBF\] is gathering Herbs /);
    assert.doesNotMatch(posts[0], /gathering/);
});

test('a map without a resources list tells nothing and forgets nothing; an untaken gathering stays pending and comes again; no channel, nothing waits', async () => {
    await setList([['111', 'Anna']]);
    const cities = [city(111, 'Anna', 500, 400, true)];
    webhookStatus = 500;
    await at(0, cities, [field(111, 512, 390)]);
    assert.equal(posts.length, 1); // tried, not taken
    assert.deepEqual((await seen()).gathers['111'] ?? [], []); // so it stays pending
    await at(11, cities, [field(111, 512, 390)]);
    assert.equal(posts.length, 2); // told again
    webhookStatus = 204;
    await at(22, cities, [field(111, 512, 390)]);
    assert.equal(posts.length, 3);
    assert.equal((await seen()).gathers['111'].length, 1);

    await at(33, cities); // a map with no `resources` at all: nothing is compared, what was kept stays
    assert.equal(posts.length, 3);
    assert.equal((await seen()).gathers['111'].length, 1);
    await at(44, cities, [field(111, 512, 390)]);
    assert.equal(posts.length, 3); // the gathering is still the one that was told: not told again

    env = makeEnv(); // no channel at all: nothing is posted, nothing waits
    await setList([['111', 'Anna']]);
    await at(0, cities, [field(111, 512, 390)]);
    assert.equal((await seen()).gathers['111'].length, 1);
});

test('a player who leaves the list takes the kept gatherings with them, and a player added later who is gathering already is told once', async () => {
    await setList([['111', 'Anna']]);
    const cities = [city(111, 'Anna', 500, 400, true), city(222, 'Bob', 300, 200, true)];
    await at(0, cities, [field(111, 512, 390), field(222, 301, 201)]);
    assert.equal(posts.length, 1);
    await setList([['222', 'Bob']]);
    await at(11, cities, [field(111, 512, 390), field(222, 301, 201)]);
    assert.equal(posts.length, 3); // the changed list (Anna out, Bob in), then Bob, who is gathering already
    assert.match(posts[1], /^📋 \*\*Watch list changed\*\*/);
    assert.match(posts[2], /^🌿 \*\*Bob\*\*/);
    assert.deepEqual(Object.keys((await seen()).gathers), ['222']);
});
