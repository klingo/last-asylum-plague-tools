import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { putDoc } from '../../src/db.js';
import { handle as caravans } from '../../src/tools/caravans/index.js';
import { handle as map } from '../../src/tools/map/index.js';
import { findRaidTargets } from '../../src/tools/caravans/raid.js';
import { isRaidDay, offered } from '../../public/caravans/servers.js';
import { PAGES } from '../../public/shell/pages.js';
import { ACTION, isolate, makeEnvScansOff as makeEnv, mapApi } from '../helpers.js'; // the cron's scans are switched off: the pages scan, which is what the update polls here are about

isolate();

const SATURDAY = new Date('2026-12-12T12:00:00Z');
const FRIDAY = new Date('2026-12-11T12:00:00Z');

const city = (id, name, patch = {}) => ({ player_id: id, name, x: 500, y: 500, level: 30, power: 200_000_000, kills: 0, alliance_id: null, alliance_tag: '', home_server: 99, shielded: false, permanent_shield: false, skin_id: null, ...patch });
const CITIES = [
    city(1, 'Local', { power: 100_000_000 }),
    city(2, 'Outsider', { home_server: 98, power: 300_000_000 }),
    city(3, 'Ours', { home_server: 127 }),
    city(4, 'Unknown', { home_server: 0 }),
    city(5, 'Shielded', { shielded: true }),
    city(6, 'Forever', { permanent_shield: true }),
    city(7, 'Low', { level: 29 }),
    city(8, 'Weak', { power: 99_999_999 }),
    city(9, 'Ally', { home_server: 127, alliance_tag: 'SoIM', shielded: true, level: 20, power: 5_000_000 }),
    city(10, 'Namesake', { home_server: 98, alliance_tag: 'SoIM' }),
];
const mapOf = () => ({ server: 99, scanned_at: SATURDAY.getTime() / 1000 - 360, age_sec: 360, bounds: { min: 1, max: 1000 }, layers: ['cities'], cities: CITIES, alliances: [] });

let env;
beforeEach(() => {
    env = makeEnv();
});
async function look(path, now, password = null, method = 'GET') {
    const route = path.split('?')[0];
    const tool = route === '/update' ? 'map' : 'caravans'; // the raid's targets are the caravans' tool's, the scans of its server the map tool's
    const request = new Request(`https://hub.test/api/${tool}${path}`, { method, headers: password ? { Authorization: `Bearer ${password}` } : {} });
    const response = await (tool === 'map' ? map : caravans)(request, env, route, now);
    return { status: response.status, body: await response.json() };
}

test('the raid is on during the game\'s Saturday, which begins at 02:00 UTC', () => {
    const on = (iso) => isRaidDay(Date.parse(iso));
    assert.deepEqual(['2026-12-12T01:59:59Z', '2026-12-12T02:00:00Z', '2026-12-13T01:59:59Z', '2026-12-13T02:00:00Z'].map(on), [false, true, true, false]);
    assert.deepEqual([99, 98].map((kid) => offered('raid', kid, 127, SATURDAY.getTime())), [true, false]);
    assert.equal(offered('raid', 99, 127, FRIDAY.getTime()), false);
    assert.equal(offered('raid', 99, null, SATURDAY.getTime()), false); // our own players could not be left out
    assert.deepEqual([SATURDAY, FRIDAY].map((day) => offered('update', 99, 127, day.getTime())), [true, false]);
});

test('findRaidTargets: level 30, no shield, 100M or more, from any known server but our own, strongest first', () => {
    const found = findRaidTargets(mapOf(), 127, 'SoIM', SATURDAY.getTime());
    assert.deepEqual(found.players.map((p) => [p.nick, p.home]), [['Outsider', 98], ['Namesake', 98], ['Local', 99]]);
    assert.deepEqual(found.allies.map((p) => p.nick), ['Ally']);
    assert.deepEqual(findRaidTargets(mapOf(), 127, '').allies, []); // our alliance not known
    assert.deepEqual([found.kid, found.total, found.rule], [99, 10, { level: 30, power: 100_000_000, home: 127 }]);
    assert.ok(Array.isArray(found.hives));
    assert.equal(findRaidTargets({}, 127, 'SoIM'), null);
});

test('GET /raid reads the cities of the raid server once, and on any other day asks for nothing', async () => {
    const api = mapApi({ maps: { 99: mapOf() } });
    const refused = await look('/raid?kid=99', FRIDAY);
    assert.deepEqual([refused.status, refused.body], [400, { error: 'no_raid' }]);
    assert.equal((await look('/update?kid=99', FRIDAY)).body.error, 'server_not_offered');
    assert.equal((await look('/raid?kid=98', SATURDAY)).body.error, 'server_not_offered');
    assert.equal(api.calls.length, 0);
    await putDoc(env.DB, 'plunder', 'state', { me: { abbr: 'SoIM', kid: 127, x: 1, y: 1 } });
    const answer = await look('/raid?kid=99', SATURDAY);
    assert.deepEqual([answer.status, answer.body.players.length, answer.body.allies.length], [200, 3, 1]);
    await look('/raid?kid=99', SATURDAY);
    assert.equal(api.calls.length, 1);
});

test('the raid server is manual first: it is updated by itself only after a scan by hand', async () => {
    const api = mapApi({ maps: { 99: mapOf() }, update: { 99: { job_id: 1, status: 'queued' } }, jobs: { 1: { status: 'done', progress_pct: 100 } } });
    const before = await look('/update?kid=99&auto=1', SATURDAY, ACTION);
    assert.deepEqual([before.body.manual, api.calls.length], [true, 0]);
    await look('/update?kid=99', SATURDAY, ACTION, 'POST');
    assert.equal((await look('/update?kid=99&auto=1', SATURDAY, ACTION)).body.manual, false);
});

test('the raid page has an address of its own and runs on the map pages\' script and styles', () => {
    assert.equal(PAGES.find((page) => page.key === 'raid').href, '/raid/');
    const html = readFileSync(new URL('../../public/raid/index.html', import.meta.url), 'utf8');
    for (const part of ['data-page="raid" data-requires="view"', 'src="/caravans/app.js"', 'href="/caravans/style.css"']) assert.ok(html.includes(part), part);
});
