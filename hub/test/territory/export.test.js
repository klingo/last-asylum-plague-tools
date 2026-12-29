import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildExport, exportFileName } from '../../public/territory/export.js';

const SCAN = Date.UTC(2026, 11, 27, 8, 12, 9); // ms
const NOW = Date.UTC(2026, 11, 27, 8, 21, 40);
const UNTIL = NOW / 1000 + 3600;
const SOIM = 16_805_095;
const FLOK = 16_806_461;
const NSK = 16_805_816;
const row = (id, extra = {}) => ({ id, tag: '', allianceId: null, allianceName: null, protectedUntil: null, state: 'open', name: 'Village', ...extra });
const mapOf = (tiles) => ({ kid: 127, scanAt: SCAN, serverMs: NOW, tiles });
const find = (data, id) => data.territories.find((t) => t.id === id);

test('the export is the 168 cities and strongholds in reading order, no Royal City, with the header fields', () => {
    const data = buildExport({ map: mapOf([]), handOwners: {}, now: NOW });
    assert.equal(data.territories.length, 168);
    assert.equal(find(data, '500:500'), undefined);
    assert.deepEqual(data.territories[0], {
        id: '37:962',
        x: 37,
        y: 962,
        type: 'Stronghold',
        level: 1,
        bonus: null,
        required_res: 3000,
        name: null,
        state: null,
        owner: null,
        protected: false,
        protected_until: null,
        protected_until_iso: null,
    });
    assert.deepEqual(
        [data.format_version, data.server, data.map_updated_at, data.map_updated_at_iso, data.exported_at, data.exported_at_iso],
        [1, 127, SCAN / 1000, '2026-12-27T08:12:09Z', NOW / 1000, '2026-12-27T08:21:40Z'],
    );
});

test('a city has its bonus as type, percent and text, a stronghold its RES', () => {
    const data = buildExport({ map: mapOf([]), handOwners: {}, now: NOW });
    const cities = data.territories.filter((t) => t.type === 'City');
    const strongholds = data.territories.filter((t) => t.type === 'Stronghold');
    assert.deepEqual([cities.length, strongholds.length], [84, 84]);
    assert.ok(cities.every((t) => t.required_res === null && t.bonus.text === `${t.bonus.type} +${t.bonus.percent}%`));
    assert.ok(strongholds.every((t) => t.bonus === null && t.required_res > 0));
    assert.match(cities[0].bonus.text, /^[A-Za-z]+ \+\d+(\.\d+)?%$/);
});

test('the owner is the tracker holder with its name, a hand-made one without a name, or nobody', () => {
    const tiles = [row('962:337', { tag: 'SOIM', allianceId: SOIM, allianceName: 'Sons of Iron', state: 'occupied' }), row('887:262')];
    const data = buildExport({ map: mapOf(tiles), handOwners: { '887:262': FLOK, '812:337': NSK, '962:337': FLOK }, now: NOW });
    assert.deepEqual(find(data, '962:337').owner, { tag: 'SOIM', name: 'Sons of Iron', source: 'tracker' }); // the tracker wins over a hand-made owner
    assert.equal(find(data, '887:262').owner, null); // the tracker lists the tile with no holder: nobody, whatever was set by hand
    assert.deepEqual(find(data, '812:337').owner, { tag: 'NSK', name: null, source: 'manual' }); // no row for the tile: the hand-made owner stays
    assert.deepEqual([find(data, '962:337').state, find(data, '962:337').name], ['occupied', 'Village']);
});

test('protected is "the timer ends after the export", the raw time stays once it has passed, both in Unix seconds and ISO', () => {
    const tiles = [row('962:337', { protectedUntil: UNTIL }), row('887:262', { protectedUntil: NOW / 1000 }), row('812:337', { protectedUntil: NOW / 1000 - 1 })];
    const data = buildExport({ map: mapOf(tiles), handOwners: {}, now: NOW });
    const of = (id) => [find(data, id).protected, find(data, id).protected_until, find(data, id).protected_until_iso];
    assert.deepEqual(of('962:337'), [true, UNTIL, '2026-12-27T09:21:40Z']);
    assert.deepEqual(of('887:262'), [false, NOW / 1000, '2026-12-27T08:21:40Z']); // ends at that very second: over
    assert.deepEqual(of('812:337'), [false, NOW / 1000 - 1, '2026-12-27T08:21:39Z']);
});

test('before the map is loaded the export still has every tile, with no times of the map', () => {
    const data = buildExport({ map: null, handOwners: {}, now: NOW });
    assert.equal(data.territories.length, 168);
    assert.deepEqual([data.server, data.map_updated_at, data.map_updated_at_iso], [null, null, null]);
});

test('the file is named after the server and the UTC minute', () => {
    assert.equal(exportFileName(NOW, 127), 'territories-127-2026-12-27-0821.json');
    assert.equal(exportFileName(NOW, null), 'territories-unknown-2026-12-27-0821.json');
    assert.equal(exportFileName(NOW, 127, 1), 'territories-127-2026-12-27-0821.json');
    assert.equal(exportFileName(NOW, 127, 2), 'territories-127-2026-12-27-0821-v2.json');
});

test('version 1 is what it always was, hand-made owners now being alliance ids shown by their tag: no ids, no alliance list', () => {
    const tiles = [row('962:337', { tag: 'SOIM', allianceId: SOIM, allianceName: 'Sons of Iron', state: 'occupied' })];
    const data = buildExport({ map: { ...mapOf(tiles), royal: { tag: 'SOIM', allianceId: SOIM, allianceName: 'Sons of Iron' } }, handOwners: { '812:337': NSK }, now: NOW });
    assert.equal(data.format_version, 1);
    assert.deepEqual(Object.keys(data), ['format_version', 'server', 'map_updated_at', 'map_updated_at_iso', 'exported_at', 'exported_at_iso', 'territories']);
    assert.deepEqual(find(data, '962:337').owner, { tag: 'SOIM', name: 'Sons of Iron', source: 'tracker' });
    assert.deepEqual(find(data, '812:337').owner, { tag: 'NSK', name: null, source: 'manual' });
    assert.deepEqual(buildExport({ map: mapOf(tiles), handOwners: {}, now: NOW, version: 1 }), buildExport({ map: mapOf(tiles), handOwners: {}, now: NOW }));
});

test('version 2 is version 1 plus the alliances\' ids on the owners and the list of the alliances, before the territories', () => {
    const tiles = [
        row('962:337', { tag: 'SOIM', allianceId: SOIM, allianceName: 'Sons of Iron', state: 'occupied' }),
        row('887:337', { tag: 'SOIM', allianceId: SOIM, allianceName: 'Sons of Iron', state: 'occupied' }),
        row('887:262', { tag: 'WINK', allianceId: 16_806_738, allianceName: 'Wolves', state: 'occupied' }),
    ];
    const royal = { tag: 'FLOK', allianceId: FLOK, allianceName: 'The Flock' }; // holds no territory
    const data = buildExport({ map: { ...mapOf(tiles), royal }, handOwners: { '812:337': NSK, '812:262': 16_806_738 }, now: NOW, version: 2 });
    const v1 = buildExport({ map: { ...mapOf(tiles), royal }, handOwners: { '812:337': NSK, '812:262': 16_806_738 }, now: NOW });
    assert.equal(data.format_version, 2);
    assert.deepEqual(Object.keys(data), ['format_version', 'server', 'map_updated_at', 'map_updated_at_iso', 'exported_at', 'exported_at_iso', 'alliances', 'territories']);
    assert.deepEqual(find(data, '962:337').owner, { id: SOIM, tag: 'SOIM', name: 'Sons of Iron', source: 'tracker' });
    assert.deepEqual(find(data, '812:337').owner, { id: NSK, tag: 'NSK', name: null, source: 'manual' });
    assert.deepEqual(find(data, '812:262').owner, { id: 16_806_738, tag: 'WINK', name: null, source: 'manual' }); // the tracker's tag for the alliance
    assert.deepEqual(data.alliances, [
        { id: SOIM, tag: 'SOIM', name: 'Sons of Iron', cities: 1, strongholds: 1, royal_city: false },
        { id: 16_806_738, tag: 'WINK', name: 'Wolves', cities: 1, strongholds: 1, royal_city: false }, // a stronghold of the tracker's and a city held by hand
        { id: NSK, tag: 'NSK', name: null, cities: 0, strongholds: 1, royal_city: false }, // only held by hand: no name
        { id: FLOK, tag: 'FLOK', name: 'The Flock', cities: 0, strongholds: 0, royal_city: true }, // the Royal City's holder, with no territory
    ]);
    // everything else is version 1's
    assert.deepEqual(data.territories.map(({ owner, ...rest }) => rest), v1.territories.map(({ owner, ...rest }) => rest));
    const withoutId = ({ id, ...owner }) => owner;
    assert.deepEqual(data.territories.map((t) => t.owner && withoutId(t.owner)), v1.territories.map((t) => t.owner)); // the owners differ by their id only
});

test('version 2 before the map is loaded has no alliances but the hand-made ones, and the Royal City\'s holder is flagged where it holds territories too', () => {
    assert.deepEqual(buildExport({ map: null, handOwners: {}, now: NOW, version: 2 }).alliances, []);
    const tiles = [row('962:337', { tag: 'SOIM', allianceId: SOIM, allianceName: 'Sons of Iron' })];
    const data = buildExport({ map: { ...mapOf(tiles), royal: { tag: 'SOIM', allianceId: SOIM, allianceName: 'Sons of Iron' } }, handOwners: {}, now: NOW, version: 2 });
    assert.deepEqual(data.alliances, [{ id: SOIM, tag: 'SOIM', name: 'Sons of Iron', cities: 0, strongholds: 1, royal_city: true }]);
    const noIds = buildExport({ map: mapOf([row('962:337', { tag: 'SOIM' })]), handOwners: {}, now: NOW, version: 2 });
    assert.deepEqual([find(noIds, '962:337').owner.id, noIds.alliances.map((a) => [a.id, a.tag])], [null, [[null, 'SOIM']]]); // a row without an id has none
});
