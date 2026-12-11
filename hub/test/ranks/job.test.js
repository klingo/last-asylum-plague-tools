import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getDoc, getTexts, putDoc } from '../../src/db.js';
import { BATCH, HISTORY_DAYS, tick } from '../../src/tools/ranks/job.js';
import { call, isolate, makeEnv } from '../helpers.js';

isolate();

const THREE = new Date('2026-12-11T03:00:00Z');
const minutes = (date, n) => new Date(date.getTime() + n * 60_000);

const descending = (from, length) => Array.from({ length }, (_, index) => from - index);

/** A ranks answer of the website: the four player boards from `power` (the others one row each), and one alliance board. */
function answer(sid, power) {
    const board = (id, slug, label, scores, alliance = false) => ({
        id,
        slug,
        label,
        alliance,
        pulled_at: 1796500000 + id,
        rows: scores.map((score, index) => ({
            rank: index + 1,
            id: sid * 1000 + index + 1,
            name: `P${sid}-${index + 1}`,
            score: String(score),
            abbr: 'TAG',
            icon_id: -1,
            badge_id: 102,
            avatar_url: 'https://example.test/a.jpg',
            badge_url: '',
        })),
    });
    return {
        sid,
        boards: [
            board(1, 'power', 'Power', power),
            board(2, 'kills', 'Kills', [power[0]]),
            board(17, 'heroes', 'Heroes', [power[0]]),
            board(3, 'castle', 'Castle level', [30]),
            board(8, 'alliance_power', 'Alliance power', [999], true),
            board(9, 'alliance_kills', 'Alliance kills', [888], true),
        ],
        cached: true,
        stale: false,
    };
}

/**
 * The tracker's website as a stub. `ranks[sid]` is the power board of a server (its list says it has players unless `n` says
 * otherwise); `status[sid]` is a list of statuses its ranks answer gives in turn (then 200).
 */
function tracker({ ranks, status = {}, n = {} }) {
    const w = { calls: [], ranks, status };
    globalThis.fetch = async (url) => {
        const { pathname } = new URL(url);
        w.calls.push(pathname);
        const reply = (code, body) => new Response(JSON.stringify(body), { status: code });
        if (pathname === '/api/servers') {
            return reply(200, { world: [1, 1000], servers: Object.keys(w.ranks).map((sid) => ({ sid: Number(sid), n: n[sid] ?? 100 })), default_sid: 1 });
        }
        const sid = Number(/\/catalog\/(\d+)\/ranks$/.exec(pathname)[1]);
        const code = w.status[sid]?.shift() ?? 200;
        if (code !== 200) return new Response('error code', { status: code });
        return reply(200, answer(sid, w.ranks[sid]));
    };
    return w;
}

/** Runs the job's ticks, two minutes apart, until it is done or has failed. Returns what each tick cost. */
async function run(env, w, start = THREE) {
    const ticks = [];
    for (let i = 0; i < 40; i++) {
        w.calls.length = 0;
        env.DB.queries = 0;
        const job = await tick(env, minutes(start, 2 * i));
        ticks.push({ phase: job.phase, requests: w.calls.length, queries: env.DB.queries, calls: [...w.calls] });
        if (job.phase === 'done' || job.phase === 'failed') return ticks;
    }
    throw new Error('the job never ended');
}

const latest = (env) => getDoc(env.DB, 'world_ranks', 'latest');
const powerRow = (doc, id) => doc.boards.power.rows.find((row) => row[0] === id);

/** The home server (127) has 100 players from 1000 down to 901; server 1 is full too (1024 to 925), server 2 only has a few. */
const WORLD = () => ({ 127: descending(1000, 100), 1: descending(1024, 100), 2: [1500, 100, 50] });

test('the sweep lists the servers, reads them a few a run, and saves each one\'s boards and the home server\'s world ranks', async () => {
    const env = makeEnv();
    const w = tracker({ ranks: WORLD() });
    const ticks = await run(env, w);
    assert.deepEqual(ticks.map((entry) => entry.phase), ['fetch', 'finish', 'done']);
    assert.deepEqual(ticks[0].calls, ['/api/servers', '/api/servers/catalog/127/ranks']);
    assert.deepEqual(ticks[1].calls, ['/api/servers/catalog/1/ranks', '/api/servers/catalog/2/ranks']);
    assert.ok(ticks.every((entry) => entry.requests <= BATCH + 2 && entry.queries < 50));

    const doc = await latest(env);
    assert.deepEqual([doc.day, doc.server, doc.listed, doc.read, doc.empty, doc.failed], ['2026-12-11', 127, 3, 3, 0, []]);
    assert.equal(doc.at, '2026-12-11T03:04:00.000Z');
    // 1000 is behind 24 players of server 1 and the 1500 of server 2: place 26; exact (the others' 100th is 925, the 3-row board is complete)
    assert.deepEqual(powerRow(doc, 127001), [127001, 'P127-1', 'TAG', 1000, 26, 1, 'https://example.test/a.jpg']); // the home server's rows keep their avatar
    assert.equal(doc.boards.power.cutoff, 925);
    assert.equal(powerRow(doc, 127100)[5], 0); // 901 is below server 1's 100th score: somebody outside its top 100 may be above
    assert.equal(doc.boards.kills.rows.length, 1);

    const kept = await getTexts(env.DB, 'server_ranks');
    assert.deepEqual(kept.map((row) => row.id), ['1', '127', '2']);
    const server2 = JSON.parse(kept.find((row) => row.id === '2').json);
    assert.deepEqual(Object.keys(server2.boards), ['power', 'kills', 'heroes', 'castle', 'alliance_power', 'alliance_kills']);
    assert.deepEqual(server2.boards.power[0], [2001, 1500, 'P2-1', 'TAG']); // the others' do not
    assert.equal(server2.pulled_at, 1796500001);
});

test('a day keeps the ranks by player, and the routes hand out what is saved as it is', async () => {
    const env = makeEnv();
    assert.equal((await call(env, '/api/ranks/latest', { password: null })).body, null);
    assert.deepEqual((await call(env, '/api/ranks/history', { password: null })).body, { days: [] });
    await run(env, tracker({ ranks: WORLD() }));
    await run(env, tracker({ ranks: WORLD() }), minutes(THREE, 24 * 60));
    const today = await call(env, '/api/ranks/latest', { password: null }); // public: no password
    assert.equal(today.status, 200);
    assert.equal(today.body.day, '2026-12-12');
    const { days } = (await call(env, '/api/ranks/history', { password: null })).body;
    assert.deepEqual(days.map((day) => day.date), ['2026-12-11', '2026-12-12']);
    assert.deepEqual(days[0].ranks.power['127001'], [26, 1]);
    assert.equal((await call(env, '/api/ranks/nothing', { password: null })).status, 404);
    assert.equal((await call(env, '/api/ranks/latest', { method: 'POST', password: null })).status, 404);
});

test('a server that fails is tried once more later, then it is failed and no rank is exact', async () => {
    const env = makeEnv();
    const ranks = { ...WORLD(), 3: [10] };
    for (let sid = 4; sid < 40; sid += 1) ranks[sid] = [5]; // 40 servers: one failure is under the limit
    const w = tracker({ ranks, status: { 3: [500, 500], 4: [500] } });
    const ticks = await run(env, w);
    const doc = await latest(env);
    assert.deepEqual([doc.listed, doc.read, doc.failed], [40, 39, [3]]); // 4 was read on its second try
    assert.ok(doc.boards.power.rows.every((row) => row[5] === 0));
    assert.equal(ticks.flatMap((entry) => entry.calls).filter((path) => path.includes('/catalog/3/')).length, 2);
});

test('a server the tracker has nothing for is empty, not failed', async () => {
    const env = makeEnv();
    const w = tracker({ ranks: WORLD(), status: { 2: [404] } });
    await run(env, w);
    const doc = await latest(env);
    assert.deepEqual([doc.read, doc.empty, doc.failed], [2, 1, []]);
    assert.equal(powerRow(doc, 127001)[4], 25);
});

test('a server without players is not asked for', async () => {
    const env = makeEnv();
    const w = tracker({ ranks: WORLD(), n: { 2: 0 } });
    const ticks = await run(env, w);
    assert.deepEqual(ticks[1].calls, ['/api/servers/catalog/1/ranks']);
    assert.equal((await latest(env)).listed, 2);
});

test('too many failed servers stop the sweep and leave yesterday\'s ranks as they were', async () => {
    const env = makeEnv();
    await putDoc(env.DB, 'world_ranks', 'latest', { day: '2026-12-10', boards: {} });
    const ranks = { 127: descending(1000, 100) };
    const status = {};
    for (let sid = 1; sid <= 20; sid += 1) {
        ranks[sid] = [5];
        status[sid] = [500, 500];
    }
    const ticks = await run(env, tracker({ ranks, status }));
    assert.equal(ticks.at(-1).phase, 'failed');
    assert.equal((await latest(env)).day, '2026-12-10');
    assert.equal((await getDoc(env.DB, 'world_rank_days', '2026-12-11')), null);
    assert.match((await getDoc(env.DB, 'ranks', 'job')).error, /servers failed/);
});

test('without the server list, or the home server\'s boards, nothing is saved; a first failure is tried again', async () => {
    const env = makeEnv();
    globalThis.fetch = async () => new Response('error code: 502', { status: 502 });
    assert.equal((await tick(env, THREE)).phase, 'list');
    assert.equal((await tick(env, minutes(THREE, 2))).phase, 'failed');
    assert.equal(await latest(env), null);
    assert.equal((await tick(env, minutes(THREE, 4))).phase, 'failed'); // a failed day stays failed
    assert.equal((await tick(env, minutes(THREE, 24 * 60))).phase, 'list'); // the next day starts again

    const empty = makeEnv();
    globalThis.fetch = async (url) =>
        new Response(JSON.stringify(new URL(url).pathname === '/api/servers' ? { servers: [] } : { error: 'unknown' }), { status: new URL(url).pathname === '/api/servers' ? 200 : 404 });
    assert.equal((await tick(empty, THREE)).phase, 'failed'); // not retried: a 404 is an answer
});

test('a finished day does nothing more, and no answer of the sweep goes into the tracker cache', async () => {
    const env = makeEnv();
    const w = tracker({ ranks: WORLD() });
    await run(env, w);
    w.calls.length = 0;
    env.DB.queries = 0;
    assert.equal((await tick(env, minutes(THREE, 30))).phase, 'done');
    assert.deepEqual(w.calls, []);
    assert.equal(env.DB.queries, 1);
    const cached = await env.DB.prepare('SELECT COUNT(*) AS n FROM tracker_cache').first();
    assert.equal(cached.n, 0);
});

test('only the last 90 days of ranks are kept', async () => {
    const env = makeEnv();
    for (const day of ['2026-09-12', '2026-09-13', '2026-12-10']) await putDoc(env.DB, 'world_rank_days', day, { power: {} });
    await run(env, tracker({ ranks: WORLD() }));
    // 2026-12-11 and the 89 days before it: from 2026-09-13
    assert.equal(HISTORY_DAYS, 90);
    assert.deepEqual((await getTexts(env.DB, 'world_rank_days')).map((row) => row.id), ['2026-09-13', '2026-12-10', '2026-12-11']);
});

test('a server number is read from the stored profile of the player, else from SERVER', async () => {
    const env = makeEnv({ SERVER: '2' });
    const ranks = { 2: descending(1000, 100), 1: [1] };
    await run(env, tracker({ ranks }));
    assert.equal((await latest(env)).server, 2);
    const moved = makeEnv();
    await putDoc(moved.DB, 'plunder', 'state', { me: { kid: 2, x: 5, y: 5, nick: 'Me' } });
    await run(moved, tracker({ ranks }));
    assert.equal((await latest(moved)).server, 2);
});
