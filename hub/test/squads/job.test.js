import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rankingFrom } from '../../public/squads/ranking.js';
import { getDoc } from '../../src/db.js';
import { highestTroopTier, memberFromRoster, normalizeSquad, normalizeSquads, withProfile } from '../../src/tools/squads/snapshot.js';
import { BATCH, MERGE_BATCH, tick } from '../../src/tools/squads/job.js';
import { playerFiles } from '../../src/tools/squads/store.js';
import { call, isolate, makeEnv } from '../helpers.js';

isolate();

const NINE = new Date('2026-12-04T09:00:00Z');
const minutes = (date, n) => new Date(date.getTime() + n * 60_000);

const hero = (id) => ({ id, lv: 150, star: 50, q: 5, awaken: 0, honor: 3, ue: -1, tier: 10, extra: 'dropped' });
const rawSquad = (squad, power, extra = {}) => ({
    squad,
    power,
    soldier_load: 2300,
    seen_at: 1796222329,
    heroes: [hero(50010)],
    troops: [{ id: 1010, tier: 10, n: 2000 }],
    ...extra,
});

/**
 * The key API as a stub: an alliance of `count` members (uids from 1001); `status[uid]` is a list of statuses the
 * profile answers in turn (then 200), `roster` the status of the member list.
 */
function tracker({ count = 3, status = {}, roster = [] } = {}) {
    const w = { calls: [], count, status, roster };
    const uids = () => Array.from({ length: w.count }, (_, i) => 1001 + i);
    globalThis.fetch = async (url) => {
        const { pathname, search } = new URL(url);
        w.calls.push(pathname + search);
        const reply = (code, body) => new Response(JSON.stringify(body), { status: code });
        if (pathname === '/v1/alliances/127/SoIM') {
            const code = w.roster.shift() ?? 200;
            return reply(code, { members: uids().map((uid) => ({ uid, nick_name: `P${uid}`, rank_label: 'R1', level: 20 })) });
        }
        const uid = Number(pathname.split('/').at(-1));
        const code = w.status[uid]?.shift() ?? 200;
        return reply(code, { uid, nick: `P${uid}`, vip: 9, skin_id: 1014, squads: [rawSquad(1, uid * 1000)] });
    };
    return w;
}

/** Runs the job's ticks, two minutes apart, until it is done or has failed. Returns what each tick cost. */
async function run(env, w, start = NINE) {
    const ticks = [];
    for (let i = 0; i < 30; i++) {
        w.calls.length = 0;
        env.DB.queries = 0;
        const job = await tick(env, minutes(start, 2 * i));
        ticks.push({ phase: job.phase, requests: w.calls.length, queries: env.DB.queries, calls: [...w.calls] });
        if (job.phase === 'done' || job.phase === 'failed') return ticks;
    }
    throw new Error('the job never ended');
}

/** The players' files as the page gets them for the run of `date`. */
const players = async (env, date = '2026-12-04') => (await playerFiles(env.DB, date)).map((text) => JSON.parse(text));

test('a squad keeps its slot, might, maximum soldiers, troop tier, last sighting and heroes; the rest is dropped', () => {
    assert.deepEqual(normalizeSquad(rawSquad(2, 29_849_484)), {
        slot: 2,
        power: 29_849_484,
        soldier_load: 2300,
        troop_tier: 10,
        seen_at: 1796222329,
        heroes: [{ id: 50010, lv: 150, star: 50, q: 5, awaken: 0, honor: 3, ue: -1, tier: 10 }],
    });
});

test('an entry without a might or a slot is no squad; squads come in slot order', () => {
    assert.equal(normalizeSquad({ squad: 1 }), null);
    assert.equal(normalizeSquad({ power: 5 }), null);
    assert.deepEqual(normalizeSquads([rawSquad(3, 1), { squad: 2 }, rawSquad(1, 2)]).map((squad) => squad.slot), [1, 3]);
    assert.deepEqual(normalizeSquads(undefined), []);
});

test('the highest troop tier is taken over all troops of all squads; none when there are no troops', () => {
    const troops = (...tiers) => tiers.map((tier) => ({ id: 1010, tier, n: 5 }));
    assert.equal(highestTroopTier([rawSquad(1, 1, { troops: troops(7, 9) }), rawSquad(2, 1, { troops: troops(10) })]), 10);
    assert.equal(highestTroopTier([rawSquad(1, 1, { troops: [] }), { squad: 2 }]), null);
    assert.equal(highestTroopTier(undefined), null);
});

test("a member carries the roster's entry until the profile is read", () => {
    const member = memberFromRoster({ uid: '10', nick_name: 'Anna', rank_label: 'R4', lv: 21, avatar_url: 'https://r/a.jpg' });
    assert.deepEqual(member, { uid: 10, name: 'Anna', rank: 'R4', vip: null, level: 21, avatar_url: 'https://r/a.jpg', skin_id: null, troop_tier: null, squads: null });
    const read = withProfile(member, { nick: 'Anna2', vip: 14, skin_id: 1014, squads: [rawSquad(1, 5)] });
    assert.deepEqual([read.name, read.rank, read.vip, read.level, read.avatar_url, read.skin_id, read.troop_tier, read.squads.length], ['Anna2', 'R4', 14, 21, 'https://r/a.jpg', 1014, 10, 1]);
});

test('an alliance of 94 is read in parts that fit a free Worker, and only then written', async () => {
    const env = makeEnv();
    const w = tracker({ count: 94 });
    const ticks = await run(env, w);
    assert.deepEqual(ticks.map((t) => t.phase), ['fetch', 'fetch', 'fetch', 'merge', 'merge', 'merge', 'merge', 'merge', 'done']);
    for (const t of ticks) {
        assert.ok(t.requests <= BATCH, `${t.requests} requests`);
        assert.ok(t.queries <= 15, `${t.queries} queries`);
    }
    assert.equal(Math.ceil(94 / MERGE_BATCH), 5);
    assert.equal((await players(env)).length, 94);
    assert.deepEqual(await getDoc(env.DB, 'squads', 'meta'), { date: '2026-12-04', fetched_at: '2026-12-04T09:00:00Z', server: 127, alliance: 'SoIM', failed: [] });
    assert.deepEqual(await getDoc(env.DB, 'squads', 'job'), { slot: '2026-12-04T09', phase: 'done', read: 94, failed: 0 });
    // nothing more in the same hour
    w.calls.length = 0;
    assert.equal((await tick(env, minutes(NINE, 40))).phase, 'done');
    assert.equal(w.calls.length, 0);
});

test('nothing is written to the players before every member has been read', async () => {
    const env = makeEnv();
    const w = tracker({ count: 50 });
    await tick(env, NINE); // the roster
    await tick(env, minutes(NINE, 2)); // the first part
    assert.equal(w.calls.length, 1 + BATCH);
    assert.deepEqual(await players(env), []);
    assert.equal(await getDoc(env.DB, 'squads', 'meta'), null);
});

test('a job cut off by the end of its hour is dropped, and the next one starts anew', async () => {
    const env = makeEnv();
    const w = tracker({ count: 50 });
    await tick(env, NINE);
    await tick(env, minutes(NINE, 2));
    w.calls.length = 0;
    const next = await tick(env, new Date('2026-12-04T21:00:00Z'));
    assert.deepEqual([next.slot, next.phase, next.queue.length], ['2026-12-04T21', 'fetch', 50]);
    assert.deepEqual(w.calls, ['/v1/alliances/127/SoIM?fresh=1']);
});

test('a profile that fails with a 5xx is tried once more from the cache, then recorded as failed; a 404 is not retried', async () => {
    const env = makeEnv();
    const w = tracker({ status: { 1001: [502], 1002: [502, 502], 1003: [404] } });
    const ticks = await run(env, w);
    const calls = ticks.flatMap((t) => t.calls);
    assert.deepEqual(calls.filter((path) => path.includes('/1001')), ['/v1/players/1001?fresh=1', '/v1/players/1001']);
    assert.deepEqual(calls.filter((path) => path.includes('/1003')), ['/v1/players/1003?fresh=1']);
    const meta = await getDoc(env.DB, 'squads', 'meta');
    assert.deepEqual(meta.failed.map((f) => [f.uid, f.status]).sort(), [[1002, 502], [1003, 404]]);
    const stored = await players(env);
    assert.equal(stored.length, 3);
    assert.equal(stored.find((p) => p.uid === 1002).days[0][1], null); // present, squads unknown
});

test('without a key that may ask, the run stops and saves nothing', async () => {
    for (const env of [makeEnv({ PRO_DAILY_BUDGET: 0 }), makeEnv({ PRO_DAILY_BUDGET: 2 })]) {
        const w = tracker({ count: 5 });
        const ticks = await run(env, w);
        assert.equal(ticks.at(-1).phase, 'failed');
        assert.deepEqual(await players(env), []);
        assert.equal(await getDoc(env.DB, 'squads', 'meta'), null);
    }
});

test('a roster that fails with a 5xx is asked for once more; one that is not found stops the run', async () => {
    const env = makeEnv();
    const w = tracker({ roster: [502] });
    assert.equal((await tick(env, NINE)).phase, 'roster');
    assert.equal((await tick(env, minutes(NINE, 2))).phase, 'fetch');
    assert.deepEqual(w.calls, ['/v1/alliances/127/SoIM?fresh=1', '/v1/alliances/127/SoIM']);
    const missing = makeEnv();
    tracker({ roster: [404] });
    assert.equal((await tick(missing, NINE)).phase, 'failed');
});

test('the page gets every file and builds the ranking from them; a later run adds its day, a leaver stays', async () => {
    const env = makeEnv();
    const w = tracker({ count: 3 });
    await run(env, w);
    w.count = 2; // 1003 left
    env.DB.sqlite.exec('DELETE FROM tracker_cache');
    await run(env, w, new Date('2026-12-05T09:00:00Z'));
    const { status, body } = await call(env, '/api/squads/data', { password: null });
    assert.equal(status, 200);
    assert.deepEqual([body.alliance, body.historyDays, body.meta.date, body.players.length], ['SoIM', 90, '2026-12-05', 3]);
    const { ranking, players: details } = rankingFrom(body);
    assert.deepEqual(ranking.members.map((row) => row.name), ['P1002', 'P1001']);
    assert.deepEqual(ranking.former.map((row) => row.name), ['P1003']);
    assert.equal(ranking.fetchedAt, '2026-12-05T09:00:00Z');
    assert.equal(details.get('1001').days.length, 2);
});

test('before the first run the data is empty, not an error', async () => {
    const { status, body } = await call(makeEnv(), '/api/squads/data', { password: null });
    assert.equal(status, 200);
    assert.deepEqual([body.meta, body.players], [null, []]);
    assert.equal(rankingFrom(body).ranking.date, null);
});
