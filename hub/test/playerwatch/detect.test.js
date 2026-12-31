import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectChanges, findWatched, gatherKey, gatherOf, kindOfResource, newGathers, readingOfPlayer, readingOfProfile } from '../../src/tools/playerwatch/detect.js';

const reading = (extra = {}) => ({ nick: 'Anna', tag: 'STBF', x: 500, y: 400, kid: 127, power: 100, shielded: true, scanAt: 1000, ...extra });
const none = { alert: false, moved: null, renamed: null, alliance: null };

test('the first sighting: an open player alerts, a shielded one is silent; nothing else can be compared yet', () => {
    assert.deepEqual(detectChanges(undefined, reading({ shielded: false })), { entry: reading({ shielded: false }), ...none, alert: true });
    assert.deepEqual(detectChanges(undefined, reading()), { entry: reading(), ...none });
});

test('a dropped shield alerts (with the move folded in); an open player who stays open, and one who shields again, do not', () => {
    const open = reading({ shielded: false, x: 501, scanAt: 2000 });
    assert.deepEqual(detectChanges(reading(), open), { entry: open, ...none, alert: true });
    assert.deepEqual(detectChanges(open, { ...open, scanAt: 3000 }), { entry: { ...open, scanAt: 3000 }, ...none });
    assert.equal(detectChanges(open, reading({ scanAt: 3000 })).alert, false);
});

test('a move, shielded or not, in the place or the kingdom, says where from', () => {
    assert.deepEqual(detectChanges(reading(), reading({ x: 510, scanAt: 2000 })).moved, { x: 500, y: 400, kid: 127 });
    assert.deepEqual(detectChanges(reading({ shielded: false }), reading({ shielded: false, y: 1, scanAt: 2000 })).moved, { x: 500, y: 400, kid: 127 });
    assert.deepEqual(detectChanges(reading(), reading({ kid: 128, scanAt: 2000 })).moved, { x: 500, y: 400, kid: 127 });
    assert.equal(detectChanges(reading(), reading({ kid: null, scanAt: 2000 })).moved, null); // an unknown kingdom isn't a move
    assert.equal(detectChanges(reading(), reading({ scanAt: 2000 })).moved, null);
});

test('a rename and an alliance change (also to or from none) are found, whatever else stays', () => {
    assert.deepEqual(detectChanges(reading(), reading({ nick: 'Anya', scanAt: 2000 })).renamed, { from: 'Anna' });
    assert.deepEqual(detectChanges(reading(), reading({ tag: '', scanAt: 2000 })).alliance, { from: 'STBF' });
    assert.deepEqual(detectChanges(reading({ tag: '' }), reading({ tag: 'NEW1', scanAt: 2000 })).alliance, { from: '' });
    assert.deepEqual(detectChanges(reading(), reading({ tag: 'NEW1', scanAt: 2000 })).alliance, { from: 'STBF' });
    assert.equal(detectChanges(reading(), reading({ scanAt: 2000 })).renamed, null);
    // a reading without a name keeps the one before
    assert.equal(detectChanges(reading(), reading({ nick: '', scanAt: 2000 })).entry.nick, 'Anna');
});

test('a reading older than the one stored (a profile behind the map) changes nothing', () => {
    const prev = reading({ scanAt: 5000 });
    assert.deepEqual(detectChanges(prev, reading({ shielded: false, x: 1, nick: 'Old', scanAt: 4000 })), { entry: prev, ...none });
    assert.equal(detectChanges(prev, reading({ shielded: false, scanAt: null })).alert, true); // no scan time: taken as it is
});

test('findWatched keeps only the watched players of the map, with its clock and edges; nothing without uids or cities', () => {
    const city = (id, extra = {}) => ({ player_id: id, name: `P${id}`, x: 5, y: 6, level: 30, power: 10, kills: 0, alliance_id: 1, alliance_tag: 'AB', home_server: 127, shielded: true, permanent_shield: false, skin_id: null, ...extra });
    const map = { server: 127, scanned_at: 1000, age_sec: 30, bounds: { min: 1, max: 1000 }, cities: [city(1), city(2, { alliance_tag: null, shielded: false }), city(3)] };
    const view = findWatched(map, 5, ['2', 3, '9']);
    assert.deepEqual([view.kid, view.scanAt, view.serverMs, view.total, view.bounds], [127, 1_000_000, 1_030_000, 3, { min: 1, max: 1000 }]);
    assert.deepEqual(view.players.map((p) => [p.id, p.tag, p.shielded]), [['2', '', false], ['3', 'AB', true]]);
    assert.deepEqual(readingOfPlayer(view.players[0], view), { nick: 'P2', tag: '', x: 5, y: 6, kid: 127, power: 10, shielded: false, scanAt: 1_000_000 });
    assert.equal(findWatched(map, 5, []), null);
    assert.equal(findWatched({ server: 127 }, 5, ['1']), null);
    assert.equal(findWatched(null, 5, ['1']), null);
});

test('a profile as a reading: shielding is a number, the place is there; else it tells nothing', () => {
    const profile = { uid: 1, nick: 'Eve', shielding: 1, x: 3, y: 4, sid: 128, union_abbr: 'XY', power: 7, map_updated_at: 1234.5 };
    assert.deepEqual(readingOfProfile(profile), { nick: 'Eve', tag: 'XY', x: 3, y: 4, kid: 128, power: 7, shielded: true, scanAt: 1_234_500 });
    assert.equal(readingOfProfile({ ...profile, shielding: 0 }).shielded, false);
    assert.equal(readingOfProfile({ ...profile, union_abbr: undefined }).tag, '');
    assert.equal(readingOfProfile({ ...profile, shielding: undefined }), null);
    assert.equal(readingOfProfile({ ...profile, x: null }), null);
    assert.equal(readingOfProfile(null), null);
});

// ---- gatherings ---------------------------------------------------------------------------------------------------

/** A `resources` row as the tracker answers it (a field with its gatherer, the live shape of `MapResource`). */
const field = (uid, extra = {}) => ({
    x: 621,
    y: 441,
    resource_id: 310,
    type: 'iron',
    level: 10,
    capacity: null,
    amount: 1_080_000,
    gatherer: uid === null ? null : { player_id: uid, name: 'Anna' },
    gather_per_hour: 135_000,
    gather_started_at: 1_000_000,
    ...extra,
});

test('the kind of a field comes from the game\'s resource id first, then from the tracker\'s type', () => {
    // the tracker's food, wood and iron are the Farm, the Lumberyard and the Herb Garden: grain, timber and herb (ids from the game's ResourceInfo table)
    assert.deepEqual([kindOfResource(105, 'food'), kindOfResource(206, 'wood'), kindOfResource(310, 'iron'), kindOfResource(2209, 'iron'), kindOfResource(1107, 'food')], ['grain', 'timber', 'herb', 'herb', 'grain']);
    assert.deepEqual([501, 1307, 2310, 3301, 15030].map((id) => kindOfResource(id, 'whatever')), Array(5).fill('diamond'));
    assert.equal(kindOfResource(null, 'diamond'), 'diamond'); // the type alone, as a guess
    assert.deepEqual([kindOfResource(9999, 'ore'), kindOfResource(null, undefined), kindOfResource(310, 'IRON')], [null, null, 'herb']);
});

test('a row with a gatherer is a gathering that ends at the start plus amount over rate; an odd row is left out, never an error', () => {
    // 1'080'000 at 135'000 an hour: 8 hours after the start
    assert.deepEqual(gatherOf(field(7)), { uid: '7', kind: 'herb', type: 'iron', resourceId: 310, level: 10, x: 621, y: 441, amount: 1_080_000, perHour: 135_000, startedAt: 1_000_000_000, endsAt: 1_000_000_000 + 8 * 3_600_000 });
    assert.equal(gatherOf(field(null)), null); // nobody gathers
    for (const odd of [null, undefined, 'x', { gatherer: 'x' }, field(7, { x: 'a' }), { ...field(7), gatherer: {} }]) assert.equal(gatherOf(odd), null, JSON.stringify(odd));
    // what is missing leaves the end unknown, never a wrong one
    for (const extra of [{ gather_per_hour: 0 }, { amount: 0 }, { amount: null }, { gather_started_at: null }, { gather_per_hour: 'fast' }]) assert.equal(gatherOf(field(7, extra)).endsAt, null, JSON.stringify(extra));
    assert.equal(gatherOf(field(7, { level: undefined, resource_id: undefined })).level, null);
});

test('a map view keeps the gatherings of the watched players only; a map without a resources list says nothing (null), not "none"', () => {
    const map = (resources) => ({ server: 127, scanned_at: 1000, age_sec: 60, bounds: { min: 1, max: 1000 }, cities: [{ player_id: 7, name: 'Anna', x: 5, y: 6, power: 100, home_server: 127, shielded: true, alliance_tag: 'STBF' }], ...(resources ? { resources } : {}) });
    const view = findWatched(map([field(7), field(8, { x: 1 }), field(null, { x: 2 }), field(7, { x: 3, type: 'food', resource_id: 105 }), { x: 4, gatherer: 'odd' }]), 0, ['7']);
    assert.deepEqual(view.gathers.map((g) => [g.uid, g.x, g.kind]), [['7', 621, 'herb'], ['7', 3, 'grain']]);
    assert.deepEqual(findWatched(map([]), 0, ['7']).gathers, []);
    assert.equal(findWatched(map(null), 0, ['7']).gathers, null);
    assert.equal(findWatched(map([field(7)]), 0, []), null); // nobody watched: no view
});

test('a gathering is new when its player, field and start are not among the last ones; the first look finds everything new', () => {
    const [a, b] = [gatherOf(field(7)), gatherOf(field(7, { x: 5, y: 5 }))];
    assert.deepEqual(newGathers(undefined, [a, b]), [a, b]);
    assert.deepEqual(newGathers([a], [a, b]), [b]);
    assert.deepEqual(newGathers([a, b], [a]), []); // one that ended is not news
    assert.deepEqual(newGathers([a], [gatherOf(field(7, { gather_started_at: 2_000_000 }))]).length, 1); // the same field gathered again later is a new gathering
    assert.deepEqual(newGathers([a], [{ ...a, amount: 5, perHour: 9, endsAt: 1 }]), []); // what the estimate does is not a new gathering
    assert.notEqual(gatherKey(a), gatherKey(b));
});
