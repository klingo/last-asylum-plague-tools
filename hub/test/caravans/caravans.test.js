import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARAVAN_PLUNDERED, CARAVAN_QUALITY, MAX_KID, OVERDUE_REREAD_MS, REREAD_MIN_MS, TRAIN_KIND, TRAIN_PLUNDERED_LIMIT, findCaravans, parseKid, viewDueAt } from '../../src/tools/caravans/caravans.js';

const NOW = Date.parse('2026-12-05T17:50:50Z');
const minutes = (n) => (NOW + n * 60_000) / 1000; // Unix seconds, as the key API gives times

/** A caravan of the map's `caravans` list, in the shape the docs' field names suggest (not yet seen with data: see src/tools/caravans/map.js). */
const row = (name, { kind = 'caravan', quality = 'UR+', plundered = 0, tag = 'STBF', from = [104, 576], to = [855, 296], left = -6, arrives = 17 } = {}) => ({
    id: `id-${name}`,
    kind,
    quality_name: quality,
    times_plundered: plundered,
    owner: { player_id: `uid-${name}`, name, alliance_tag: tag },
    from: { x: from[0], y: from[1] },
    to: { x: to[0], y: to[1] },
    departed_at: minutes(left),
    arrives_at: minutes(arrives),
});

/** A map as the key API answers it (only what the finder reads). */
const mapOf = (caravans, extra = {}) => ({ server: 127, scanned_at: NOW / 1000 - 360, age_sec: 360, bounds: { min: 1, max: 1000 }, caravans, ...extra });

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
        row('Gold', { quality: 'UR' }),
        row('Arrived', { arrives: -2 }),
        row('Now', { arrives: 0 }),
        row('Middle', { arrives: 12 }),
    ]);
    const found = findCaravans(map, NOW);
    assert.deepEqual(found.caravans.map((c) => c.nick), ['Soon', 'Middle', 'Late']);
    assert.equal(found.total, 8);
    assert.deepEqual(found.bounds, { min: 1, max: 1000 });
    assert.equal(CARAVAN_QUALITY, 'UR+');
    assert.equal(CARAVAN_PLUNDERED, 0);
});

test('a Golden Train (kind 2) is listed apart, top quality only, until it was plundered twice; a regular caravan (kind 1) stays in the caravans', () => {
    const map = mapOf([
        row('Late', { kind: 2, arrives: 30 }),
        row('Soon', { kind: 2, arrives: 3 }),
        row('Once', { kind: 2, plundered: 1, arrives: 9 }),
        row('Twice', { kind: 2, plundered: 2 }),
        row('Lower', { kind: 2, quality: 'UR' }),
        row('Arrived', { kind: 2, arrives: -2 }),
        row('Text', { kind: '2', arrives: 20 }),
        row('Regular', { kind: 1, arrives: 5 }),
        row('RegularPlundered', { kind: 1, plundered: 1 }),
    ]);
    const found = findCaravans(map, NOW);
    assert.deepEqual(found.trains.map((c) => [c.nick, c.plundered]), [['Soon', 0], ['Once', 1], ['Text', 0], ['Late', 0]]);
    assert.deepEqual(found.caravans.map((c) => c.nick), ['Regular']); // a train is never one of the caravans, whatever its plunders
    assert.equal(found.total, 9);
    assert.deepEqual([TRAIN_KIND, TRAIN_PLUNDERED_LIMIT], [2, 2]);
    assert.deepEqual(Object.keys(found.caravans[0]).sort(), ['arrivesAt', 'departedAt', 'from', 'id', 'nick', 'tag', 'to', 'uid']);
    assert.deepEqual(Object.keys(found.trains[0]).sort(), ['arrivesAt', 'departedAt', 'from', 'id', 'nick', 'plundered', 'tag', 'to', 'uid']); // how often it was plundered is shown
    assert.deepEqual(findCaravans(mapOf([]), NOW).trains, []);
});

test('a caravan is described by its owner, route and times (in ms), and nothing about its quality', () => {
    const [caravan] = findCaravans(mapOf([row('Arrrr', { from: [104, 576], to: [855, 296], left: -6, arrives: 17 })]), NOW).caravans;
    assert.deepEqual(caravan, {
        id: 'id-Arrrr',
        uid: 'uid-Arrrr',
        nick: 'Arrrr',
        tag: 'STBF',
        from: { x: 104, y: 576 },
        to: { x: 855, y: 296 },
        departedAt: NOW - 360_000,
        arrivesAt: NOW + 17 * 60_000,
    });
});

test('the shapes that are plausible for a row are read too: a plain owner name, places as pairs, no id', () => {
    const plain = { quality_name: 'UR+', times_plundered: 0, owner: 'Plain', owner_tag: 'ABC', from: [1, 2], to: [3, 4], departed_at: minutes(-1), arrives_at: minutes(5) };
    const [caravan] = findCaravans(mapOf([plain]), NOW).caravans;
    assert.deepEqual([caravan.nick, caravan.tag, caravan.from, caravan.to], ['Plain', 'ABC', { x: 1, y: 2 }, { x: 3, y: 4 }]);
    assert.equal(caravan.id, `Plain:${NOW - 60_000}`); // made from who and when, so two caravans of one owner still differ
});

test("the tracker's clock (scanned_at + age_sec), not ours, tells what has arrived", () => {
    const map = mapOf([row('A', { arrives: 5 })], { scanned_at: minutes(0), age_sec: 600 });
    assert.deepEqual(findCaravans(map, NOW).caravans, []);
    assert.equal(findCaravans(map, NOW).serverMs, NOW + 600_000);
    // without a clock ours is used
    const noClock = mapOf([row('A', { arrives: 5 })], { scanned_at: undefined, age_sec: undefined });
    assert.equal(findCaravans(noClock, NOW).serverMs, NOW);
    assert.equal(findCaravans(noClock, NOW).caravans.length, 1);
});

test("the scan time is the tracker's last scan in milliseconds, null when it is not told", () => {
    assert.equal(findCaravans(mapOf([]), NOW).scanAt, NOW - 360_000);
    assert.equal(findCaravans(mapOf([], { scanned_at: undefined }), NOW).scanAt, null);
});

test('rows that are not caravans are skipped, a name or tag that is missing is empty', () => {
    const broken = [null, 'x', [], {}, row('NoTime', { arrives: 'soon' })];
    const bare = { quality_name: 'UR+', times_plundered: 0, owner: null, from: [1, 2], to: [3, 4], departed_at: minutes(-1), arrives_at: minutes(5) };
    const found = findCaravans(mapOf([...broken, bare]), NOW);
    assert.equal(found.total, 6);
    assert.deepEqual(found.caravans.map((c) => [c.nick, c.tag]), [['', '']]);
});

test('a list with rows that none can be read from is a changed format, an empty list is not', () => {
    assert.equal(findCaravans(mapOf([{ kind: 'caravan', positions: [] }, { odd: true }]), NOW), null);
    assert.deepEqual(findCaravans(mapOf([]), NOW).caravans, []);
});

test('what is not a map with a caravans list is null', () => {
    for (const bad of [null, undefined, 'text', 5, {}, { cities: [] }, { caravans: {} }]) assert.equal(findCaravans(bad, NOW), null);
});

test('a view is due when a newer map can exist: the scan plus five minutes by the map clock, never under the tracker reuse', () => {
    const view = (age, scanAt = 1_000_000) => ({ scanAt, serverMs: scanAt === null ? 0 : scanAt + age });
    const due = (age) => viewDueAt(view(age), 5_000);
    assert.equal(due(60_000) - 5_000, 240_000);
    assert.equal(due(0) - 5_000, 300_000);
    assert.equal(due(295_000) - 5_000, REREAD_MIN_MS); // 4:55 old: the tracker's 30 s, not 5 s
    assert.equal(due(299_000) - 5_000, REREAD_MIN_MS);
    assert.equal(due(300_000) - 5_000, OVERDUE_REREAD_MS); // already older: asked again every minute
    assert.equal(due(3_600_000) - 5_000, OVERDUE_REREAD_MS);
    assert.equal(viewDueAt(view(0, null), 5_000) - 5_000, 300_000); // no scan time: five minutes from the read
});
