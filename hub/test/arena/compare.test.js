import assert from 'node:assert/strict';
import { test } from 'node:test';
import { METRICS, barSegments, changeOf, dayAtLeast, gearScore, heroFields, median, metricsOf, series, standing, heroPairs } from '../../public/arena/compare.js';
import { snapshotFromArena } from '../../src/tools/arena/snapshot.js';
import { arenaAnswer, arenaHero } from './fixtures.js';

const snapOf = (teams, raven) => snapshotFromArena(arenaAnswer({ teams, raven }));

test('metrics: sums over every hero of every team, and the Raven', () => {
    const snap = snapOf([[arenaHero(1, { skills: [10, 10, 10, 10], gear: [20, 20, 20, 20] })], [arenaHero(2, { skills: [5, 5, 5, 5], gear: [1, 2, 3, 4] })]]);
    const m = metricsOf(snap);
    assert.equal(m.power, 6_000_000);
    assert.equal(m.skillSum, 41 + 21); // the fifth slot (level 1) counts
    assert.equal(m.gearSum, 80 + 10);
    assert.equal(m.heroes, 2);
    assert.deepEqual([m.ravenLv, m.ravenPower, m.ravenGearSum], [100, 5_000_000, 48]);
});

test('metrics: no snapshot is all null; no team is null for the arena ones but the Raven stays', () => {
    assert.deepEqual(Object.values(metricsOf(null)), METRICS.map(() => null));
    const none = metricsOf(snapOf([]));
    assert.deepEqual([none.power, none.skillSum, none.gearSum, none.heroes], [null, null, null, null]);
    assert.equal(none.ravenLv, 100);
});

test('median of an odd, even and empty list', () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, 1, 2, 3]), 2.5);
    assert.equal(median([]), null);
});

test('standing: my rank, ties share a place, a missing value never ranks', () => {
    const row = (power) => ({ ...Object.fromEntries(METRICS.map((k) => [k, null])), power });
    const result = standing(row(50), [row(100), row(50), row(10), row(null)]);
    assert.deepEqual(result.power, { mine: 50, rank: 2, of: 4, best: 100, median: 50 });
    assert.deepEqual(standing(row(null), [row(1)]).power, { mine: null, rank: null, of: 1, best: 1, median: 1 });
    assert.equal(standing(row(5), []).power.rank, 1);
});

test('change: now minus before, null where a side has none', () => {
    const now = { ...Object.fromEntries(METRICS.map((k) => [k, 10])), ravenLv: null };
    const before = { ...Object.fromEntries(METRICS.map((k) => [k, 4])), skillSum: null };
    const change = changeOf(now, before);
    assert.equal(change.power, 6);
    assert.equal(change.skillSum, null);
    assert.equal(change.ravenLv, null);
    assert.equal(changeOf(now, null).power, null);
});

test('the older day for a change: the newest one at least that many days before the latest', () => {
    const history = ['2026-12-06', '2026-12-05', '2026-12-04', '2026-12-01', '2026-11-28'].map((day, i) => ({ day, snap: i === 2 ? null : { i } }));
    const latest = history[0];
    assert.equal(dayAtLeast(history, latest, 1).day, '2026-12-05');
    assert.equal(dayAtLeast(history, latest, 3).day, '2026-12-01'); // 12-04 has no snapshot, 12-03 / 12-02 don't exist
    assert.equal(dayAtLeast(history, latest, 7).day, '2026-11-28');
    assert.equal(dayAtLeast(history, latest, 30), null);
    assert.equal(dayAtLeast(history, null, 1), null);
});

test('the trend is the daily totals, oldest first, without days that have no snapshot', () => {
    const history = [
        { day: '2026-12-06', snap: snapOf([[arenaHero(1, { power: 3 })]]) },
        { day: '2026-12-05', snap: null },
        { day: '2026-12-04', snap: snapOf([[arenaHero(1, { power: 1 })]]) },
    ];
    assert.deepEqual(series(history).map((d) => [d.day, d.power]), [['2026-12-04', 1], ['2026-12-06', 3]]);
});

test('gear is compared by tier first, then level', () => {
    assert.ok(gearScore({ tier: 5, lv: 1 }) > gearScore({ tier: 4, lv: 60 }));
    assert.equal(gearScore(undefined), null);
});

test('a hero\'s fields: skills, gear by slot, gear not worn is null', () => {
    const snap = snapOf([[{ ...arenaHero(1), gear: [[100503, 9]] }]]);
    const fields = heroFields(snap.teams[0].heroes[0]);
    assert.equal(fields.s1, 20);
    assert.deepEqual([fields.star, fields.awaken], [50, 0]);
    assert.equal(fields.s5, 1);
    assert.equal(fields.g3, 5009);
    assert.equal(fields.g1, null);
});

test('hero pairs: my heroes in my team order, each with their strongest copy of the same hero or null', () => {
    const mine = snapOf([[arenaHero(1), arenaHero(2)], [arenaHero(3)]]);
    const theirs = snapOf([[arenaHero(9), arenaHero(1, { power: 10 })], [arenaHero(1, { power: 50 }), arenaHero(3)]]);
    const pairs = heroPairs(mine, theirs);
    assert.deepEqual(pairs.map((p) => [p.team, p.hero.id, p.theirs?.id ?? null]), [[0, 1, 1], [0, 2, null], [1, 3, 3]]);
    assert.equal(pairs[0].theirs.power, 50); // the strongest copy of hero 1, from their second team
    assert.deepEqual(heroPairs(mine, null).map((p) => p.theirs), [null, null, null]);
    assert.deepEqual(heroPairs(null, theirs), []);
});

test('barSegments: neutral up to what both have, then the difference in the colour of the verdict', () => {
    assert.deepEqual(barSegments(30, 20, 10, 40), { verdict: 'ahead', base: 50, extra: 25 });
    assert.deepEqual(barSegments(20, 30, -10, 40), { verdict: 'behind', base: 50, extra: 25 });
    assert.deepEqual(barSegments(20, 20, 0, 40), { verdict: 'level', base: 50, extra: 0 });
    // nothing to compare: neutral up to the larger amount (mine alone where they have nothing, theirs alone where I have nothing)
    assert.deepEqual(barSegments(20, 0, null, 40), { verdict: '', base: 50, extra: 0 });
    assert.deepEqual(barSegments(0, 30, null, 40), { verdict: '', base: 75, extra: 0 });
    // beyond a full bar the bar stops; the verdict comes from the sign of the lead, not from the amounts (a rarity step at a lower level)
    assert.deepEqual(barSegments(60, 20, 1, 40), { verdict: 'ahead', base: 50, extra: 50 });
    assert.deepEqual(barSegments(10, 20, 1, 40), { verdict: 'ahead', base: 25, extra: 25 });
});
