import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_BOUNDS, mapBounds } from '../../src/tools/caravans/bounds.js';

test('the bounds of the tracker are used: the playable squares are min to max - 1, max is the border', () => {
    assert.deepEqual(mapBounds({ bounds: { min: 1, max: 1000 } }), { min: 1, max: 1000 });
    assert.deepEqual(mapBounds({ bounds: { min: 1, max: 600 } }), { min: 1, max: 600 });
});

test('a map without usable bounds gets the default (1 and 1000), not an error', () => {
    assert.deepEqual({ ...DEFAULT_BOUNDS }, { min: 1, max: 1000 });
    const bad = [null, undefined, {}, { bounds: null }, { bounds: {} }, { bounds: { min: 1 } }, { bounds: { min: '1', max: '1000' } }, { bounds: { min: 1.5, max: 1000 } }, { bounds: { min: -1, max: 1000 } }, { bounds: { min: 5, max: 5 } }, { bounds: { min: 5, max: 6 } }, { bounds: { min: 1, max: 1e9 } }, { bounds: { min: NaN, max: 1000 } }];
    for (const map of bad) assert.deepEqual(mapBounds(map), { min: 1, max: 1000 }, JSON.stringify(map));
});

test('the default is a copy: changing an answer does not change it', () => {
    mapBounds({}).max = 5;
    assert.equal(DEFAULT_BOUNDS.max, 1000);
});
