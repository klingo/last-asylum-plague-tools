import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as entry from '../src/index.js';
import { CRON, SCHEDULE, runCron } from '../src/cron.js';
import { getDoc, putDoc } from '../src/db.js';
import { ACTION, ADMIN, VIEW, call, isolate, makeEnv, makeEnvScansOff } from './helpers.js';

isolate();

const worker = entry.default;

test("the Worker's entry exports its handlers and nothing else (Cloudflare refuses to start it otherwise)", () => {
    assert.deepEqual(Object.keys(entry), ['default']);
});

test("a 5xx is logged with its path, its code and the tracker's status; a 4xx is not", async () => {
    const env = makeEnv();
    const logged = [];
    const real = console.error;
    console.error = (line) => logged.push(line);
    try {
        globalThis.fetch = async () => new Response('error code: 503', { status: 503 });
        const down = await call(env, '/api/plunder/targets', { method: 'POST', body: { query: '111111111' } });
        assert.deepEqual([down.status, down.body.error], [502, 'lookup_failed']);
        await call(env, '/api/plunder/targets', { method: 'POST', body: { query: '  ' } }); // a 400
    } finally {
        console.error = real;
    }
    // (Node's own one-time warning about SQLite goes through console.error too)
    assert.deepEqual(logged.filter((line) => line.startsWith('POST ')), ['POST /api/plunder/targets 502 lookup_failed (upstream 503)']);
});

test('the pages and their files are public assets', async () => {
    const env = makeEnv();
    for (const path of ['/', '/plunder/', '/duel/', '/duel/i18n/en.json', '/shell/nav.js']) {
        assert.equal((await call(env, path, { password: null })).body, 'asset', path);
    }
});

test("the Duel's tables need the view password, however the address is written", async () => {
    const env = makeEnv();
    for (const path of ['/duel/api/weeks.json', '/duel/api/week/2026-W49.json', '/duel/%61pi/weeks.json', '/duel//api/weeks.json', '/DUEL/API/weeks.json', '/duel%2Fapi%2Fweeks.json']) {
        const answer = await call(env, path, { password: null });
        assert.deepEqual([answer.status, answer.body.error], [401, 'unauthorized'], path);
    }
    for (const password of [VIEW, ACTION, ADMIN]) {
        const answer = await call(env, '/duel/api/weeks.json', { password });
        assert.deepEqual([answer.status, answer.body], [200, 'asset']);
        assert.equal(answer.headers.get('Cache-Control'), 'private, no-store');
    }
    assert.equal((await call(env, '/duel/%E0%A4%A', { password: null })).status, 404);
});

test('each tool asks for its level: none for the public ones, action for the thieves, admin for the rest', async () => {
    const env = makeEnv();
    for (const [path, method, expected] of [
        ['/api/leadership/view', 'GET', [401, 403, 403, 200]],
        ['/api/leadership/draft', 'GET', [401, 403, 403, 200]],
        ['/api/leadership/publish', 'POST', [401, 403, 403, 200]],
        ['/api/plunder/list', 'GET', [401, 403, 403, 200]],
        ['/api/plunder/targets/5', 'DELETE', [401, 403, 403, 404]],
        ['/api/arena/list', 'GET', [401, 403, 403, 200]],
        ['/api/arena/players/5', 'DELETE', [401, 403, 403, 404]],
        ['/api/caravans/list?kid=99', 'GET', [400, 400, 400, 400]], // a server that isn't offered: refused, with no look at a map
        ['/api/map/update?kid=97', 'GET', [400, 400, 400, 400]],
        ['/api/caravans/raid?kid=97', 'GET', [401, 400, 400, 400]], // the view password's
        ['/api/map/update?kid=97', 'POST', [401, 403, 400, 400]],
        ['/api/squads/data', 'GET', [200, 200, 200, 200]],
        ['/api/config', 'GET', [200, 200, 200, 200]],
        ['/api/admin/status', 'GET', [401, 403, 403, 200]],
    ]) {
        const statuses = [];
        for (const password of [null, VIEW, ACTION, ADMIN]) statuses.push((await call(env, path, { method, password })).status);
        assert.deepEqual(statuses, expected, `${method} ${path}`);
    }
});

test("/api/config's home server is the kingdom of the player's own profile once the Plunder Watch has read it, else SERVER", async () => {
    const env = makeEnv();
    await putDoc(env.DB, 'plunder', 'state', { me: { nick: 'Klingo', abbr: 'SoIM', kid: 88, x: 5, y: 6 }, targets: {} });
    assert.deepEqual((await call(env, '/api/config', { password: null })).body, { homeServer: 88, alliance: 'SoIM' });
    await putDoc(env.DB, 'plunder', 'state', { me: { nick: 'Klingo', kid: null, x: 5, y: 6 }, targets: {} }); // a profile without a kingdom
    assert.equal((await call(env, '/api/config', { password: null })).body.homeServer, 127);
});

test("/api/config hands the pages our own server (SERVER until a profile is read) and alliance from wrangler.toml, and says so when the server isn't one", async () => {
    assert.deepEqual((await call(makeEnv(), '/api/config', { password: null })).body, { homeServer: 127, alliance: 'SoIM' });
    for (const SERVER of [undefined, '', 'abc', '0', '10000']) {
        const answer = await call(makeEnv({ SERVER }), '/api/config', { password: null });
        assert.deepEqual([answer.status, answer.body], [500, { error: 'not_configured' }], String(SERVER));
    }
});

test('an unknown tool or route is a 404', async () => {
    const env = makeEnv();
    for (const path of ['/api/', '/api/nothing/list', '/api/plunder', '/api/constructor/x', '/api/plunder/nothing']) {
        assert.equal((await call(env, path)).status, 404, path);
    }
});

test('wrangler.toml has the one cron, every minute: the daily jobs are on even minutes, the odd ones are Player Watch\'s', () => {
    const config = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
    assert.ok(config.includes(`crons = ["${CRON}"]`));
    assert.ok(config.includes('run_worker_first = true'), 'or the Duel tables would be public');
    assert.equal(CRON, '* * * * *');
    for (const time of Object.values(SCHEDULE).flat()) assert.equal(Number(time.split(':')[1]) % 2, 0, `${time} would be a Player Watch minute`);
});

test('the time of a firing picks the job: Plunder at 02:30, the cache clean-up at 02:40, squads at 09 and 21; nothing otherwise (the world rank sweep and the Arena refresh are paused)', async () => {
    const env = makeEnvScansOff(); // the other firings scan the home map, which would ask the tracker: switched off here
    const asked = [];
    globalThis.fetch = async (url) => {
        asked.push(new URL(url).pathname);
        return new Response(JSON.stringify({ results: [], members: [] }), { status: 200 });
    };
    const at = async (time) => {
        asked.length = 0;
        await runCron(new Date(`2026-12-08T${time}:00Z`), env);
        return [...asked];
    };
    assert.deepEqual(await at('02:30'), ['/v1/players/127/Me']);
    assert.deepEqual(await at('02:40'), []); // the Arena refresh would have asked /api/search: only the clean-up runs
    assert.equal((await getDoc(env.DB, 'runs', 'cleanup')).ok, true);
    assert.equal(await getDoc(env.DB, 'runs', 'arena'), null);
    assert.deepEqual(await at('02:32'), []); // the own base of a full Plunder Watch list: this one has room
    for (const time of ['02:00', '02:28', '02:42', '02:58']) assert.deepEqual(await at(time), [], time);
    for (const time of ['03:00', '05:30', '07:58']) assert.deepEqual(await at(time), [], time); // the world rank sweep's window: paused
    assert.equal(await getDoc(env.DB, 'ranks', 'job'), null);
    assert.deepEqual(await at('09:00'), ['/v1/alliances/127/SoIM']);
    assert.equal((await getDoc(env.DB, 'squads', 'job')).phase, 'failed'); // an empty roster saves nothing
    assert.deepEqual(await at('21:00'), ['/v1/alliances/127/SoIM']);
    // the other firings are the home map's scan and Player Watch's, which do nothing with the scans switched off and Player Watch off: no squad part, no daily job
    for (const time of ['02:31', '02:41', '09:01', '21:59', '13:07']) assert.deepEqual(await at(time), [], time);
    assert.equal((await getDoc(env.DB, 'squads', 'job')).slot, '2026-12-08T21'); // the 09:01 firing didn't move it
});

test('the scheduled handler runs the job of its firing time', async () => {
    const env = makeEnv();
    globalThis.fetch = async () => new Response(JSON.stringify({ members: [] }), { status: 200 });
    const pending = [];
    const event = { cron: CRON, scheduledTime: Date.parse('2026-12-08T09:02:00Z') };
    await worker.scheduled(event, env, { waitUntil: (promise) => pending.push(promise) });
    await Promise.all(pending);
    assert.equal((await getDoc(env.DB, 'squads', 'job')).slot, '2026-12-08T09');
});
