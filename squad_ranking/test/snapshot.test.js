import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDotenv } from '../fetch.js';
import { SnapshotError, normalizeSquad, normalizeSquads, takeSnapshot } from '../src/snapshot.js';

const NOW = new Date('2026-12-04T03:31:12.345Z');

const reply = (status, body, remaining = 900) => ({ ok: status >= 200 && status < 300, status, body, remaining });
const hero = (id) => ({ id, lv: 150, star: 50, q: 5, awaken: 0, honor: 3, ue: -1, tier: 10, extra: 'dropped' });
const rawSquad = (squad, power, extra = {}) => ({
    squad,
    power,
    soldiers: 2000,
    soldier_load: 2300,
    seen_at: 1796222329,
    heroes: [hero(50010)],
    troops: [{ id: 1010, tier: 10, n: 2000 }],
    ...extra,
});

/** A stand-in tracker: `roster` is the alliance answer, `profiles[uid]` a list of answers (the last one repeats). */
function tracker({ roster, profiles }) {
    const calls = [];
    const api = {
        getAlliance: async (key, server, tag, fresh) => {
            calls.push(['alliance', tag, fresh]);
            return roster;
        },
        getPlayer: async (key, uid, fresh) => {
            calls.push(['player', uid, fresh]);
            const answers = profiles[uid];
            return answers[Math.min(calls.filter((call) => call[0] === 'player' && call[1] === uid).length, answers.length) - 1];
        },
    };
    return { api, calls };
}

const rosterOf = (...members) => reply(200, { members });
const entry = (uid, name, rank = 'R1') => ({ uid, nick_name: name, rank_label: rank, power: 100 });
const run = (stub, sleeps = []) =>
    takeSnapshot({ apiKey: 'k', server: 127, alliance: 'SoIM', now: NOW, api: stub.api, sleep: async (ms) => sleeps.push(ms) });

test('a squad keeps its slot, might, soldiers, last sighting and heroes; troops and extra fields are dropped', () => {
    const squad = normalizeSquad(rawSquad(2, 29_849_484));
    assert.deepEqual(squad, {
        slot: 2,
        power: 29_849_484,
        soldiers: 2000,
        soldier_load: 2300,
        seen_at: 1796222329,
        heroes: [{ id: 50010, lv: 150, star: 50, q: 5, awaken: 0, honor: 3, ue: -1, tier: 10 }],
    });
});

test('an entry without a might or a slot is no squad; squads come in slot order', () => {
    assert.equal(normalizeSquad({ squad: 1 }), null);
    assert.equal(normalizeSquad({ power: 5 }), null);
    assert.deepEqual(
        normalizeSquads([rawSquad(3, 1), { squad: 2 }, rawSquad(1, 2)]).map((squad) => squad.slot),
        [1, 3],
    );
    assert.deepEqual(normalizeSquads(undefined), []);
});

test('the snapshot lists every member of the roster, by uid, with the profile\'s name, the roster\'s rank and squads', async () => {
    const stub = tracker({
        roster: rosterOf(entry(20, 'Bob', 'R2'), entry(10, 'Anna', 'R4')),
        profiles: {
            10: [reply(200, { nick: 'Anna the Great', power: 555, squads: [rawSquad(1, 30)] })],
            20: [reply(200, { nick_name: 'Bob', squads: [] })],
        },
    });
    const { snapshot, remaining } = await run(stub);
    assert.equal(snapshot.date, '2026-12-04');
    assert.equal(snapshot.fetched_at, '2026-12-04T03:31:12Z');
    assert.deepEqual([snapshot.server, snapshot.alliance, snapshot.failed], [127, 'SoIM', []]);
    assert.deepEqual(snapshot.members.map(({ uid, name, rank }) => [uid, name, rank]), [
        [10, 'Anna the Great', 'R4'],
        [20, 'Bob', 'R2'],
    ]);
    assert.equal('power' in snapshot.members[0], false, "the player's own total power isn't kept");
    assert.equal(snapshot.members[0].squads[0].power, 30);
    assert.deepEqual(snapshot.members[1].squads, []);
    assert.equal(remaining, 900);
    assert.deepEqual(stub.calls[0], ['alliance', 'SoIM', true]); // asked live
    assert.deepEqual(stub.calls[1], ['player', 20, true]); // profiles are asked in roster order, the file is by uid
});

test('a call that fails with a 5xx or no answer is tried once more from the cache, after a pause', async () => {
    const stub = tracker({
        roster: rosterOf(entry(10, 'Anna')),
        profiles: { 10: [reply(504, null), reply(200, { squads: [rawSquad(1, 30)] })] },
    });
    const sleeps = [];
    const { snapshot } = await run(stub, sleeps);
    assert.deepEqual(stub.calls.filter((call) => call[0] === 'player'), [['player', 10, true], ['player', 10, false]]);
    assert.equal(sleeps.length, 1);
    assert.equal(snapshot.failed.length, 0);
    assert.equal(snapshot.members[0].squads.length, 1);
});

test('a profile that fails twice is listed as failed, the member stays with unknown squads (null)', async () => {
    const stub = tracker({
        roster: rosterOf(entry(10, 'Anna'), entry(20, 'Bob')),
        profiles: { 10: [reply(502, null), reply(0, null)], 20: [reply(404, null)] },
    });
    const { snapshot } = await run(stub);
    assert.deepEqual(snapshot.failed, [
        { uid: 10, name: 'Anna', status: 0 },
        { uid: 20, name: 'Bob', status: 404 },
    ]);
    assert.deepEqual(snapshot.members.map((member) => [member.uid, member.name, member.squads]), [[10, 'Anna', null], [20, 'Bob', null]]);
});

test('a 404 is not tried again (it would cost another request for the same answer)', async () => {
    const stub = tracker({ roster: rosterOf(entry(10, 'Anna')), profiles: { 10: [reply(404, null)] } });
    await run(stub);
    assert.equal(stub.calls.filter((call) => call[0] === 'player').length, 1);
});

test('a used up limit or a rejected key stops the run with an error, so nothing is saved', async () => {
    for (const status of [429, 401]) {
        const onProfile = tracker({
            roster: rosterOf(entry(10, 'Anna'), entry(20, 'Bob')),
            profiles: { 10: [reply(200, { squads: [] })], 20: [reply(status, null)] },
        });
        await assert.rejects(run(onProfile), SnapshotError);
        const onRoster = tracker({ roster: reply(status, null), profiles: {} });
        await assert.rejects(run(onRoster), SnapshotError);
    }
});

test('no roster (not found, or empty) is an error, not an empty snapshot', async () => {
    await assert.rejects(run(tracker({ roster: reply(404, null), profiles: {} })), /No roster for SoIM/);
    await assert.rejects(run(tracker({ roster: rosterOf(), profiles: {} })), SnapshotError);
});

test('parseDotenv reads KEY=value lines, with or without quotes', () => {
    assert.deepEqual(parseDotenv('LAT_API_KEY=lap_a,lap_b\r\n# note\nOTHER = "x y"\n'), { LAT_API_KEY: 'lap_a,lap_b', OTHER: 'x y' });
});
