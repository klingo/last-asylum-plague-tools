import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAIR_GAME_MS, LEVELS, NO_ALLIANCE_RESERVED_MS, REVEAL_DELAY_MS, findThieves, levelOfPower, withFairAt, withIds, withholdRecent } from '../../src/tools/thieves/thieves.js';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const seconds = (ms) => ms / 1000;

/** A thief of the map's `thieves` list, in the shape the docs' field names suggest (not yet seen with data: see src/tools/caravans/map.js). */
const row = (owner, goneInHours, power = 31_500_000, tag = 'AP3X', level = levelOfPower(power)) => ({
    x: 364,
    y: 376,
    level,
    power,
    leaves_at: seconds(NOW + goneInHours * HOUR),
    protected_until: seconds(NOW + (goneInHours - 3) * HOUR),
    found_by: { name: owner, alliance_tag: tag },
});
const mapOf = (thieves, extra = {}) => ({ server: 88, scanned_at: seconds(NOW) - 300, age_sec: 300, bounds: { min: 1, max: 1000 }, thieves, ...extra });

test("the level of a power is the tracker's table: levels 5 to 100 in steps of 5", () => {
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
    assert.equal(found.serverMs, NOW);
    assert.equal(found.scanAt, NOW - 300_000);
    assert.deepEqual(found.bounds, { min: 1, max: 1000 });
});

test("the API's own level is used, the table only where a row has none", () => {
    const found = findThieves(mapOf([row('Own', 1, 31_500_000, 'T', 77), row('Table', 2, 31_500_000, 'T', undefined), row('None', 3, 12_345, 'T', null)]), NOW);
    assert.deepEqual(found.thieves.map((t) => [t.owner, t.level]), [['Own', 77], ['Table', 75], ['None', null]]);
});

test('the finder is a plain name, or an object with the name and the alliance tag', () => {
    const plain = { ...row('x', 1), found_by: 'Plain', found_by_tag: 'ABC' };
    const bare = { ...row('x', 2), found_by: null };
    assert.deepEqual(findThieves(mapOf([plain, bare]), NOW).thieves.map((t) => [t.owner, t.tag]), [['Plain', 'ABC'], ['', '']]);
});

test('thieves that go at the same moment are ordered by owner, and a row that is not a thief is left out', () => {
    const found = findThieves(mapOf([row('Zed', 1), row('Abe', 1), null, 'x', [], { x: 1 }, { ...row('Bad', 1), leaves_at: 'soon' }, row('Odd', 2, 12_345)]), NOW);
    assert.deepEqual(found.thieves.map((t) => t.owner), ['Abe', 'Zed', 'Odd']);
    assert.equal(found.thieves[2].level, null);
});

test('a list with rows that none can be read from is a changed format, an empty list is not; data that is no map is null', () => {
    assert.equal(findThieves(mapOf([{ camp: 1 }, { camp: 2 }]), NOW), null);
    assert.deepEqual(findThieves(mapOf([]), NOW).thieves, []);
    for (const bad of [null, 'x', {}, { cities: [] }, { thieves: 5 }]) assert.equal(findThieves(bad, NOW), null);
});

test("the tracker's clock (scanned_at + age_sec) decides what is gone, ours only where it has none", () => {
    const map = mapOf([row('A', 1)], { scanned_at: undefined, age_sec: undefined });
    assert.equal(findThieves(map, NOW).thieves.length, 1);
    assert.equal(findThieves(map, NOW + 2 * HOUR).thieves.length, 0);
    assert.equal(findThieves(mapOf([row('A', 1)]), NOW + 2 * HOUR).thieves.length, 1); // the map has its own clock
    assert.equal(findThieves(mapOf([row('A', 1)], { age_sec: 2 * 3600 + 300 }), NOW).thieves.length, 0); // older than it looks: gone by its clock
});

test('withIds: an id from the time a thief goes and its power, numbered where two share both, never from its place', () => {
    const one = { x: 1, y: 2, power: 5, goneAt: 100 };
    assert.deepEqual(withIds([one, { ...one, x: 9 }, { ...one, power: 6 }]).map((t) => t.id), ['100:5:0', '100:5:1', '100:6:0']);
});

test('withholdRecent: place, owner and tag are left out until a thief has been fair game for the delay', () => {
    assert.equal(REVEAL_DELAY_MS, 15 * 60_000);
    const thief = (fairForMs) => ({ id: 'i', x: 1, y: 2, owner: 'A', tag: 'T', level: 75, power: 5, goneAt: NOW + FAIR_GAME_MS - fairForMs, fairAt: NOW - fairForMs });
    const hidden = { id: 'i', level: 75, power: 5, goneAt: thief(0).goneAt, fairAt: NOW, hidden: true };
    assert.deepEqual(withholdRecent([thief(0)], NOW), [hidden]); // just turned fair game
    assert.equal(withholdRecent([thief(-HOUR / 2)], NOW)[0].hidden, true); // still reserved
    assert.equal(withholdRecent([thief(REVEAL_DELAY_MS - 1)], NOW)[0].hidden, true);
    assert.deepEqual(withholdRecent([thief(REVEAL_DELAY_MS)], NOW), [thief(REVEAL_DELAY_MS)]);
});

test('withFairAt: fair game after an hour of the four, after five minutes where the owner has no alliance', () => {
    assert.equal(NO_ALLIANCE_RESERVED_MS, 5 * 60_000);
    const born = NOW; // both appear now and are gone four hours later
    const [allied, alone] = withFairAt([{ tag: 'T', goneAt: born + 4 * HOUR }, { tag: '', goneAt: born + 4 * HOUR }]);
    assert.equal(allied.fairAt, born + HOUR);
    assert.equal(alone.fairAt, born + NO_ALLIANCE_RESERVED_MS);
});
