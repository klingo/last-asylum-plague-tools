/** What the Blazing Furnace page keeps in localStorage: defaults, validation and the round trip. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEYS, loadState, saveState } from '../../public/furnace/store.js';

const NOW = Date.UTC(2026, 11, 23, 12);

/** A stand-in for localStorage. */
function storage(entries = {}) {
    const data = new Map(Object.entries(entries));
    return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: (key) => data.delete(key), data };
}

const state = {
    mines: [30, 25, 20, 10, 0],
    reduction: 12.5,
    level: 17,
    ore: 82_500,
    coal: 1_200_000,
    coalRate: 4_000,
    workshop: true,
    ironWorkshop: true,
    pass: true,
    skin: false,
    exchange: true,
    amountsAt: NOW - 3_600_000,
};

test('nothing saved gives the defaults, with the amounts counted from now', () => {
    assert.deepEqual(loadState(storage(), NOW), {
        mines: [0, 0, 0, 0, 0],
        reduction: 0,
        level: 1,
        ore: 0,
        coal: 0,
        coalRate: 0,
        workshop: false,
        ironWorkshop: false,
        pass: false,
        skin: false,
        exchange: false,
        amountsAt: NOW,
    });
});

test('what is saved comes back as it was', () => {
    const saved = storage();
    saveState(saved, state);
    assert.deepEqual(loadState(saved, NOW), state);
});

test('every entry is a key of its own, and the keys of the page before this one still work', () => {
    const saved = storage();
    saveState(saved, state);
    assert.deepEqual([...saved.data.keys()].sort(), Object.values(KEYS).sort());
    assert.equal(saved.data.get('furnace_coal'), '1200000');
    assert.equal(saved.data.get('furnace_reduction'), '12.5');
    assert.equal(saved.data.get('furnace_pass'), '1');
    assert.equal(saved.data.get('furnace_skin'), '0');
});

test('a damaged entry falls back to its default and leaves the others alone', () => {
    const saved = storage();
    saveState(saved, state);
    for (const [key, bad] of [[KEYS.mines, '[1,2]'], [KEYS.ore, 'lots'], [KEYS.coal, '-5'], [KEYS.coalRate, ''], [KEYS.reduction, '150'], [KEYS.level, '99'], [KEYS.amountsAt, 'x']]) saved.setItem(key, bad);
    assert.deepEqual(loadState(saved, NOW), { ...state, mines: [0, 0, 0, 0, 0], ore: 0, coal: 0, coalRate: 0, reduction: 0, level: 1, amountsAt: NOW });
});

test('the moment of the amounts is never in the future', () => {
    const saved = storage({ [KEYS.amountsAt]: String(NOW + 86_400_000) });
    assert.equal(loadState(saved, NOW).amountsAt, NOW);
});

test('the snapshot of the old Calculate button and the extra production switch are dropped', () => {
    const saved = storage({ furnace_last: '{"have":5}', furnace_bonus: '1' });
    loadState(saved, NOW);
    assert.equal(saved.getItem('furnace_last'), null);
    assert.equal(saved.getItem('furnace_bonus'), null);
});
