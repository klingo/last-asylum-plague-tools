import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALLIANCES, allianceByTag } from '../../public/territory/alliances.js';
import { TILES, isTakeable } from '../../public/territory/grid.js';
import { ownersOf } from '../../public/territory/plan.js';
import { TARGETS, mismatches, targetsOf } from '../../public/territory/targets.js';

const SOIM = allianceByTag('SOIM').id;
const FLOK = allianceByTag('FLOK').id;
const NSK = allianceByTag('NSK').id;

test('the final plan gives 100 tiles of the map that can be taken, ten to each of ten listed alliances', () => {
    assert.equal(Object.keys(TARGETS).length, 100);
    for (const id of Object.keys(TARGETS)) assert.ok(TILES.some((tile) => tile.id === id && isTakeable(tile)), id);
    const counts = new Map();
    for (const aid of Object.values(TARGETS)) counts.set(aid, (counts.get(aid) ?? 0) + 1);
    assert.equal(counts.size, 10);
    for (const [aid, n] of counts) assert.ok(ALLIANCES.some((alliance) => alliance.id === aid) && n === 10, String(aid));
});

test('our alliance\'s final tiles are the ten the stars always marked', () => {
    assert.deepEqual([...targetsOf(SOIM)].sort(), ['587:262', '587:500', '662:337', '662:412', '737:337', '737:412', '737:500', '737:587', '812:262', '812:412']);
    assert.equal(targetsOf(null).size, 0);
    assert.equal(targetsOf(123).size, 0);
});

test('a tile a wrong alliance holds is a mismatch; the right holder, a tile nobody holds and a tile with no target are not', () => {
    const owners = ownersOf([], { '737:587': SOIM, '587:500': FLOK, '262:812': FLOK, '962:962': NSK }); // 737:587 is SOIM's, 587:500 SOIM's but FLOK holds it, 262:812 FLOK's, 962:962 has no target
    assert.equal(TARGETS['962:962'], undefined);
    assert.deepEqual(mismatches(owners), [{ id: '587:500', aid: FLOK, tag: 'FLOK', target: SOIM }]);
    assert.deepEqual(mismatches({}), []); // nobody holds anything yet: nothing is wrong
});

test('mismatches come in the map\'s reading order, and an owner without an id is compared by its tag', () => {
    const owners = {
        '587:500': { aid: null, tag: 'SoIM', source: 'api' }, // SOIM's, no id: the tag is the target's
        '262:962': { aid: NSK, tag: 'NSK', source: 'api' }, // WINK's
        '737:587': { aid: null, tag: 'NSK', source: 'api' }, // SOIM's, held by NSK without an id
    };
    assert.deepEqual(mismatches(owners).map((row) => [row.id, row.tag, row.aid]), [['262:962', 'NSK', NSK], ['737:587', 'NSK', null]]); // the north first
});
