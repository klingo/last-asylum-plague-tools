/** The Blazing Furnace's next-upgrade arithmetic: what is missing, how long it takes and when. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BONUS_ORE_PER_HOUR, MAX_FURNACE_LEVEL, MAX_MINE_LEVEL, MINE_COUNT, UPGRADE_ORE, furnaceEta, orePerHour, parseAmount, parseFurnaceLevel, parseMines, parsePercent, parseSaved, reducedCost, stepPercent, upgradeOre } from '../../public/furnace/calc.js';

test('every mine level gives 720 Iron Ore per hour, an inactive mine (0) none', () => {
    assert.equal(orePerHour([0, 0, 0, 0, 0]), 0);
    assert.equal(orePerHour([1, 0, 0, 0, 0]), 720);
    assert.equal(orePerHour([30, 25, 12, 1, 0]), 68 * 720);
    assert.equal(orePerHour(Array(MINE_COUNT).fill(MAX_MINE_LEVEL)), 108_000);
    assert.equal(orePerHour([0, 0, 0, 0, 0], true), BONUS_ORE_PER_HOUR); // the extra production alone
    assert.equal(orePerHour([30, 0, 0, 0, 0], true), 21_600 + 1_400);
    assert.equal(orePerHour([30, 0, 0, 0, 0], false), 21_600);
});

test('the saved mine levels come back as stored, anything else is five inactive mines', () => {
    assert.deepEqual(parseMines('[30,25,12,1,0]'), [30, 25, 12, 1, 0]);
    const none = [0, 0, 0, 0, 0];
    for (const bad of [null, '', 'x', '[', '5', '{}', '[1,2,3,4]', '[1,2,3,4,5,6]', '[31,0,0,0,0]', '[-1,0,0,0,0]', '[1.5,0,0,0,0]', '["5",0,0,0,0]', '[null,0,0,0,0]']) {
        assert.deepEqual(parseMines(bad), none, String(bad));
    }
});

test('the upgrade table has an upgrade for every Furnace level but the highest, growing with the level', () => {
    assert.equal(UPGRADE_ORE.length, MAX_FURNACE_LEVEL - 1);
    assert.deepEqual([upgradeOre(1), upgradeOre(13), upgradeOre(29)], [11_200, 584_000, 4_300_000]);
    assert.ok(UPGRADE_ORE.every((ore, i) => i === 0 || ore > UPGRADE_ORE[i - 1]));
    assert.equal(Math.round(UPGRADE_ORE.reduce((sum, ore) => sum + ore, 0) / 1e5) / 10, 31.3); // the site's total of the whole way
    for (const level of [MAX_FURNACE_LEVEL, 0, MAX_FURNACE_LEVEL + 1, -1, 1.5]) assert.equal(upgradeOre(level), null, String(level));
});

test('a cost reduction is a percentage below 100 with one decimal at most, nothing typed is none', () => {
    assert.deepEqual(['12.5', '12,5', ' 12.5% ', '12.5 %', '5', '0', '0.0', '99.9', '', '  '].map(parsePercent), [12.5, 12.5, 12.5, 12.5, 5, 0, 0, 99.9, 0, 0]);
    assert.deepEqual(['100', '12.55', '-1', '.5', '5.', 'abc', '1e1', '12%%', '123'].map(parsePercent), [null, null, null, null, null, null, null, null, null]);
});

test('the arrow keys move a reduction by half a percent, within 0 to 99.9', () => {
    assert.deepEqual([stepPercent(0, 1), stepPercent(12.3, 1), stepPercent(12.5, -1), stepPercent(0.3, -1), stepPercent(0, -1), stepPercent(99.5, 1), stepPercent(99.9, 1)], [0.5, 12.8, 12, 0, 0, 99.9, 99.9]);
});

test('the reduced cost is rounded up to a whole Iron Ore', () => {
    assert.equal(reducedCost(584_000, 0), 584_000);
    assert.equal(reducedCost(584_000, 12.5), 511_000);
    assert.equal(reducedCost(100_000, 0.3), 99_700); // no float noise: 100000 * 0.997 is exact here
    assert.equal(reducedCost(11_200, 33.3), 7_471); // 7470.4 up
    assert.equal(reducedCost(0, 50), 0);
});

test('the saved Furnace level comes back as stored, anything else is level 1', () => {
    assert.deepEqual(['1', '17', '30'].map(parseFurnaceLevel), [1, 17, 30]);
    assert.deepEqual([null, '', 'x', '0', '31', '-3', '2.5'].map(parseFurnaceLevel), [1, 1, 1, 1, 1, 1, 1]);
});

test('the missing ore, the time to get it (rounded up to a second) and the moment it is there', () => {
    assert.deepEqual(furnaceEta({ have: 12_000, need: 50_000, perHour: 1_500, now: 1_000_000 }), {
        missing: 38_000,
        seconds: 91_200,
        readyAt: 1_000_000 + 91_200_000,
    });
    assert.equal(furnaceEta({ have: 0, need: 1, perHour: 7, now: 0 }).seconds, 515); // 3600 / 7 = 514.28...
});

test('enough ore already needs no time, whatever the production', () => {
    assert.deepEqual(furnaceEta({ have: 50_000, need: 50_000, perHour: 0, now: 5 }), { missing: 0, seconds: 0, readyAt: 5 });
    assert.deepEqual(furnaceEta({ have: 60_000, need: 50_000, perHour: 10, now: 5 }), { missing: 0, seconds: 0, readyAt: 5 });
});

test('with something missing and no production it never happens', () => {
    assert.deepEqual(furnaceEta({ have: 1, need: 2, perHour: 0, now: 5 }), { missing: 1, seconds: null, readyAt: null });
});

test('an amount may be short: k and m, with a point or comma as the decimal point', () => {
    assert.deepEqual(['82.5k', '82,5K', ' 1.2m ', '5 k', '12k', '0.0004k', '1.1k'].map(parseAmount), [82_500, 82_500, 1_200_000, 5_000, 12_000, 0, 1_100]);
    assert.deepEqual(['k', '.5k', '1.k', '1k2', '-1k', '1kk', '1b'].map(parseAmount), [null, null, null, null, null, null, null]);
});

test('an amount may carry thousands separators, nothing else', () => {
    assert.deepEqual(["20'000", '20 000', '20,000', '20.000', ' 20000 ', '0'].map(parseAmount), [20_000, 20_000, 20_000, 20_000, 20_000, 0]);
    assert.deepEqual(['', 'abc', '-5', '1e3', '12x'].map(parseAmount), [null, null, null, null, null]);
});

test('the saved calculation comes back as it was stored, anything else is nothing', () => {
    const saved = { have: 12_000, need: 511_000, base: 584_000, reduction: 12.5, level: 13, perHour: 10_800, at: 1_766_000_000_000 };
    assert.deepEqual(parseSaved(JSON.stringify(saved)), saved);
    assert.deepEqual(parseSaved(JSON.stringify({ ...saved, extra: 1 })), saved);
    for (const bad of [null, '', 'x', '{', 'null', '5', '[]', '{}', JSON.stringify({ ...saved, have: -1 }), JSON.stringify({ ...saved, need: 1.5 }), JSON.stringify({ ...saved, perHour: '5' }), JSON.stringify({ ...saved, at: null }), JSON.stringify({ ...saved, base: undefined }), JSON.stringify({ ...saved, reduction: 100 }), JSON.stringify({ ...saved, reduction: -1 }), JSON.stringify({ ...saved, level: 30 }), JSON.stringify({ ...saved, level: 0 }), JSON.stringify({ have: 1, need: 2, perHour: 3, at: 4 })]) {
        assert.equal(parseSaved(bad), null, String(bad));
    }
});
