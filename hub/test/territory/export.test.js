import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildExport, exportFileName } from '../../public/territory/export.js';

const SCAN = Date.UTC(2026, 11, 27, 8, 12, 9); // ms
const NOW = Date.UTC(2026, 11, 27, 8, 21, 40);
const UNTIL = NOW / 1000 + 3600;
const row = (id, extra = {}) => ({ id, tag: '', allianceName: null, protectedUntil: null, state: 'open', name: 'Village', ...extra });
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
    const tiles = [row('962:337', { tag: 'SOIM', allianceName: 'Sons of Iron', state: 'occupied' }), row('887:262')];
    const data = buildExport({ map: mapOf(tiles), handOwners: { '887:262': 'flok', '812:337': 'nsk', '962:337': 'FLOK' }, now: NOW });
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
});
