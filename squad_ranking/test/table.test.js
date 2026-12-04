import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTable } from '../src/table.js';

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

test('a squad counts with its highest might of the last 7 days, so a dip does not cost a rank', () => {
    const table = buildTable([
        day('2026-12-01', [withMights(1, 'Anna', [30])]),
        day('2026-12-02', [withMights(1, 'Anna', [20])]),
    ]);
    assert.equal(rowOf(table, 1).total, 30);
});

test('the window is 7 days: a value counts on its 7th day and drops out on the next', () => {
    const files = [day('2026-12-01', [withMights(1, 'Anna', [30])])];
    for (const date of ['2026-12-02', '2026-12-07', '2026-12-08']) files.push(day(date, [withMights(1, 'Anna', [20])]));
    const at = (last) => rowOf(buildTable(files.filter((file) => file.date <= last)), 1).total;
    assert.equal(at('2026-12-07'), 30); // the 1st is 6 days old
    assert.equal(at('2026-12-08'), 20); // 7 days old: the lasting drop shows now
});

test('the window is per slot, and a later snapshot wins a tie', () => {
    const table = buildTable([
        day('2026-12-01', [member(1, 'Anna', [squad(1, 30, { seen_at: 1 }), squad(2, 10, { seen_at: 1 })])]),
        day('2026-12-02', [member(1, 'Anna', [squad(1, 30, { seen_at: 2 }), squad(2, 25, { seen_at: 1 })])]),
    ]);
    assert.equal(rowOf(table, 1).total, 55);
    assert.equal(table.players[0].slots[0].seen_at, 2);
    assert.equal(rowOf(table, 1).seenAt, 2);
});

test('a failed profile (squads null) keeps the member in the list and adds nothing to the window', () => {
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
    assert.deepEqual(table.former, [{ uid: 1, name: 'Anna', rank: 'R1', avatar: null, lastDate: '2026-12-01', squads: [30, 20, 10], squadNumbers: [1, 2, 3], total: 60 }]);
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
        { date: '2026-12-01', member: true, place: 2, total: 30, squads: [30, null, null] },
        { date: '2026-12-02', member: true, place: 1, total: 55, squads: [30, 25, null] },
    ]);
    assert.equal(table.fetchedAt, '2026-12-02T03:30:00Z');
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
    assert.equal(rowOf(buildTable(files), 1).total, 30);
});
