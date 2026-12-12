import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HIVE_BIG, HIVE_MIN, HIVE_NEXT_SHARE, HIVE_RULE, HIVE_SHARE, HIVE_SIZE, findHives } from '../../src/tools/caravans/hives.js';

/** A city of the map's `cities`: only the alliance id (null for none) and the place matter here. */
const city = (uid, aid, x, y) => ({ player_id: uid, name: `P${uid}`, x, y, alliance_id: aid || null, home_server: 127 });
let next = 1;
/** `count` players of an alliance on a grid of 10 columns that is `span` wide (and as tall as its rows need), starting at x0, y0. */
const crowd = (aid, count, x0, y0, span = HIVE_SIZE) => Array.from({ length: count }, (_, i) => city(next++, aid, x0 + (i % 10) * Math.floor(span / 10), y0 + Math.floor(i / 10) * Math.floor(span / 10)));
/** `count` players of an alliance far from each other (a grid of 100): no square of 40 holds two. */
const scatter = (aid, count) => Array.from({ length: count }, (_, i) => city(next++, aid, 50 + (i % 9) * 100, 50 + Math.floor(i / 9) * 100));
const mapOf = (cities) => ({
    server: 127,
    alliances: [
        { id: 1, tag: 'STBF', name: 'SailTheBlackFlag', cities: 99 },
        { id: 2, tag: 'psy', name: 'psyteam', cities: 99 },
    ],
    cities,
});
const hivesOf = (cities) => findHives(mapOf(cities));

test('the rule is the one set from real maps', () => {
    assert.deepEqual([HIVE_SIZE, HIVE_MIN, HIVE_SHARE, HIVE_NEXT_SHARE, HIVE_BIG], [40, 15, 0.4, 0.2, 30]);
    assert.deepEqual({ ...HIVE_RULE }, { size: 40, min: 15, share: 40, nextShare: 20, big: 30 });
});

test('a small alliance with most of its players in one square has a hive, a scattered one does not', () => {
    assert.equal(hivesOf([...crowd(1, 20, 500, 400), ...scatter(1, 20)]).length, 1); // 20 of 40: half
    assert.equal(hivesOf([...crowd(1, 20, 500, 400), ...scatter(1, 40)]).length, 0); // 20 of 60: a third
    assert.equal(hivesOf(crowd(1, 15, 500, 400)).length, 1); // 15 of 15
});

test('at least 15 players, and at least 40% of the alliance (or more than 30 of them)', () => {
    assert.equal(hivesOf(crowd(1, 14, 500, 400)).length, 0); // all of the alliance, but under the minimum
    assert.equal(hivesOf([...crowd(1, 15, 500, 400), ...scatter(1, 22)]).length, 1); // 15 of 37: 40.5%
    assert.equal(hivesOf([...crowd(1, 15, 500, 400), ...scatter(1, 23)]).length, 0); // 15 of 38: 39.5%
    assert.equal(hivesOf([...crowd(1, 31, 500, 400), ...scatter(1, 69)]).length, 1); // 31 of 100: more than 30 whatever the share
    assert.equal(hivesOf([...crowd(1, 30, 500, 400), ...scatter(1, 70)]).length, 0); // 30 of 100: not more than 30
});

test('the hive is the box around its players, with a little room, not the square', () => {
    const cities = [city(1, 1, 500, 400), ...crowd(1, 14, 500, 400, 10), city(99, 1, 510, 406)]; // 10 wide, 6 high (and one more)
    const [hive] = hivesOf(cities);
    assert.equal(hive.players, 16);
    assert.deepEqual([hive.x, hive.y, hive.w, hive.h], [505, 403, 10 + 8, 6 + 8]);
    assert.ok(hive.w < HIVE_SIZE && hive.h < HIVE_SIZE);
});

test('the square is 40 wide, the edges included: 41 apart is two squares', () => {
    const edge = (x1) => [...crowd(1, 8, 500, 400, 0), ...crowd(1, 8, x1, 400, 0)];
    assert.equal(hivesOf(edge(540)).length, 1); // 40 apart: one square holds all 16
    assert.equal(hivesOf(edge(541)).length, 0); // 41 apart: none holds more than 8
});

test('only the players of one alliance count together, and no alliance (0) never makes a hive', () => {
    assert.deepEqual(hivesOf([...crowd(1, 10, 500, 400), ...crowd(2, 10, 505, 405), ...crowd(0, 60, 510, 410)]), []);
});

test('a second base of the same alliance needs 20% of it, and a first base 40%', () => {
    // 46 + 29 of 97: the second is 30%
    const two = hivesOf([...crowd(1, 46, 200, 200), ...crowd(1, 29, 700, 700), ...scatter(1, 22)]);
    assert.deepEqual(two.map((h) => h.players), [46, 29]);
    // 46 + 16 of 97: the second is 16%, under 20%
    const one = hivesOf([...crowd(1, 46, 200, 200), ...crowd(1, 16, 700, 700), ...scatter(1, 35)]);
    assert.deepEqual(one.map((h) => h.players), [46]);
    // 16 + 16 of 60: the first is 27%, under 40%: no hive at all, however big the second would be
    assert.deepEqual(hivesOf([...crowd(1, 16, 200, 200), ...crowd(1, 16, 700, 700), ...scatter(1, 28)]), []);
});

test('the biggest hive comes first, and the players of a hive are not counted again', () => {
    const cities = [...crowd(1, 31, 200, 200), ...crowd(1, 35, 700, 700), ...crowd(2, 33, 400, 600), ...crowd(2, 45, 100, 800)];
    assert.deepEqual(hivesOf(cities).map((h) => [h.tag, h.players]), [['psy', 45], ['STBF', 35], ['psy', 33], ['STBF', 31]]);
    assert.deepEqual(hivesOf(crowd(1, 45, 500, 400)).map((h) => h.players), [45]); // not a second one out of the same players
});

test('an alliance the map does not list has a hive without a tag, and bad rows are skipped', () => {
    const cities = [...crowd(9, 31, 500, 400), null, 'x', [], {}, city(900, 1, 'far', 5), city(901, 1, 5, undefined)];
    const [hive] = hivesOf(cities);
    assert.deepEqual([hive.tag, hive.name, hive.players], ['', '', 31]);
});

test('what is not a map has no hives', () => {
    for (const bad of [null, undefined, 'text', 5, {}, { cities: {} }]) assert.deepEqual(findHives(bad), []);
    assert.deepEqual(findHives({ cities: crowd(1, 31, 500, 400) })[0].tag, ''); // no alliances list: no tag
});
