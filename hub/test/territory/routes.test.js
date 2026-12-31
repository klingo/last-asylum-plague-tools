import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { getDoc, putDoc } from '../../src/db.js';
import { findTerritories } from '../../src/tools/territory/territory.js';
import { ACTION, ADMIN, VIEW, call, isolate, makeEnv, makeEnvScansOff, mapApi } from '../helpers.js';

isolate();

const NOW = Date.now();
/** The home map as the Worker reads it (`layers=cities,thieves,mechs,royal_city`); `mechs` is the territory list. */
const mapOf = (mechs, extra = {}) => ({ server: 127, scanned_at: NOW / 1000 - 300, age_sec: 300, bounds: { min: 1, max: 1000 }, layers: ['cities', 'thieves', 'mechs'], cities: [], alliances: [], thieves: [], mechs, ...extra });
/** A row of `mechs` (the shape the docs' field names suggest: the list was empty when this was written). */
const IDS = { SoIM: 16_805_095, FLOK: 16_806_461 }; // the alliances by their tracker id
const row = (x, y, tag, extra = {}) => ({ name: 'x', level: 1, x, y, state: 'occupied', alliance: tag === undefined ? null : { id: IDS[tag], tag, name: 'Some Alliance', server: 127 }, ...extra });

let env;
beforeEach(() => {
    env = makeEnv();
});

test('the map and the state are public, saving needs the admin password, nothing else exists', async () => {
    mapApi({ maps: { 127: mapOf([]) } });
    for (const path of ['/api/territory/map', '/api/territory/state']) {
        for (const [password, status] of [[null, 200], [VIEW, 200], [ACTION, 200], [ADMIN, 200]]) assert.equal((await call(env, path, { password })).status, status, `${path} ${password}`);
    }
    const state = { version: 0, owners: {}, steps: [{ take: [], release: [] }] };
    for (const [password, status] of [[null, 401], [VIEW, 403], [ACTION, 403], [ADMIN, 200]]) assert.equal((await call(env, '/api/territory/state', { method: 'PUT', body: { state }, password })).status, status, String(password));
    assert.equal((await call(env, '/api/territory/other')).status, 404);
    assert.equal((await call(env, '/api/territory/map', { method: 'POST' })).status, 404);
});

test('everybody reads the hand-made owners the map shows, the plan\'s steps are for the view password and up', async () => {
    const doc = { version: 0, owners: { '887:262': 16_806_461 }, steps: [{ take: ['887:412'], release: [] }, { take: [], release: [] }] };
    const saved = (await call(env, '/api/territory/state', { method: 'PUT', body: { state: doc } })).body.state;
    const asPublic = await call(env, '/api/territory/state', { password: null });
    assert.deepEqual(asPublic.body, { state: { version: 1, owners: { '887:262': 16_806_461 }, steps: [] }, alliance: 'SoIM' });
    for (const password of [VIEW, ACTION, ADMIN]) assert.deepEqual((await call(env, '/api/territory/state', { password })).body.state, saved, String(password));
});

test('the state starts empty and names our alliance (ALLIANCE of wrangler.toml); a save keeps it, moves the version on and is read back', async () => {
    const first = await call(env, '/api/territory/state', { password: VIEW });
    const none = { take: [], release: [] };
    assert.deepEqual(first.body, { state: { version: 0, owners: {}, steps: [none, none, none] }, alliance: 'SoIM' });
    const doc = { version: 0, owners: { '887:262': 16_806_461 }, steps: [{ take: ['887:412'], release: ['962:337'] }, { take: ['887:262'], release: [] }] };
    const saved = await call(env, '/api/territory/state', { method: 'PUT', body: { state: doc } });
    assert.deepEqual(saved.body.state, { version: 1, owners: { '887:262': 16_806_461 }, steps: doc.steps });
    assert.deepEqual((await call(env, '/api/territory/state', { password: VIEW })).body.state, saved.body.state);
});

test('a state saved from an older version is refused (409), so the admin never overwrites a newer save; a broken one is refused (400)', async () => {
    const doc = { version: 0, owners: {}, steps: [{ take: [], release: [] }] };
    const withTake = (take) => [{ take, release: [] }];
    await call(env, '/api/territory/state', { method: 'PUT', body: { state: doc } });
    const stale = await call(env, '/api/territory/state', { method: 'PUT', body: { state: { ...doc, steps: withTake(['887:262']) } } });
    assert.deepEqual([stale.status, stale.body], [409, { error: 'stale' }]);
    const next = await call(env, '/api/territory/state', { method: 'PUT', body: { state: { ...doc, version: 1, steps: withTake(['887:262']) } } });
    assert.equal(next.body.state.version, 2);
    for (const state of [{ ...doc, version: 2, steps: withTake(['500:500']) }, { ...doc, version: 2, steps: [] }, { ...doc, version: 2, owners: { '887:262': 'nope!' } }, { ...doc, version: 2, owners: { '887:262': 'FLOK' } }, null, 'x']) {
        assert.deepEqual([(await call(env, '/api/territory/state', { method: 'PUT', body: { state } })).status, (await call(env, '/api/territory/state', { method: 'PUT', body: { state } })).body], [400, { error: 'invalid' }]);
    }
    assert.equal((await call(env, '/api/territory/state', { method: 'PUT' })).status, 400);
});

test('a stored plan that is broken reads as an empty state', async () => {
    env.DB.sqlite.exec("INSERT INTO territory_plan (id, version) VALUES (1, 'x')"); // SQLite takes any value in the column
    const none = { take: [], release: [] };
    assert.deepEqual((await call(env, '/api/territory/state')).body.state, { version: 0, owners: {}, steps: [none, none, none] });
});

test('a step keeps its day through a save; a day that is not one is refused', async () => {
    const doc = { version: 0, owners: {}, steps: [{ take: ['887:412'], release: [], date: '2026-12-28' }, { take: [], release: [] }] };
    const saved = await call(env, '/api/territory/state', { method: 'PUT', body: { state: doc } });
    assert.equal(saved.body.state.steps[0].date, '2026-12-28');
    assert.equal((await call(env, '/api/territory/state')).body.state.steps[0].date, '2026-12-28');
    const bad = await call(env, '/api/territory/state', { method: 'PUT', body: { state: { ...doc, version: 1, steps: [{ ...doc.steps[0], date: '2026-13-01' }] } } });
    assert.deepEqual([bad.status, bad.body], [400, { error: 'invalid' }]);
});

test('a save from before the steps (`take` and `release` of the document) is still accepted, as step 1', async () => {
    const saved = await call(env, '/api/territory/state', { method: 'PUT', body: { state: { version: 0, owners: {}, take: ['887:412'], release: [] } } });
    assert.deepEqual(saved.body.state.steps[0], { take: ['887:412'], release: [] });
});

test("the map is the home server's `mechs` list: one row per tile with its holder, read in the one request the home pages share", async () => {
    const api = mapApi({ maps: { 127: mapOf([row(962, 337, 'SoIM'), row(887, 262, 'FLOK', { protected_until: 1_798_553_070 }), row(812, 337, undefined), row(500, 500, 'SoIM')]) } });
    const answer = await call(env, '/api/territory/map', { password: VIEW });
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body.tiles, [
        { id: '962:337', tag: 'SOIM', allianceId: 16_805_095, allianceName: 'Some Alliance', protectedUntil: null, state: 'occupied', name: 'x' },
        { id: '887:262', tag: 'FLOK', allianceId: 16_806_461, allianceName: 'Some Alliance', protectedUntil: 1_798_553_070, state: 'occupied', name: 'x' },
        { id: '812:337', tag: '', allianceId: null, allianceName: null, protectedUntil: null, state: 'occupied', name: 'x' },
    ]); // the Royal City is not a tile to hold
    assert.deepEqual([answer.body.kid, answer.body.total], [127, 4]);
    assert.ok(answer.body.scanAt < answer.body.serverMs);
    assert.deepEqual(api.calls.map((c) => [c.method, c.path]), [['GET', '/v1/map/127']]);
    await call(env, '/api/thieves/list', { password: ACTION });
    await call(env, '/api/caravans/foreigners?kid=127', { password: null });
    assert.equal(api.calls.length, 1, 'the territories, the thieves and the visitors are one scan');
});

test("the Royal City's holder comes with the map from its `royal_city` object (no player, no tile); a map without one has none", async () => {
    const king = { name: 'A King' };
    mapApi({ maps: { 127: mapOf([row(962, 337, 'SoIM')], { royal_city: { x: 500, y: 500, alliance: { id: 3, tag: 'flok', name: 'Flock', server: 127 }, king, protected_until: 1_798_553_070 } }) } });
    const held = await call(env, '/api/territory/map', { password: null });
    assert.deepEqual(held.body.royal, { tag: 'FLOK', allianceId: 3, allianceName: 'Flock', protectedUntil: 1_798_553_070, state: null, name: null });
    assert.equal(JSON.stringify(held.body).includes('A King'), false); // the king is a player: not kept
    assert.equal(held.body.tiles.length, 1);
});

test('the Royal City held by nobody, or missing from the map', () => {
    assert.deepEqual(findTerritories(mapOf([row(962, 337, 'SoIM')], { royal_city: { x: 500, y: 500, alliance: null, king: null } })).royal, { tag: '', allianceId: null, allianceName: null, protectedUntil: null, state: null, name: null });
    for (const royal_city of [undefined, null, 'x', []]) assert.equal(findTerritories(mapOf([row(962, 337, 'SoIM')], { royal_city })).royal, null, String(royal_city));
});

test('while the tracker lists no territories (the list is empty) the map has none, and says so', async () => {
    mapApi({ maps: { 127: mapOf([]) } });
    const answer = await call(env, '/api/territory/map', { password: VIEW });
    assert.deepEqual([answer.status, answer.body.tiles, answer.body.total], [200, [], 0]);
});

test('a map without a `mechs` list, or whose rows lie on no tile, is a changed format (502)', async () => {
    mapApi({ maps: { 127: mapOf(undefined) } });
    const missing = await call(env, '/api/territory/map', { password: VIEW });
    assert.deepEqual([missing.status, missing.body], [502, { error: 'upstream_changed' }]);
    const other = makeEnv();
    mapApi({ maps: { 127: mapOf([{ weird: true }, { x: 456, y: 456, alliance: null }]) } });
    assert.equal((await call(other, '/api/territory/map', { password: VIEW })).status, 502);
});

test('the update poll with auto=0 follows a scan but never marks the server as watched or starts one; with the cron\'s scans switched off the usual poll of the home server does', async () => {
    const env = makeEnvScansOff();
    const api = mapApi({ jobs: { 7: { status: 'scanning', progress_pct: 40 } } });
    const manual = await call(env, '/api/map/update?kid=127&auto=0', { password: ACTION });
    assert.deepEqual([manual.status, manual.body.manual, manual.body.nextAutoSec, manual.body.job, manual.body.auto], [200, true, null, null, true]);
    assert.deepEqual(api.calls, []);
    assert.equal(await getDoc(env.DB, 'map', 'watch'), null);
    const usual = await call(env, '/api/map/update?kid=127', { password: ACTION });
    assert.equal(usual.body.manual, false);
    assert.deepEqual(api.calls.filter((c) => c.method === 'POST').map((c) => c.path), ['/v1/map/127/update']);
    // once a scan goes, the manual poll still follows it (the job is free)
    const following = await call(env, '/api/map/update?kid=127&auto=0', { password: ACTION });
    assert.equal(following.body.job.status, 'scanning');
});

test('with the cron\'s scans on, the auto=0 poll of the home server is not manual: it counts down to the cron\'s scan, for a visitor without the action password too, and still starts nothing', async () => {
    const api = mapApi({});
    const visitor = await call(env, '/api/map/update?kid=127&auto=0', { password: null });
    assert.deepEqual([visitor.status, visitor.body.auto, visitor.body.manual], [200, false, false]); // `auto: false`: nothing is scanned for this visitor, the cron's scans are what it waits for
    assert.equal(typeof visitor.body.nextAutoSec, 'number');
    const action = await call(env, '/api/map/update?kid=127&auto=0', { password: ACTION });
    assert.deepEqual([action.body.auto, action.body.manual], [true, false]);
    assert.deepEqual(api.calls, []);
    assert.equal(await getDoc(env.DB, 'map', 'watch'), null);
    // another server's poll is no business of the cron's: manual as before
    const other = await call(env, '/api/map/update?kid=98&auto=0', { password: ACTION });
    assert.equal(other.body.manual, true);
});

test('the countdown is the key of the cron\'s: its own key (PLAYERWATCH_API_KEY) sets the slot, and one that answered pro_required today makes the poll manual again', async () => {
    const own = makeEnv({ LAT_API_KEYS: 'general', PLAYERWATCH_API_KEY: 'own' });
    const api = mapApi({});
    await putDoc(own.DB, 'map', 'slots', { nextAt: { 1: Date.now() + 200_000 } }); // the general key (0) is free now, Player Watch's (1) in 200 s
    const waiting = await call(own, '/api/map/update?kid=127&auto=0', { password: null });
    assert.equal(waiting.body.manual, false);
    assert.ok(waiting.body.nextAutoSec >= 199 && waiting.body.nextAutoSec <= 201, String(waiting.body.nextAutoSec));
    await putDoc(own.DB, 'map', 'slots', { nextAt: {}, notPro: { day: new Date().toISOString().slice(0, 10), keys: [1] } });
    const noPro = await call(own, '/api/map/update?kid=127&auto=0', { password: null });
    assert.deepEqual([noPro.body.manual, noPro.body.nextAutoSec], [true, null]);
    assert.deepEqual(api.calls, []); // the page only waits for the cron's scan: no key of either kind was used for one
});

test('the button still starts a scan with the action password, as on every map page', async () => {
    const api = mapApi({});
    assert.equal((await call(env, '/api/map/update?kid=127', { method: 'POST', password: VIEW })).status, 403);
    const started = await call(env, '/api/map/update?kid=127', { method: 'POST', password: ACTION });
    assert.equal(started.status, 200);
    assert.deepEqual(api.calls.map((c) => c.path), ['/v1/map/127/update']);
});

test('a row is read leniently: the holder as an object with a tag, a plain tag or `alliance_tag`; a place between two tiles is the nearer; no holder is nobody', () => {
    const found = findTerritories(
        mapOf([
            { x: 962, y: 337, alliance: { tag: 'soim', id: 42 }, protected_until: 1_798_553_070 },
            { x: 887, y: 262, alliance: 'flok' },
            { x: 887, y: 187, alliance: { tag: 'x', id: 'abc' } }, // an id that is no number: none
            { x: 887, y: 112, alliance: { tag: 'x', id: -3 } },
            { x: 812, y: 337, alliance_tag: 'NSK' },
            { x: 800, y: 340 }, // between: the nearer tile again, this row wins
            { x: 737, y: 337, alliance: null, protected_until: null },
            { x: 887, y: 412, protected_until: 0 }, // no protection: null, 0 or not a number
            { x: 1, y: 1 }, // snaps to a corner tile
            { x: 500, y: 500, alliance: { tag: 'SoIM' } },
            null,
        ]),
        NOW,
    );
    assert.deepEqual(found.tiles, [
        { id: '962:337', tag: 'SOIM', allianceId: 42, allianceName: null, protectedUntil: 1_798_553_070, state: null, name: null },
        { id: '887:262', tag: 'FLOK', allianceId: null, allianceName: null, protectedUntil: null, state: null, name: null },
        { id: '887:187', tag: 'X', allianceId: null, allianceName: null, protectedUntil: null, state: null, name: null },
        { id: '887:112', tag: 'X', allianceId: null, allianceName: null, protectedUntil: null, state: null, name: null },
        { id: '812:337', tag: '', allianceId: null, allianceName: null, protectedUntil: null, state: null, name: null },
        { id: '737:337', tag: '', allianceId: null, allianceName: null, protectedUntil: null, state: null, name: null },
        { id: '887:412', tag: '', allianceId: null, allianceName: null, protectedUntil: null, state: null, name: null },
        { id: '37:37', tag: '', allianceId: null, allianceName: null, protectedUntil: null, state: null, name: null },
    ]);
    assert.equal(found.total, 11);
    assert.equal(findTerritories(null), null);
    assert.equal(findTerritories({ mechs: 'x' }), null);
});

test('the plan is stored in tables and read back as saved: the order of each list, a step\'s day, the owners, the version', async () => {
    const doc = { version: 0, owners: { '887:262': 16_806_461, '962:337': 16_805_095 }, steps: [{ take: ['887:412', '887:262', '812:337'], release: ['962:337'], date: '2027-01-05' }, { take: [], release: [] }, { take: ['962:337'], release: [] }] };
    await call(env, '/api/territory/state', { method: 'PUT', body: { state: doc } });
    const marks = env.DB.sqlite.prepare('SELECT step, action, tile, position FROM territory_plan_marks ORDER BY step, action, position').all().map((row) => [row.step, row.action, row.tile, row.position]);
    assert.deepEqual(marks, [[1, 'release', '962:337', 0], [1, 'take', '887:412', 0], [1, 'take', '887:262', 1], [1, 'take', '812:337', 2], [3, 'take', '962:337', 0]]);
    assert.deepEqual(env.DB.sqlite.prepare('SELECT step, date FROM territory_plan_steps ORDER BY step').all().map((row) => [row.step, row.date]), [[1, '2027-01-05'], [2, null], [3, null]]);
    assert.equal(env.DB.sqlite.prepare('SELECT version FROM territory_plan').get().version, 1);
    assert.deepEqual((await call(env, '/api/territory/state')).body.state, { ...doc, version: 1 });
    // a second save replaces the plan: fewer steps, no owners
    const smaller = { version: 1, owners: {}, steps: [{ take: ['887:412'], release: [] }] };
    await call(env, '/api/territory/state', { method: 'PUT', body: { state: smaller } });
    assert.deepEqual((await call(env, '/api/territory/state')).body.state, { ...smaller, version: 2 });
    assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM territory_owners').get().n, 0);
});
