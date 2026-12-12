import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findForeigners } from '../../src/tools/caravans/foreigners.js';

const NOW = Date.parse('2026-12-05T17:50:50Z');

/** A city of the map's `cities` as the key API lists it. */
const city = (uid, nick, { power = 1_000_000, aid = null, tag = '', x = 500, y = 500, home = 127, shielded = false } = {}) => ({
    player_id: uid,
    name: nick,
    x,
    y,
    level: 30,
    power,
    kills: 0,
    alliance_id: aid,
    alliance_tag: tag,
    home_server: home,
    shielded,
    permanent_shield: false,
    skin_id: null,
});

/** A map as the key API answers it (only what the finder reads). */
const mapOf = (cities, extra = {}) => ({
    server: 127,
    scanned_at: NOW / 1000 - 360,
    age_sec: 360,
    bounds: { min: 1, max: 1000 },
    cities,
    alliances: [{ id: 16806733, tag: 'STBF', name: 'SailTheBlackFlag', cities: 55 }],
    ...extra,
});

test("findForeigners keeps the players whose home server is not the map's, strongest first, then by name", () => {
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
    assert.deepEqual(found.bounds, { min: 1, max: 1000 });
    assert.deepEqual(findForeigners({ ...map, bounds: undefined }, NOW).bounds, { min: 1, max: 1000 }); // a map without bounds: the default
    assert.deepEqual(findForeigners({ ...map, bounds: { min: 1, max: 600 } }, NOW).bounds, { min: 1, max: 600 }); // the tracker's own
});

test("the foreigners are the ones of another server than the map's own, whichever server that is", () => {
    const map = mapOf([city(1, 'Home108', { home: 108 }), city(2, 'From127', { home: 127 })], { server: 108 });
    assert.deepEqual(findForeigners(map, NOW).players.map((p) => p.nick), ['From127']);
});

test('a player is described by id, name, alliance tag, home server, power and place', () => {
    const map = mapOf([city(97741881452, '~Kelly~', { home: 108, aid: 7, tag: 'BAR', power: 70_232_288, x: 543, y: 201 })]);
    assert.deepEqual(findForeigners(map, NOW).players, [{ id: '97741881452', nick: '~Kelly~', tag: 'BAR', home: 108, power: 70_232_288, x: 543, y: 201, shielded: false }]);
});

test('a player is shielded when the shielded flag of the city is set', () => {
    const map = mapOf([city(1, 'On', { home: 108, shielded: true }), city(2, 'Off', { home: 108, shielded: false }), city(3, 'None', { home: 108, shielded: null })]);
    assert.deepEqual(findForeigners(map, NOW).players.map((p) => [p.nick, p.shielded]).sort(), [['None', false], ['Off', false], ['On', true]]);
});

test('a home server of 0 or none (not known) makes nobody a visitor', () => {
    const map = mapOf([city(1, 'Unknown', { home: 0 }), city(2, 'Visitor', { home: 108 }), { ...city(3, 'Missing'), home_server: null }]);
    assert.deepEqual(findForeigners(map, NOW).players.map((p) => p.nick), ['Visitor']);
});

test('no alliance has no tag', () => {
    const map = mapOf([city(1, 'A', { home: 108 }), { ...city(2, 'B', { home: 108 }), alliance_tag: null }]);
    assert.deepEqual(findForeigners(map, NOW).players.map((p) => p.tag), ['', '']);
});

test("the tracker's clock, the last scan and the number of players come with the answer", () => {
    const found = findForeigners(mapOf([city(1, 'Own')]), NOW);
    assert.equal(found.kid, 127);
    assert.equal(found.serverMs, NOW); // scanned_at + age_sec
    assert.equal(found.scanAt, NOW - 360_000);
    assert.equal(found.total, 1);
    assert.deepEqual(found.players, []);
    // without a clock ours is used, without a scan time there is none
    const bare = findForeigners(mapOf([], { scanned_at: undefined, age_sec: undefined }), NOW);
    assert.deepEqual([bare.serverMs, bare.scanAt], [NOW, null]);
});

test('the alliance hives of the map come with the answer, and the rule they follow', () => {
    const cities = Array.from({ length: 31 }, (_, i) => city(100 + i, `P${i}`, { aid: 16806733, tag: 'STBF', x: 500 + (i % 6) * 5, y: 400 + Math.floor(i / 6) * 5 }));
    const found = findForeigners(mapOf(cities), NOW);
    assert.deepEqual(found.hives.map((h) => [h.tag, h.players]), [['STBF', 31]]);
    assert.deepEqual({ ...found.hiveRule }, { size: 40, min: 15, share: 40, nextShare: 20, big: 30 });
    assert.deepEqual(findForeigners(mapOf([city(1, 'Alone')]), NOW).hives, []);
});

test('rows that are not players are skipped', () => {
    const map = mapOf([null, 'x', [], {}, city(1, 'NoPlace', { home: 108, x: 'far' }), city(2, 'NoHome', { home: 'elsewhere' }), city(3, 'Fine', { home: 108 })]);
    const found = findForeigners(map, NOW);
    assert.deepEqual(found.players.map((p) => p.nick), ['Fine']);
    assert.equal(found.total, 7);
    assert.equal(findForeigners(mapOf([{ ...city(4, null, { home: 108 }), name: null }]), NOW).players[0].nick, ''); // a missing name is empty
});

test('what is not a map with cities is null', () => {
    for (const bad of [null, undefined, 'text', 5, {}, { cities: {} }]) assert.equal(findForeigners(bad, NOW), null);
});
