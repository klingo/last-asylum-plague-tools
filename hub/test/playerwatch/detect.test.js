import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectChanges, findWatched, readingOfPlayer, readingOfProfile } from '../../src/tools/playerwatch/detect.js';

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
