import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARAVAN_PLUNDERED, CARAVAN_QUALITY, MAX_KID, findCaravans, parseKid } from '../../src/tools/caravans/caravans.js';

const NOW = Date.parse('2026-12-05T17:50:50Z');
const minutes = (n) => NOW + n * 60_000;

/** A caravan row of the map's `escorts`: id, ?, quality, plundered, owner id, name, tag, from x/y, to x/y, left, arrives, updated. */
const row = (name, { quality = 6, plundered = 0, tag = 'STBF', from = [104, 576], to = [855, 296], left = -6, arrives = 17 } = {}) => [
    `id-${name}`,
    1,
    quality,
    plundered,
    `uid-${name}`,
    name,
    tag,
    ...from,
    ...to,
    minutes(left),
    minutes(arrives),
    minutes(-1),
];

/** A map as the tracker answers it (only what the finder reads). */
const mapOf = (escorts, extra = {}) => ({
    kid: 127,
    cities: [[1, 'Anna', 5, 30, 0, 100, 100, 0, 1, 0, 0, 127]],
    escorts,
    server_ms: NOW,
    stats: { sid: 127, cities: 1, last_updated_at: NOW / 1000 - 360 },
    ...extra,
});

test('parseKid takes a whole server number of 1 to 9999 and nothing else', () => {
    assert.deepEqual(['127', ' 5 ', 127, '9999'].map(parseKid), [127, 5, 127, 9999]);
    for (const bad of ['', '0', '10000', '-1', '1.5', '12a', 'abc', '1e2', null, undefined, '１２７']) {
        assert.equal(parseKid(bad), null, String(bad));
    }
    assert.equal(MAX_KID, 9999);
});

test('findCaravans keeps the top quality with no plunder that is still on the way, soonest first', () => {
    const map = mapOf([
        row('Late', { arrives: 30 }),
        row('Soon', { arrives: 3 }),
        row('Plundered', { plundered: 1 }),
        row('Twice', { plundered: 2 }),
        row('Gold', { quality: 5 }),
        row('Arrived', { arrives: -2 }),
        row('Now', { arrives: 0 }),
        row('Middle', { arrives: 12 }),
    ]);
    const found = findCaravans(map, NOW);
    assert.deepEqual(found.caravans.map((c) => c.nick), ['Soon', 'Middle', 'Late']);
    assert.equal(found.total, 8);
    assert.deepEqual(found.bounds, { min: 1, max: 1000 }); // the map has none: the default
    assert.equal(found.quality, CARAVAN_QUALITY);
    assert.equal(found.plundered, CARAVAN_PLUNDERED);
    assert.equal(CARAVAN_QUALITY, 6);
    assert.equal(CARAVAN_PLUNDERED, 0);
});

test('a caravan is described by its owner, route and times, and nothing about its quality', () => {
    const [caravan] = findCaravans(mapOf([row('Arrrr', { from: [104, 576], to: [855, 296], left: -6, arrives: 17 })]), NOW).caravans;
    assert.deepEqual(caravan, {
        id: 'id-Arrrr',
        uid: 'uid-Arrrr',
        nick: 'Arrrr',
        tag: 'STBF',
        from: { x: 104, y: 576 },
        to: { x: 855, y: 296 },
        departedAt: minutes(-6),
        arrivesAt: minutes(17),
    });
});

test('the map\'s own clock, not ours, tells what has arrived', () => {
    const map = mapOf([row('A', { arrives: 5 })], { server_ms: minutes(10) });
    assert.deepEqual(findCaravans(map, NOW).caravans, []);
    assert.equal(findCaravans(map, NOW).serverMs, minutes(10));
    // without a server clock ours is used
    const noClock = mapOf([row('A', { arrives: 5 })], { server_ms: undefined });
    assert.equal(findCaravans(noClock, NOW).serverMs, NOW);
    assert.equal(findCaravans(noClock, NOW).caravans.length, 1);
});

test('the scan time is the tracker\'s last scan in milliseconds, null when it is not told', () => {
    assert.equal(findCaravans(mapOf([]), NOW).scanAt, NOW - 360_000);
    assert.equal(findCaravans(mapOf([], { stats: {} }), NOW).scanAt, null);
    assert.equal(findCaravans(mapOf([], { stats: undefined }), NOW).scanAt, null);
});

test('rows that are not caravans are skipped, a name or tag that is missing is empty', () => {
    const broken = [null, 'x', [], [1, 2, 3], row('NoTime', { arrives: 'soon' })];
    const bare = ['id', 1, 6, 0, 'uid', null, undefined, 1, 2, 3, 4, minutes(-1), minutes(5), minutes(0)];
    const found = findCaravans(mapOf([...broken, bare]), NOW);
    assert.equal(found.total, 6);
    assert.deepEqual(found.caravans.map((c) => [c.nick, c.tag]), [['', '']]);
});

test('a server the tracker has no players of is not known, and what is not a map is null', () => {
    assert.equal(findCaravans(mapOf([], { cities: [] }), NOW).known, false);
    assert.equal(findCaravans(mapOf([]), NOW).known, true);
    for (const bad of [null, undefined, 'text', 5, {}, { escorts: [] }, { cities: [] }, { escorts: {}, cities: [] }]) {
        assert.equal(findCaravans(bad, NOW), null);
    }
});
