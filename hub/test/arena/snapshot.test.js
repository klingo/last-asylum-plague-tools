import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gameDay, gearInfo, ravenNames, snapshotFromArena } from '../../src/tools/arena/snapshot.js';
import { arenaAnswer, arenaHero } from './fixtures.js';

test('a gear id says its tier and slot', () => {
    assert.deepEqual(gearInfo(100503), { slot: 3, tier: 5 });
    assert.deepEqual(gearInfo(100401), { slot: 1, tier: 4 });
    assert.deepEqual(gearInfo(100201), { slot: 1, tier: 2 });
    assert.equal(gearInfo(5), null);
    assert.equal(gearInfo('100503'), null);
});

test('the snapshot keeps what is compared, hero by hero', () => {
    const snap = snapshotFromArena(arenaAnswer({ teams: [[arenaHero(10007, { seat: 2, awaken: 15, skills: [22, 33, 31, 30], gear: [42, 40, 42, 40], tier: 4 })]] }));
    assert.equal(snap.teams.length, 1);
    assert.deepEqual(snap.teams[0].heroes[0], {
        id: 10007,
        seat: 2,
        lv: 150,
        star: 50,
        q: 5,
        awaken: 15,
        power: 3_000_000,
        skills: [22, 33, 31, 30, 1],
        gear: [
            { slot: 1, tier: 4, lv: 42 },
            { slot: 2, tier: 4, lv: 40 },
            { slot: 3, tier: 4, lv: 42 },
            { slot: 4, tier: 4, lv: 40 },
        ],
    });
    assert.equal(snap.power, 3_000_000);
});

test('a skill slot or a gear piece the answer lacks is 0 / missing, not an error', () => {
    const hero = { ...arenaHero(1), skills: [[2, 7]], gear: [[100503, 9], [7, 3]] };
    const snap = snapshotFromArena(arenaAnswer({ teams: [[hero]] }));
    assert.deepEqual(snap.teams[0].heroes[0].skills, [0, 7, 0, 0, 0]);
    assert.deepEqual(snap.teams[0].heroes[0].gear, [{ slot: 3, tier: 5, lv: 9 }]); // the id of another shape is dropped
});

test('the Raven: level, stars, power, skill, six pieces and two sets', () => {
    const { raven } = snapshotFromArena(arenaAnswer());
    assert.deepEqual([raven.lv, raven.stars, raven.power, raven.skillPct], [100, 4, 5_000_000, 1500.5]);
    assert.equal(raven.gear.length, 6);
    assert.deepEqual(raven.gear[3], { slot: 3, lv: 8, q: 6, exp: 30 });
    assert.deepEqual(raven.sets[1], { slot: 1, lv: 8, q: 6 });
});

test('no team set is a snapshot with no teams; an error body or no arena is null', () => {
    assert.deepEqual(snapshotFromArena(arenaAnswer({ teams: [] })).teams, []);
    assert.equal(snapshotFromArena(null), null);
    assert.equal(snapshotFromArena({ ok: false }), null);
    assert.equal(snapshotFromArena({ ok: true, arena: null }), null);
    assert.equal(snapshotFromArena({ ok: true, arena: { teams: 'x' } }), null);
});

test('the Raven names come from the answer, null where it has none', () => {
    assert.deepEqual(ravenNames(arenaAnswer()), { gear: ['Heart of Wisdom', 'Feather', 'Beak', 'Tail', 'Claw', 'Eye'], sets: ['Mask', 'Cloak'] });
    assert.deepEqual(ravenNames(arenaAnswer({ names: false })).gear, [null, null, null, null, null, null]);
    assert.equal(ravenNames({}), null);
});

test('the game day starts at the 02:00 UTC reset', () => {
    assert.equal(gameDay(new Date('2026-12-06T01:59:59Z')), '2026-12-05');
    assert.equal(gameDay(new Date('2026-12-06T02:00:00Z')), '2026-12-06');
    assert.equal(gameDay(Date.parse('2026-12-06T12:00:00Z') / 1000), '2026-12-06');
});
