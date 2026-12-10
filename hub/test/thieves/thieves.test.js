import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAIR_GAME_MS, LEVELS, findThieves, levelOfPower } from '../../src/tools/thieves/thieves.js';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
// [x, y, camp type, gone at, spawned at, owner, alliance tag, power]
const row = (owner, goneInHours, power = 31_500_000, tag = 'AP3X') => [364, 376, 100215, NOW + goneInHours * HOUR, NOW + (goneInHours - 3.9) * HOUR, owner, tag, power];
const mapOf = (thieves, extra = {}) => ({ kid: 88, cities: [[1, 'Anna']], thieves, server_ms: NOW, stats: { last_updated_at: NOW / 1000 - 300 }, ...extra });

test("the level comes from the power: the tracker's table, levels 5 to 100 in steps of 5", () => {
    assert.equal(LEVELS.size, 20);
    assert.deepEqual([...LEVELS.values()], Array.from({ length: 20 }, (_, i) => 5 * (i + 1)));
    assert.deepEqual([22_000_000, 24_000_000, 31_500_000, 33_000_000, 36_000_000, 37_500_000].map(levelOfPower), [55, 60, 75, 80, 90, 95]);
    assert.equal(levelOfPower(12_345), null); // a power that isn't in the table has no level
});

test('the fair game rule is three hours', () => {
    assert.equal(FAIR_GAME_MS, 3 * HOUR);
});

test('the thieves that are not gone yet, the one that disappears first on top, each with its level', () => {
    const found = findThieves(mapOf([row('B', 2), row('Gone', -1), row('A', 0.5, 22_000_000), row('Now', 0)]), NOW);
    assert.deepEqual(found.thieves.map((t) => [t.owner, t.level]), [['A', 55], ['B', 75]]); // one gone at exactly the clock is gone
    assert.deepEqual(found.thieves[0], { x: 364, y: 376, owner: 'A', tag: 'AP3X', power: 22_000_000, level: 55, goneAt: NOW + 0.5 * HOUR });
    assert.equal(found.total, 4);
    assert.equal(found.kid, 88);
    assert.equal(found.known, true);
    assert.equal(found.serverMs, NOW);
    assert.equal(found.fairGameMs, FAIR_GAME_MS);
    assert.equal(found.scanAt, NOW - 300_000);
    assert.deepEqual(found.bounds, { min: 1, max: 1000 });
});

test('thieves that go at the same moment are ordered by owner, and a row that is not a thief is left out', () => {
    const found = findThieves(mapOf([row('Zed', 1), row('Abe', 1), null, [1, 2], [1, 2, 3, 'x', 5, 'Bad', 'T', 7], row('Odd', 2, 12_345)]), NOW);
    assert.deepEqual(found.thieves.map((t) => t.owner), ['Abe', 'Zed', 'Odd']);
    assert.equal(found.thieves[2].level, null);
});

test('a server the tracker has no players of is not known; data that is no map is null', () => {
    assert.equal(findThieves(mapOf([], { cities: [] }), NOW).known, false);
    for (const bad of [null, 'x', {}, { cities: [] }, { thieves: [] }, { cities: [], thieves: 5 }]) assert.equal(findThieves(bad, NOW), null);
});

test("the map's own clock decides what is gone, ours only where it has none", () => {
    const map = mapOf([row('A', 1)], { server_ms: undefined });
    assert.equal(findThieves(map, NOW).thieves.length, 1);
    assert.equal(findThieves(map, NOW + 2 * HOUR).thieves.length, 0);
    assert.equal(findThieves(mapOf([row('A', 1)]), NOW + 2 * HOUR).thieves.length, 1);
});
