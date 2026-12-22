/** The Furnace Upgrade's arithmetic: what is missing, how long it takes and when. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { furnaceEta, parseAmount, parseSaved } from '../../public/furnace/calc.js';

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
    const saved = { have: 12_000, need: 50_000, perHour: 1_500, at: 1_766_000_000_000 };
    assert.deepEqual(parseSaved(JSON.stringify(saved)), saved);
    assert.deepEqual(parseSaved(JSON.stringify({ ...saved, extra: 1 })), saved);
    for (const bad of [null, '', 'x', '{', 'null', '5', '[]', '{}', JSON.stringify({ ...saved, have: -1 }), JSON.stringify({ ...saved, need: 1.5 }), JSON.stringify({ ...saved, perHour: '5' }), JSON.stringify({ ...saved, at: null })]) {
        assert.equal(parseSaved(bad), null, String(bad));
    }
});
