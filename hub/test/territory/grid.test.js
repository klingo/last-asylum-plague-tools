import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALLIANCES, allianceById, allianceByTag, colorOf, isListed, tagKey } from '../../public/territory/alliances.js';
import { CITY_CRYSTALS, STRONGHOLD_INCOME, COORDS, DAILY_LIMIT, HELD_LIMIT, SIZE, TARGET_ZONE, TILES, isTakeable, neighbours, tileAt, tileAtCell, tileById } from '../../public/territory/grid.js';

test('the map is 13 by 13: 84 cities and 84 strongholds around the Royal City in the middle, as the community planner has it', () => {
    assert.equal(TILES.length, SIZE * SIZE);
    assert.deepEqual([TILES.filter((tile) => tile.kind === 'city').length, TILES.filter((tile) => tile.kind === 'stronghold').length, TILES.filter((tile) => tile.kind === 'royal').length], [84, 84, 1]);
    assert.deepEqual(COORDS, [37, 112, 187, 262, 337, 412, 500, 587, 662, 737, 812, 887, 962]);
    assert.deepEqual([HELD_LIMIT, DAILY_LIMIT], [{ city: 6, stronghold: 4 }, { city: 3, stronghold: 2 }]);
    const royal = tileById('500:500');
    assert.deepEqual([royal.kind, royal.level, isTakeable(royal)], ['royal', null, false]);
});

test('a tile is where the game puts it: north up, X across and Y up, the top left corner a stronghold', () => {
    assert.deepEqual([tileById('37:962').kind, tileById('37:962').r, tileById('37:962').c], ['stronghold', 0, 0]);
    assert.deepEqual([tileById('112:962').kind, tileById('962:37').kind, tileById('962:37').r, tileById('962:37').c], ['city', 'stronghold', 12, 12]);
    assert.equal(tileAtCell(0, 0), tileById('37:962'));
    assert.equal(tileAtCell(-1, 0), undefined);
    assert.equal(tileAtCell(0, 13), undefined);
});

test('the level is the ring: 1 on the edge up to 6 around the Royal City, and a stronghold needs the RES of its level', () => {
    assert.deepEqual([tileById('37:962').level, tileById('112:812').level, tileById('187:812').level, tileById('412:500').level, tileById('412:587').level], [1, 2, 3, 6, 6]);
    assert.deepEqual([1, 2, 3, 4, 5, 6].map((level) => TILES.find((tile) => tile.kind === 'stronghold' && tile.level === level).res), [3000, 6000, 8000, 9500, 10000, 10500]);
    assert.equal(TILES.filter((tile) => tile.kind === 'stronghold' && tile.level === 6).length, 4);
});

test("a city's buff: 5 % on levels 1 and 2, then 10, 15 and 20, and the four cities around the Royal City have their own (checked against the planner tile by tile)", () => {
    const buff = (id) => tileById(id).buff;
    assert.deepEqual([buff('112:962'), buff('262:962'), buff('187:887')], [{ type: 'Timber', bonus: 5 }, { type: 'Grain', bonus: 5 }, { type: 'Gathering', bonus: 5 }]);
    assert.deepEqual([buff('262:812'), buff('737:337'), buff('412:662')], [{ type: 'Grain', bonus: 10 }, { type: 'Herb', bonus: 15 }, { type: 'Herb', bonus: 20 }]);
    assert.deepEqual([buff('500:587'), buff('412:500'), buff('587:500'), buff('500:412')], [{ type: 'Healing', bonus: 10 }, { type: 'Construction', bonus: 20 }, { type: 'Training', bonus: 5 }, { type: 'Research', bonus: 20 }]);
    assert.equal(tileById('37:962').buff, undefined);
});

test('the neighbours of a tile are the eight around it, diagonals included, and fewer at the edge', () => {
    assert.deepEqual(neighbours(tileById('500:500')).map((tile) => tile.id).sort(), ['412:412', '412:500', '412:587', '500:412', '500:587', '587:412', '587:500', '587:587'].sort());
    assert.equal(neighbours(tileById('37:962')).length, 3);
    assert.equal(neighbours(tileById('112:962')).length, 5);
    assert.ok(neighbours(tileById('112:887')).some((tile) => tile.id === '37:962'), 'a diagonal');
});

test('a game coordinate lies on the nearest tile within half a step; farther off is no tile', () => {
    assert.equal(tileAt(37, 962), tileById('37:962'));
    assert.equal(tileAt(500, 500), tileById('500:500'));
    assert.equal(tileAt(60, 940), tileById('37:962'));
    assert.equal(tileAt(487, 513), tileById('500:500'));
    assert.equal(tileAt(456, 456), undefined); // halfway between 412 and 500
    assert.equal(tileAt(NaN, 500), undefined);
});

test('the alliances have the planner\'s colours, an alliance is its id (a tag matches without regard to case where there is none), and an unlisted one still gets a stable colour', () => {
    assert.deepEqual(ALLIANCES.map((alliance) => alliance.tag), ['FLOK', 'NSK', 'SOIM', 'STBF', 'VCS', 'BRO', 'VXTR', 'WINK', 'QQQ', 'PSY', 'БОЙ1', 'WJP2', 'BCK']);
    assert.equal(new Set(ALLIANCES.map((alliance) => alliance.id)).size, ALLIANCES.length); // every alliance its own id
    assert.ok(ALLIANCES.every((alliance) => Number.isInteger(alliance.id) && alliance.id > 0));
    assert.deepEqual([colorOf(null, 'бой1'), colorOf(null, 'WJP2'), colorOf(null, 'bck')], ['#c5a48c', '#86bcef', '#63e367']);
    assert.equal(new Set(ALLIANCES.map((alliance) => alliance.color)).size, ALLIANCES.length); // every alliance its own colour
    assert.equal(colorOf(null, 'SoIM'), '#f5ae50');
    assert.equal(colorOf(null, ' flok '), '#38a5f4');
    // the id decides: WLV renamed itself WINK and kept its colour (the tag the tracker gives is of no interest)
    assert.deepEqual([colorOf(16_806_738, 'WINK'), colorOf(16_806_738, 'WLV'), colorOf(16_806_738)], ['#e7a6d1', '#e7a6d1', '#e7a6d1']);
    assert.deepEqual([allianceById(16_806_738).tag, allianceByTag(' wink ').id, allianceById(1), allianceByTag('WLV')], ['WINK', 16_806_738, undefined, undefined]);
    assert.notEqual(colorOf(5, 'SOIM'), '#f5ae50'); // another alliance under a listed tag is not the listed one
    assert.equal(tagKey(' SoIM '), 'SOIM');
    assert.equal(tagKey(null), '');
    assert.deepEqual([isListed('soim'), isListed('XYZ'), isListed('')], [true, false, false]);
    assert.equal(colorOf(null, 'XYZ'), colorOf(null, 'xyz'));
    assert.match(colorOf(null, 'XYZ'), /^#[0-9a-f]{6}$/);
    assert.equal(colorOf(777, 'OLD'), colorOf(777, 'NEW')); // an unlisted alliance keeps its colour through a rename
    // an unknown alliance gets a colour of the pool, never a listed alliance's
    const unknown = new Set(Array.from({ length: 200 }, (_, i) => colorOf(1000 + i * 7)));
    assert.ok(['#a9d0c4', '#cfd3d9', '#e363bd', '#d2e0a3'].every((color) => unknown.has(color))); // the pool's newest colours are reachable
    assert.ok(ALLIANCES.every((alliance) => !unknown.has(alliance.color)));
});

test('the target zone is ten tiles of the map that can be taken', () => {
    assert.equal(TARGET_ZONE.size, 10);
    for (const id of TARGET_ZONE) assert.ok(tileById(id) && isTakeable(tileById(id)), id);
});

test('a city gives Fire Crystals by level and a stronghold Fire Crystals and Charcoal, as the game lists them; the Royal City gives none here', () => {
    assert.deepEqual(CITY_CRYSTALS, [350, 400, 450, 800, 900, 1000]);
    assert.deepEqual(STRONGHOLD_INCOME.map((i) => [i.crystals, i.charcoal]), [[100, 2736], [110, 2880], [120, 3024], [130, 3168], [140, 3312], [150, 3456]]);
    for (const tile of TILES.filter(isTakeable)) {
        assert.deepEqual(tile.income, tile.kind === 'city' ? { crystals: CITY_CRYSTALS[tile.level - 1], charcoal: 0 } : STRONGHOLD_INCOME[tile.level - 1], tile.id);
    }
    assert.equal(tileById('500:500').income, undefined);
    assert.deepEqual([tileById('962:412').income, tileById('737:337').income], [{ crystals: 350, charcoal: 0 }, { crystals: 800, charcoal: 0 }]); // C1 and C4
});
