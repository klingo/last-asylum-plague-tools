import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SORT_KEYS, buildTable, sortRows } from '../../public/squads/table.js';

const squad = (slot, power, extra = {}) => ({ slot, power, soldier_load: 100, seen_at: 1000, heroes: [], ...extra });
const member = (uid, name, squads, extra = {}) => ({ uid, name, rank: 'R1', power: 1, squads, ...extra });
const day = (date, members) => ({ date, fetched_at: `${date}T03:30:00Z`, server: 127, alliance: 'SoIM', members, failed: [] });

/** One member with squads of the given mights, slots 1... */
const withMights = (uid, name, mights, extra) => member(uid, name, mights.map((power, index) => squad(index + 1, power)), extra);

const rowOf = (table, uid) => table.members.find((row) => row.uid === uid);

test('without a snapshot the table is empty', () => {
    const table = buildTable([]);
    assert.equal(table.date, null);
    assert.deepEqual([table.members, table.former, table.players], [[], [], []]);
});

test('the three strongest of four squads count, strongest first (not the slot order), their sum is the total', () => {
    const table = buildTable([day('2026-12-01', [member(1, 'Anna', [squad(1, 10), squad(2, 40), squad(3, 30), squad(4, 20)])])]);
    const row = rowOf(table, 1);
    assert.deepEqual(row.squads, [40, 30, 20]);
    assert.deepEqual(row.squadNumbers, [2, 3, 4], 'which squad each of those mights is');
    assert.equal(row.total, 90);
    // the details list the actual squads in their own order (1 to 4), whatever their might, and say which count
    assert.deepEqual(
        table.players[0].slots.map(({ slot, power, counted }) => [slot, power, counted]),
        [[1, 10, false], [2, 40, true], [3, 30, true], [4, 20, true]],
    );
});

test('a player with fewer than three squads has gaps; one without any has no total or place and comes last', () => {
    const table = buildTable([
        day('2026-12-01', [
            withMights(1, 'Anna', [50]),
            withMights(2, 'Bob', [20, 20, 20]),
            member(3, 'Cleo', []),
        ]),
    ]);
    assert.deepEqual(table.members.map((row) => [row.uid, row.place, row.total]), [[2, 1, 60], [1, 2, 50], [3, null, null]]);
    assert.deepEqual(rowOf(table, 1).squads, [50, null, null]);
    assert.deepEqual(rowOf(table, 3).squads, [null, null, null]);
});

test('places go by total, then by name regardless of case, then by uid', () => {
    const table = buildTable([
        day('2026-12-01', [withMights(3, 'zed', [10]), withMights(2, 'Bob', [10]), withMights(1, 'bob', [10]), withMights(4, 'Top', [99])]),
    ]);
    assert.deepEqual(table.members.map((row) => row.uid), [4, 1, 2, 3]);
    assert.deepEqual(table.members.map((row) => row.place), [1, 2, 3, 4]);
});

test('a squad counts with the latest might the tracker has for it, not the highest', () => {
    const table = buildTable([
        day('2026-12-01', [member(1, 'Anna', [squad(1, 30, { seen_at: 1 })])]),
        day('2026-12-02', [member(1, 'Anna', [squad(1, 20, { seen_at: 2 })])]),
    ]);
    assert.equal(rowOf(table, 1).total, 20, 'the might went down, and the list says so at once');
});

test('gear moved from squad 1 to squad 2: once the tracker sees squad 1 again, its might goes down', () => {
    // [slot, might, when the tracker saw it]
    const total = (days) =>
        rowOf(buildTable(days.map(([date, list]) => day(date, [member(1, 'Anna', list.map(([slot, power, seen_at]) => squad(slot, power, { seen_at })))]))), 1).total;
    const first = ['2026-12-01', [[1, 40, 10], [2, 20, 10]]]; // squad 1 has all the gear
    const second = ['2026-12-02', [[1, 40, 10], [2, 40, 20]]]; // the gear is moved to squad 2 and the tracker sees that one; squad 1 is still the old reading
    const third = ['2026-12-03', [[1, 20, 30], [2, 40, 20]]]; // now the tracker sees squad 1 again, without the gear
    assert.equal(total([first, second]), 80, 'until the tracker sees squad 1 again, its old reading is all there is');
    assert.equal(total([first, second, third]), 60, 'the new reading replaces the old high one (a best-of window would still say 80)');
});

test('the latest reading is the one the tracker saw last, not the one of the newest snapshot; with the same sighting the newest snapshot wins', () => {
    const total = (a, b) =>
        rowOf(buildTable([day('2026-12-01', [member(1, 'Anna', [squad(1, a[0], { seen_at: a[1] })])]), day('2026-12-02', [member(1, 'Anna', [squad(1, b[0], { seen_at: b[1] })])])]), 1).total;
    assert.equal(total([30, 10], [20, 5]), 30, 'an older reading that shows up later does not replace a newer one');
    assert.equal(total([30, 7], [25, 7]), 25, 'the same sighting: the newest snapshot');
});

test('a squad missing from a later snapshot keeps its latest reading: a player never loses a squad slot, the tracker just has a gap', () => {
    const table = buildTable([
        day('2026-12-01', [withMights(1, 'Anna', [30, 20])]),
        day('2026-12-02', [member(1, 'Anna', [squad(1, 31)])]),
        day('2026-12-03', [member(1, 'Anna', [])]), // the tracker knows none: that says nothing either
    ]);
    assert.equal(rowOf(table, 1).total, 51);
    assert.deepEqual(table.players[0].slots.map((slot) => [slot.slot, slot.power]), [[1, 31], [2, 20]]);
});

test('a failed profile (squads null) keeps the member in the list and adds nothing: their latest squads stay', () => {
    const table = buildTable([
        day('2026-12-01', [withMights(1, 'Anna', [30, 20, 10])]),
        day('2026-12-02', [member(1, 'Anna', null)]),
    ]);
    assert.equal(table.former.length, 0);
    assert.equal(rowOf(table, 1).total, 60);
    assert.equal(table.players[0].days.at(-1).member, true);
});

test('the rank and might change compare with the newest snapshot at least 7 days older', () => {
    const table = buildTable([
        day('2026-11-30', [withMights(1, 'Anna', [1]), withMights(2, 'Bob', [2])]), // too old: a newer one is usable
        day('2026-12-01', [
            withMights(1, 'Anna', [50]),
            withMights(2, 'Bob', [60]),
            withMights(4, 'Dan', [10]),
            withMights(5, 'Eve', [5]),
        ]),
        day('2026-12-05', [withMights(1, 'Anna', [50]), withMights(2, 'Bob', [60])]), // in between: not used
        day('2026-12-08', [
            withMights(1, 'Anna', [90]),
            withMights(2, 'Bob', [60]),
            withMights(3, 'Cleo', [70]),
            withMights(4, 'Dan', [10]),
        ]),
    ]);
    assert.equal(table.compareDate, '2026-12-01');
    assert.deepEqual(
        table.members.map((row) => [row.name, row.place, row.change, row.mightChange]),
        [['Anna', 1, 1, 40], ['Cleo', 2, 'new', null], ['Bob', 3, -2, 0], ['Dan', 4, -1, 0]],
    );
    assert.deepEqual(table.former.map((row) => row.name), ['Eve']);
});

test('there is no change shown while the data is younger than 7 days', () => {
    const table = buildTable([
        day('2026-12-01', [withMights(1, 'Anna', [10])]),
        day('2026-12-07', [withMights(1, 'Anna', [20])]),
    ]);
    assert.equal(table.compareDate, null);
    assert.deepEqual([rowOf(table, 1).change, rowOf(table, 1).mightChange], [null, null]);
});

test('a leaver moves to the former members with their last values, their history stays', () => {
    const table = buildTable([
        day('2026-12-01', [withMights(1, 'Anna', [30, 20, 10]), withMights(2, 'Bob', [5])]),
        day('2026-12-02', [withMights(2, 'Bob', [5])]),
    ]);
    assert.deepEqual(table.members.map((row) => row.uid), [2]);
    assert.deepEqual(table.former, [{ uid: 1, name: 'Anna', rank: 'R1', avatar: null, vip: null, level: null, troopTier: null, lastDate: '2026-12-01', squads: [30, 20, 10], squadNumbers: [1, 2, 3], total: 60, outdated: false, pending: [], heldDate: null }]);
    const anna = table.players.find((player) => player.uid === 1);
    assert.equal(anna.member, false);
    assert.equal(anna.lastDate, '2026-12-01');
    assert.deepEqual(anna.days.map((entry) => [entry.date, entry.place, entry.total]), [['2026-12-01', 1, 60]]);
});

test('a member who comes back continues their history, the days away are gaps, and they count as new', () => {
    const table = buildTable([
        day('2026-12-01', [withMights(1, 'Anna', [30]), withMights(2, 'Bob', [20])]),
        day('2026-12-02', [withMights(2, 'Bob', [20])]),
        day('2026-12-09', [withMights(1, 'Anna', [31]), withMights(2, 'Bob', [20])]),
    ]);
    const anna = table.players.find((player) => player.uid === 1);
    assert.deepEqual(anna.days.map((entry) => [entry.date, entry.member, entry.total]), [
        ['2026-12-01', true, 30],
        ['2026-12-02', false, null],
        ['2026-12-09', true, 31],
    ]);
    assert.equal(anna.member, true);
    assert.equal(table.former.length, 0);
    // compared with 12-02 (the newest at least 7 days back), where she was not a member
    assert.equal(rowOf(table, 1).change, 'new');
});

test('a rename keeps the history: the newest name shows, the earlier ones are listed', () => {
    const table = buildTable([
        day('2026-12-01', [withMights(1, 'Old', [30])]),
        day('2026-12-02', [withMights(1, 'Middle', [30])]),
        day('2026-12-03', [withMights(1, 'New', [30])]),
    ]);
    assert.equal(table.members.length, 1);
    assert.equal(table.players[0].name, 'New');
    assert.deepEqual(table.players[0].names, ['Old', 'Middle']);
    assert.equal(table.players[0].days.length, 3);
});

test('the day by day history has the places and the three squads, null where unknown', () => {
    const table = buildTable([
        day('2026-12-01', [withMights(1, 'Anna', [30]), withMights(2, 'Bob', [40])]),
        day('2026-12-02', [withMights(1, 'Anna', [30, 25]), withMights(2, 'Bob', [40])]),
    ]);
    const anna = table.players.find((player) => player.uid === 1);
    assert.deepEqual(anna.days, [
        { date: '2026-12-01', member: true, place: 2, total: 30, squads: [30, null, null], mixed: false },
        { date: '2026-12-02', member: true, place: 1, total: 55, squads: [30, 25, null], mixed: false },
    ]);
    assert.equal(table.fetchedAt, '2026-12-02T03:30:00Z');
});

test('a squad read more than 24 hours before the newest reading of the same player is marked as possibly outdated', () => {
    const hour = 3600;
    const table = buildTable([
        day('2026-12-01', [
            member(1, 'Anna', [
                squad(1, 40, { seen_at: 100 * hour }), // her newest reading
                squad(2, 30, { seen_at: 90 * hour }), // 10 hours older: fine
                squad(3, 20, { seen_at: 76 * hour }), // exactly 24 hours older: not yet
                squad(4, 10, { seen_at: 10 * hour }), // long before, but not one of the three that count
            ]),
            member(2, 'Bob', [squad(1, 5, { seen_at: 100 * hour }), squad(2, 4, { seen_at: 70 * hour })]), // 30 hours older and counted
            member(3, 'Cleo', [squad(1, 3, { seen_at: null }), squad(2, 2, { seen_at: null })]), // no sighting times: nothing to compare
        ]),
    ]);
    const slotFlags = (uid) => table.players.find((player) => player.uid === uid).slots.map((slot) => slot.outdated);
    assert.deepEqual(slotFlags(1), [false, false, false, true]);
    assert.deepEqual(slotFlags(2), [false, true]);
    assert.deepEqual(slotFlags(3), [false, false]);
    // the row says it only when a squad that counts in the sum is outdated (Bob has no clean day, so no sum: last)
    assert.deepEqual(table.members.map((row) => [row.name, row.outdated]), [['Anna', false], ['Cleo', false], ['Bob', true]]);
});

const HOUR = 3600;
/** Anna's squads: reading `a` of squad 1 at hour `seenA`, squad 2 (20) at hour `seenB`. */
const anna = (a, seenA, seenB) => member(1, 'Anna', [squad(1, a, { seen_at: seenA * HOUR }), squad(2, 20, { seen_at: seenB * HOUR })]);

test('a player with an outdated counted squad keeps the squads and sum of their last clean day, and the places follow', () => {
    // squad 2 gave its gear to squad 1 on day 2, but the tracker still has its old reading (100 hours older): the gear counts twice
    const table = buildTable([
        day('2026-12-01', [anna(30, 400, 400), withMights(2, 'Bob', [55])]),
        day('2026-12-02', [anna(45, 500, 400), withMights(2, 'Bob', [55])]),
    ]);
    const row = rowOf(table, 1);
    assert.deepEqual([row.total, row.squads, row.squadNumbers], [50, [30, 20, null], [1, 2, null]], 'the sum of day 1, not the inflated 65');
    assert.deepEqual([row.outdated, row.heldDate, row.place], [true, '2026-12-01', 2], 'Bob stays ahead');
    assert.deepEqual([rowOf(table, 2).outdated, rowOf(table, 2).heldDate, rowOf(table, 2).place], [false, null, 1]);
    // the details keep what was read: the live sums, the day marked, the squad cards with their own flags
    const details = table.players.find((player) => player.uid === 1);
    assert.deepEqual(details.days.map(({ total, squads, mixed, place }) => [total, squads, mixed, place]), [
        [50, [30, 20, null], false, 2],
        [65, [45, 20, null], true, 2],
    ]);
    assert.deepEqual(details.slots.map(({ power, outdated }) => [power, outdated]), [[45, false], [20, true]]);
});

test('a player who has had no clean day has no sum and no place yet, and comes last', () => {
    const table = buildTable([
        day('2026-12-01', [
            member(1, 'Cleo', [squad(1, 100, { seen_at: 500 * HOUR }), squad(2, 80, { seen_at: 100 * HOUR })]),
            withMights(2, 'Bob', [55]),
        ]),
    ]);
    const row = rowOf(table, 1);
    assert.deepEqual([row.total, row.place, row.squads, row.outdated, row.heldDate], [null, null, [null, null, null], true, null]);
    assert.deepEqual(table.members.map((entry) => entry.uid), [2, 1]);
    assert.deepEqual(table.players.find((player) => player.uid === 1).days.map((entry) => [entry.total, entry.mixed]), [[180, true]], 'the details still show it');
});

test('the held sum lasts over any number of outdated days and ends with the next clean one', () => {
    const files = [
        day('2026-12-01', [anna(30, 400, 400)]),
        day('2026-12-02', [anna(45, 500, 400)]),
        day('2026-12-03', [anna(46, 600, 400)]),
        day('2026-12-04', [anna(50, 900, 900)]),
    ];
    assert.deepEqual([rowOf(buildTable(files.slice(0, 3)), 1).total, rowOf(buildTable(files.slice(0, 3)), 1).heldDate], [50, '2026-12-01']);
    const after = rowOf(buildTable(files), 1);
    assert.deepEqual([after.total, after.outdated, after.heldDate], [70, false, null]);
});

test('the might change compares the held sums, so gear that moved is no gain', () => {
    const table = buildTable([day('2026-12-01', [anna(30, 400, 400)]), day('2026-12-08', [anna(45, 500, 400)])]);
    assert.equal(table.compareDate, '2026-12-01');
    const row = rowOf(table, 1);
    assert.deepEqual([row.total, row.mightChange, row.heldDate], [50, 0, '2026-12-01']);
    assert.equal('mightUncertain' in row, false);
});

test('a former member whose last day was outdated is listed with the held sum', () => {
    const table = buildTable([day('2026-12-01', [anna(30, 400, 400), withMights(2, 'Bob', [55])]), day('2026-12-02', [anna(45, 500, 400), withMights(2, 'Bob', [55])]), day('2026-12-03', [withMights(2, 'Bob', [55])])]);
    assert.deepEqual(table.former.map(({ name, total, outdated, heldDate }) => [name, total, outdated, heldDate]), [['Anna', 50, true, '2026-12-01']]);
});

const M = 1_000_000;
const hero = (id) => ({ id, lv: 150, star: 50, q: 5, awaken: 0 });
/** Vera with three squads of the given mights (in millions), each read at `hour` unless `seen` says another hour for its slot; `heroes` per slot. */
const vera = (mights, hour, seen = {}, heroes = {}) =>
    member(1, 'Vera', mights.map((power, index) => squad(index + 1, power * M, { seen_at: (seen[index + 1] ?? hour) * HOUR, heroes: heroes[index + 1] ?? [] })));

test('a squad read with the heroes of a squad read later is out of date: the player keeps the last clean sum', () => {
    // squad 1's lineup was moved to squad 3 and on to squad 1 again; the tracker saw squad 3 an hour before squad 1 and not since
    const lineup = [hero(1), hero(2), hero(3)];
    const table = buildTable([
        day('2026-12-01', [vera([30, 28, 26], 400, {}, { 1: lineup, 2: [hero(4)], 3: [hero(5)] }), withMights(2, 'Bob', [86 * M])]),
        day('2026-12-02', [vera([30.5, 28, 28.5], 500, { 1: 501 }, { 1: lineup, 2: [hero(4)], 3: lineup }), withMights(2, 'Bob', [86 * M])]),
    ]);
    const row = rowOf(table, 1);
    assert.deepEqual([row.total, row.outdated, row.heldDate, row.place], [84 * M, true, '2026-12-01', 2], 'the sum of day 1, not the 87M that counts the lineup twice');
    const details = table.players.find((player) => player.uid === 1);
    assert.deepEqual(details.days.map(({ total, mixed }) => [total, mixed]), [[84 * M, false], [87 * M, true]]);
    assert.deepEqual(details.slots.map(({ slot, outdated }) => [slot, outdated]), [[1, false], [2, false], [3, true]]);
});

test('heroes shared with a squad read at the same time, or no shared hero, flag nothing; one shared hero is enough', () => {
    const same = buildTable([day('2026-12-01', [vera([30, 28, 26], 500, {}, { 1: [hero(1), hero(2)], 3: [hero(1), hero(2)] })])]);
    assert.deepEqual([rowOf(same, 1).outdated, rowOf(same, 1).total], [false, 84 * M], 'the same sighting time never decides');
    const apart = buildTable([day('2026-12-01', [vera([30, 28, 26], 500, { 1: 501 }, { 1: [hero(1)], 3: [hero(2)] })])]);
    assert.equal(rowOf(apart, 1).outdated, false);
    const one = buildTable([day('2026-12-01', [vera([30, 28, 26], 500, { 1: 501 }, { 1: [hero(1), hero(7)], 3: [hero(9), hero(7)] })])]);
    assert.equal(rowOf(one, 1).outdated, true, 'the hero 7 is in both');
});

test('a superseded squad that does not count is only marked on its card', () => {
    const table = buildTable([
        day('2026-12-01', [
            member(1, 'Vera', [
                squad(1, 30 * M, { seen_at: 500 * HOUR, heroes: [hero(1)] }),
                squad(2, 28 * M, { seen_at: 500 * HOUR }),
                squad(3, 26 * M, { seen_at: 500 * HOUR }),
                squad(4, 10 * M, { seen_at: 499 * HOUR, heroes: [hero(1)] }),
            ]),
        ]),
    ]);
    assert.deepEqual([rowOf(table, 1).outdated, rowOf(table, 1).total], [false, 84 * M]);
    assert.deepEqual(table.players[0].slots.map(({ slot, outdated, counted }) => [slot, outdated, counted]), [[1, false, true], [2, false, true], [3, false, true], [4, true, false]]);
});

test('a squad that gains 3M or more in one reading counts with its old might until the tracker sees it again', () => {
    const table = buildTable([day('2026-12-01', [vera([40, 30, 20], 100)]), day('2026-12-02', [vera([40, 34, 20], 199, { 2: 200 })])]);
    const row = rowOf(table, 1);
    assert.deepEqual([row.total, row.squads, row.squadNumbers, row.pending, row.outdated], [90 * M, [40 * M, 30 * M, 20 * M], [1, 2, 3], [2], false]);
    // the details show the reading as it is, and mark the day and the card
    const details = table.players[0];
    assert.deepEqual(details.days.map(({ total, mixed }) => [total, mixed]), [[90 * M, false], [94 * M, true]]);
    assert.deepEqual(details.slots.map(({ slot, power, pending, counted }) => [slot, power, pending, counted]), [[1, 40 * M, false, true], [2, 34 * M, true, true], [3, 20 * M, false, true]]);
});

test('the next sighting confirms a jump, or the squad is back where it was', () => {
    const first = [day('2026-12-01', [vera([40, 30, 20], 100)]), day('2026-12-02', [vera([40, 34, 20], 199, { 2: 200 })])];
    const confirmed = rowOf(buildTable([...first, day('2026-12-03', [vera([40, 34, 20], 299, { 2: 300 })])]), 1);
    assert.deepEqual([confirmed.total, confirmed.pending], [94 * M, []]);
    const reverted = rowOf(buildTable([...first, day('2026-12-03', [vera([40, 30.5, 20], 299, { 2: 300 })])]), 1);
    assert.deepEqual([reverted.total, reverted.pending], [90.5 * M, []]);
    const again = rowOf(buildTable([...first, day('2026-12-03', [vera([40, 34, 20], 210, { 2: 200 })])]), 1);
    assert.deepEqual([again.total, again.pending], [90 * M, [2]], 'the same reading on a later day is no second sighting');
});

test('a first reading and a new squad count at once', () => {
    const first = rowOf(buildTable([day('2026-12-01', [vera([40, 30, 20], 100)])]), 1);
    assert.deepEqual([first.total, first.pending], [90 * M, []]);
    const fourth = buildTable([
        day('2026-12-01', [member(1, 'Vera', [squad(1, 40 * M, { seen_at: 100 * HOUR }), squad(2, 30 * M, { seen_at: 100 * HOUR })])]),
        day('2026-12-02', [member(1, 'Vera', [squad(1, 40 * M, { seen_at: 200 * HOUR }), squad(2, 30 * M, { seen_at: 200 * HOUR }), squad(3, 35 * M, { seen_at: 200 * HOUR })])]),
    ]);
    assert.deepEqual([rowOf(fourth, 1).total, rowOf(fourth, 1).pending], [105 * M, []]);
});

test('a drop of 3M or more waits like a rise: it counts once the tracker sees it still down, and not when it is back', () => {
    const drop = [day('2026-12-01', [vera([40, 30, 20], 100)]), day('2026-12-02', [vera([40, 24, 20], 200)])];
    const waiting = rowOf(buildTable(drop), 1);
    assert.deepEqual([waiting.total, waiting.pending], [90 * M, [2]], 'counted with the old might, the details show 84M');
    assert.equal(buildTable(drop).players[0].days[1].total, 84 * M);
    const stays = rowOf(buildTable([...drop, day('2026-12-03', [vera([40, 24.1, 20], 299, { 2: 300 })])]), 1);
    assert.deepEqual([stays.total, stays.pending], [84.1 * M, []]);
    const back = rowOf(buildTable([...drop, day('2026-12-03', [vera([40, 30.1, 20], 299, { 2: 300 })])]), 1);
    assert.deepEqual([back.total, back.pending], [90.1 * M, []]);
    const again = rowOf(buildTable([...drop, day('2026-12-03', [vera([40, 24, 20], 210, { 2: 200 })])]), 1);
    assert.deepEqual([again.total, again.pending], [90 * M, [2]], 'the same reading on a later day is no second sighting');
});

test('a squad that was down for a while and is back where it was counts again at once: a restore is no jump', () => {
    // squad 2 drops 6M and stays down (seen twice), then gets its gear back
    const down = [day('2026-12-01', [vera([40, 30, 20], 100)]), day('2026-12-02', [vera([40, 24, 20], 200)]), day('2026-12-03', [vera([40, 24, 20], 300, { 2: 300 })])];
    assert.equal(rowOf(buildTable(down), 1).total, 84 * M);
    const back = rowOf(buildTable([...down, day('2026-12-04', [vera([40, 30.1, 20], 399, { 2: 400 })])]), 1);
    assert.deepEqual([back.total, back.pending], [90.1 * M, []]);
    // above the old peak by 3M or more it is a jump again
    const more = rowOf(buildTable([...down, day('2026-12-04', [vera([40, 33.5, 20], 399, { 2: 400 })])]), 1);
    assert.deepEqual([more.total, more.pending], [84 * M, [2]], 'counted as it was until it is seen again');
    // a peak more than PEAK_DAYS days old is no peak any more
    const old = rowOf(buildTable([...down, day('2026-12-12', [vera([40, 30, 20], 999, { 2: 1000 })])]), 1);
    assert.deepEqual([old.total, old.pending], [84 * M, [2]]);
});

test('a player held back after a jump keeps the sum without it, and the might change does not count it either', () => {
    // squad 2's jump is never confirmed and the tracker sees the others again later: day 3 is held at day 2's counted sum
    const held = rowOf(buildTable([day('2026-12-01', [vera([40, 30, 20], 100)]), day('2026-12-02', [vera([40, 34, 20], 199, { 2: 200 })]), day('2026-12-03', [vera([40, 34, 20], 300, { 2: 200 })])]), 1);
    assert.deepEqual([held.total, held.outdated, held.heldDate], [90 * M, true, '2026-12-02'], 'not the inflated 94M');
    const week = buildTable([day('2026-12-01', [vera([40, 30, 20], 100)]), day('2026-12-08', [vera([40, 34, 20], 199, { 2: 200 })])]);
    assert.deepEqual([rowOf(week, 1).total, rowOf(week, 1).mightChange], [90 * M, 0]);
});

test('the details carry the troop tier of each squad (null where unknown)', () => {
    const table = buildTable([day('2026-12-01', [member(1, 'Anna', [squad(1, 30, { troop_tier: 10 }), squad(2, 20)])])]);
    assert.deepEqual(table.players[0].slots.map((slot) => slot.troopTier), [10, null]);
});

test('the details carry the heroes of each squad with the fields the cards show, and no more', () => {
    const hero = { id: 50010, lv: 150, star: 50, q: 5, awaken: 40, honor: 68, ue: 32, tier: 10 };
    const table = buildTable([day('2026-12-01', [member(1, 'Anna', [squad(1, 30, { heroes: [hero] }), squad(2, 20)])])]);
    assert.deepEqual(table.players[0].slots.map((slot) => slot.heroes), [[{ id: 50010, lv: 150, star: 50, q: 5, awaken: 40 }], []]);
});

test('the details carry what the head shows: avatar, castle skin, VIP, sanctuary level and highest troop tier (null where unknown)', () => {
    const table = buildTable([
        day('2026-12-01', [
            withMights(1, 'Anna', [30], { avatar_url: 'https://cdn/a.jpg', skin_id: 1014, vip: 14, level: 30, troop_tier: 10 }),
            withMights(2, 'Bob', [20]),
        ]),
    ]);
    const anna = table.players.find((player) => player.uid === 1);
    const bob = table.players.find((player) => player.uid === 2);
    assert.deepEqual([anna.avatar, anna.skinId, anna.vip, anna.level, anna.troopTier], ['https://cdn/a.jpg', 1014, 14, 30, 10]);
    assert.deepEqual([bob.avatar, bob.skinId, bob.vip, bob.level, bob.troopTier], [null, null, null, null, null]);
});

test('rows carry VIP, sanctuary level and troop tier, for members and former members alike', () => {
    const table = buildTable([
        day('2026-12-01', [withMights(1, 'Anna', [30], { vip: 14, level: 30, troop_tier: 10 }), withMights(2, 'Bob', [20], { vip: 3, level: 25, troop_tier: 8 })]),
        day('2026-12-02', [withMights(1, 'Anna', [30], { vip: 14, level: 30, troop_tier: 10 })]),
    ]);
    assert.deepEqual([table.members[0].vip, table.members[0].level, table.members[0].troopTier], [14, 30, 10]);
    assert.deepEqual([table.former[0].vip, table.former[0].level, table.former[0].troopTier], [3, 25, 8]);
});

test('sortRows orders by rank, level, tier or VIP, highest first, rows without a value last, ties by total then name', () => {
    assert.deepEqual(SORT_KEYS, ['rank', 'level', 'troopTier', 'vip']);
    const table = buildTable([
        day('2026-12-01', [
            withMights(1, 'Anna', [10], { rank: 'R4 · Recruiter', vip: 5, level: 30, troop_tier: 9 }),
            withMights(2, 'Bob', [50], { rank: 'R4', vip: 5, level: 28, troop_tier: 10 }),
            withMights(3, 'Cleo', [30], { rank: 'R5', vip: 12, level: 30 }),
            withMights(4, 'Dan', [40], { rank: null }),
            withMights(5, 'Eve', [20], { rank: 'R1', vip: 0 }),
        ]),
    ]);
    const order = (key) => sortRows(table.members, key).map((row) => row.name);
    assert.deepEqual(order('rank'), ['Cleo', 'Bob', 'Anna', 'Eve', 'Dan'], 'R5 first; R4 tied: Bob has the higher total; no rank last');
    assert.deepEqual(order('level'), ['Cleo', 'Anna', 'Bob', 'Dan', 'Eve'], 'a tie on 30: Cleo has the higher total; no level: by total');
    assert.deepEqual(order('troopTier'), ['Bob', 'Anna', 'Dan', 'Cleo', 'Eve'], 'those without a tier by total');
    assert.deepEqual(order('vip'), ['Cleo', 'Bob', 'Anna', 'Eve', 'Dan'], 'VIP 0 is a value, not a gap');
    assert.deepEqual(table.members.map((row) => row.name), ['Bob', 'Dan', 'Cleo', 'Eve', 'Anna'], 'the input stays as it was');
    assert.deepEqual(sortRows(table.members, 'vip').map((row) => row.place), [3, 1, 5, 4, 2],'the places stay the ones by total');
});

test('the avatar of a player is on their row, null where they have none, for members and former members alike', () => {
    const table = buildTable([
        day('2026-12-01', [withMights(1, 'Anna', [30], { avatar_url: 'https://cdn/anna.jpg' }), withMights(2, 'Bob', [20], { avatar_url: 'https://cdn/bob.jpg' })]),
        day('2026-12-02', [withMights(1, 'Anna', [30], { avatar_url: 'https://cdn/anna2.jpg' }), withMights(3, 'Cleo', [10])]),
    ]);
    assert.deepEqual(table.members.map((row) => [row.name, row.avatar]), [['Anna', 'https://cdn/anna2.jpg'], ['Cleo', null]]);
    assert.deepEqual(table.former.map((row) => [row.name, row.avatar]), [['Bob', 'https://cdn/bob.jpg']]);
});

test('the snapshots may come in any order', () => {
    const files = [day('2026-12-02', [withMights(1, 'Anna', [20])]), day('2026-12-01', [withMights(1, 'Anna', [30])])];
    assert.equal(buildTable(files).date, '2026-12-02');
    assert.equal(rowOf(buildTable(files), 1).total, 20, 'the newest snapshot counts, whichever came first');
});
