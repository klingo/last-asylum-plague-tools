import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findForeigners } from '../../src/tools/caravans/foreigners.js';

const NOW = Date.parse('2026-12-05T17:50:50Z');

/** A row of the map's `cities`: id, name, power, level, alliance id, x, y, skin, shielding, shield type, kills, home server. */
const city = (uid, nick, { power = 1_000_000, aid = 0, x = 500, y = 500, home = 127, shield = 0 } = {}) => [uid, nick, power, 30, aid, x, y, 0, shield, 0, 0, home];

/** A map as the tracker answers it (only what the finder reads). */
const mapOf = (cities, extra = {}) => ({
    kid: 127,
    alliances: [
        { aid: 16806733, abbr: 'STBF', name: 'SailTheBlackFlag', n: 55 },
        { aid: 7, abbr: 'BАR', name: 'Bar', n: 1 },
    ],
    cities,
    server_ms: NOW,
    stats: { last_updated_at: NOW / 1000 - 360 },
    ...extra,
});

test('findForeigners keeps the players whose home server is not the map\'s, strongest first, then by name', () => {
    const map = mapOf([
        city(1, 'Own', { home: 127 }),
        city(2, 'Zed', { home: 108, power: 5_000_000 }),
        city(3, 'Big', { home: 121, power: 9_000_000 }),
        city(4, 'Amy', { home: 108, power: 5_000_000 }),
        city(5, 'AlsoOwn', { home: 127, power: 99_000_000 }),
    ]);
    const found = findForeigners(map, NOW);
    assert.deepEqual(found.players.map((p) => p.nick), ['Big', 'Amy', 'Zed']);
    assert.equal(found.total, 5);
    assert.deepEqual(found.bounds, { min: 1, max: 1000 }); // the map has none: the default
    assert.deepEqual(findForeigners({ ...map, bounds: { min: 1, max: 1000 } }, NOW).bounds, { min: 1, max: 1000 }); // or the tracker's own
});

test('the foreigners are the ones of another server than the map\'s own, whichever server that is', () => {
    const map = mapOf([city(1, 'Home108', { home: 108 }), city(2, 'From127', { home: 127 })], { kid: 108 });
    assert.deepEqual(findForeigners(map, NOW).players.map((p) => p.nick), ['From127']);
});

test('a player is described by id, name, alliance tag, home server, power and place', () => {
    const map = mapOf([city(97741881452, '~Kelly~', { home: 108, aid: 7, power: 70_232_288, x: 543, y: 201 })]);
    assert.deepEqual(findForeigners(map, NOW).players, [
        { id: '97741881452', nick: '~Kelly~', tag: 'BАR', home: 108, power: 70_232_288, x: 543, y: 201, shielded: false },
    ]);
});

test('a player is shielded when the shield flag of the row is set, as the tracker\'s own page reads it', () => {
    const map = mapOf([city(1, 'On', { home: 108, shield: 1 }), city(2, 'Off', { home: 108, shield: 0 }), city(3, 'Odd', { home: 108, shield: true }), city(4, 'None', { home: 108, shield: null })]);
    assert.deepEqual(findForeigners(map, NOW).players.map((p) => [p.nick, p.shielded]).sort(), [['None', false], ['Odd', true], ['Off', false], ['On', true]]);
});

test('a home server of 0 (not known) makes nobody a visitor', () => {
    assert.deepEqual(findForeigners(mapOf([city(1, 'Unknown', { home: 0 }), city(2, 'Visitor', { home: 108 })]), NOW).players.map((p) => p.nick), ['Visitor']);
});

test('no alliance (0) or one the map does not list has no tag, and a map without alliances has none at all', () => {
    const map = mapOf([city(1, 'A', { home: 108, aid: 0 }), city(2, 'B', { home: 108, aid: 999 })]);
    assert.deepEqual(findForeigners(map, NOW).players.map((p) => p.tag), ['', '']);
    const bare = findForeigners({ ...map, alliances: undefined }, NOW);
    assert.deepEqual(bare.players.map((p) => p.tag), ['', '']);
});

test('the server clock, the last scan and the number of players come with the answer', () => {
    const found = findForeigners(mapOf([city(1, 'Own')]), NOW);
    assert.equal(found.kid, 127);
    assert.equal(found.known, true);
    assert.equal(found.serverMs, NOW);
    assert.equal(found.scanAt, NOW - 360_000);
    assert.equal(found.total, 1);
    assert.deepEqual(found.players, []);
    // without a server clock ours is used, without a scan time there is none
    const bare = findForeigners(mapOf([], { server_ms: undefined, stats: {} }), NOW);
    assert.deepEqual([bare.serverMs, bare.scanAt], [NOW, null]);
});

test('the alliance hives of the map come with the answer, and the rule they follow', () => {
    const cities = Array.from({ length: 31 }, (_, i) => city(100 + i, `P${i}`, { aid: 16806733, x: 500 + (i % 6) * 5, y: 400 + Math.floor(i / 6) * 5 }));
    const found = findForeigners(mapOf(cities), NOW);
    assert.deepEqual(found.hives.map((h) => [h.tag, h.players]), [['STBF', 31]]);
    assert.deepEqual({ ...found.hiveRule }, { size: 40, min: 15, share: 40, nextShare: 20, big: 30 });
    assert.deepEqual(findForeigners(mapOf([city(1, 'Alone')]), NOW).hives, []);
});

test('rows that are not players are skipped', () => {
    const map = mapOf([null, 'x', [], [1, 2, 3], city(1, 'NoPlace', { home: 108, x: 'far' }), city(2, 'NoHome', { home: 'elsewhere' }), city(3, 'Fine', { home: 108 })]);
    const found = findForeigners(map, NOW);
    assert.deepEqual(found.players.map((p) => p.nick), ['Fine']);
    assert.equal(found.total, 7);
    // a missing name is empty
    assert.equal(findForeigners(mapOf([[4, null, 5, 30, 0, 1, 2, 0, 0, 0, 0, 108]]), NOW).players[0].nick, '');
});

test('a server the tracker has no players of is not known, and what is not a map is null', () => {
    assert.equal(findForeigners(mapOf([]), NOW).known, false);
    for (const bad of [null, undefined, 'text', 5, {}, { cities: {} }]) assert.equal(findForeigners(bad, NOW), null);
});
