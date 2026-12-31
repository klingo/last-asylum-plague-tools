import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HISTORY_DAYS } from '../../public/squads/config.js';
import { currentName, formatPlayer, nameOn, parsePlayer, snapshotsFromPlayers } from '../../public/squads/players.js';
import { buildTable } from '../../public/squads/table.js';
import { playerFiles, saveDay, windowStart } from '../../src/tools/squads/store.js';
import { fakeD1 } from '../d1.js';

const hero = { id: 50010, lv: 150, star: 50, q: 5, awaken: 0, honor: 68, ue: 32, tier: 10 };
const squad = (slot, power, extra = {}) => ({ slot, power, soldier_load: 2305, troop_tier: 10, seen_at: 1796222329, heroes: [hero], ...extra });
const member = (uid, name, squads, rank = 'R1', extra = {}) => ({ uid, name, rank, squads, ...extra });
const snapshot = (date, members) => ({ date, fetched_at: `${date}T03:30:00Z`, members });
const dayAfter = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** What a player file remembers once, empty. */
const NOTHING_YET = { rank: null, vip: null, level: null, avatar_url: null, skin_id: null, troop_tier: null };

/**
 * Saves snapshots one after the other into the squad tables, as the daily runs do, and reads the players back as the page gets them
 * (the window that ends on the last snapshot's day, through the file text). Several calls with the same `db` continue its history.
 */
async function run(snapshots, db = fakeD1()) {
    for (const one of snapshots) await saveDay(db, one.date, one.members);
    const files = await playerFiles(db, snapshots.at(-1).date);
    const players = new Map(files.map((text) => parsePlayer(text, 'file')).map((player) => [player.uid, player]));
    return { players, db };
}

test('squads are written as compact arrays, an unchanged day as "=", a failed day as null', () => {
    const player = {
        uid: 7,
        rank: 'R4',
        vip: 14,
        level: 30,
        avatar_url: 'https://cdn.example/a.jpg',
        skin_id: 1014,
        troop_tier: 10,
        names: [['2026-12-01', 'Anna']],
        days: [
            { date: '2026-12-01', squads: [squad(1, 30), squad(2, 20)] },
            { date: '2026-12-02', squads: [squad(1, 30), squad(2, 20)] },
            { date: '2026-12-03', squads: null },
            { date: '2026-12-04', squads: [squad(1, 30), squad(2, 20)] }, // as before the failed day
            { date: '2026-12-05', squads: [squad(1, 31), squad(2, 20)] },
            { date: '2026-12-06', squads: [] },
            { date: '2026-12-07', squads: [] },
        ],
    };
    const text = formatPlayer(player);
    const rows = JSON.parse(text).days;
    assert.deepEqual(rows.map(([, value]) => (Array.isArray(value) ? 'squads' : value)), ['squads', '=', null, '=', 'squads', 'squads', '=']);
    assert.deepEqual(rows[0][1][0], [1, 30, 2305, 1796222329, [[50010, 150, 50, 5, 0, 68, 32, 10]], 10]);
    assert.equal(text.split('\n').filter((line) => line.startsWith('    [')).length, 7, 'one day per line');
    assert.match(
        text,
        /^\{\n {2}"uid": 7,\n {2}"name": "Anna",\n {2}"rank": "R4",\n {2}"vip": 14,\n {2}"level": 30,\n {2}"avatar_url": "https:\/\/cdn\.example\/a\.jpg",\n {2}"skin_id": 1014,\n {2}"troop_tier": 10,\n {2}"names":/,
    );
    assert.deepEqual(parsePlayer(text, 'x'), player);
});

test('on a changed day only the squads that changed are written out, the others are just their slot', () => {
    const player = {
        uid: 7,
        ...NOTHING_YET,
        names: [['2026-12-01', 'Anna']],
        days: [
            { date: '2026-12-01', squads: [squad(1, 30), squad(2, 20), squad(3, 10)] },
            { date: '2026-12-02', squads: [squad(1, 30), squad(2, 25), squad(3, 10)] }, // slot 2 changed
            { date: '2026-12-03', squads: null },
            { date: '2026-12-04', squads: [squad(2, 25), squad(3, 11), squad(4, 5)] }, // slot 1 gone, 3 changed, 4 new
        ],
    };
    const text = formatPlayer(player);
    const rows = JSON.parse(text).days;
    assert.deepEqual(rows[1][1].map((one) => one.length), [1, 6, 1]);
    assert.deepEqual(rows[3][1].map((one) => one.length), [1, 6, 6], 'a missing slot is expressed by leaving it out');
    assert.deepEqual(parsePlayer(text, 'x'), player);
});

test('a file written with the current soldier count (an older shape) still reads, and is written again in the current one', () => {
    const older = '{"uid":1,"name":"A","rank":"R2","names":[["2026-12-01","A"]],"days":[["2026-12-01",[[1,30,2000,2305,1796222329,[[50010,150,50,5,0,68,32,10]]]]],["2026-12-02","="],["2026-12-03",[[1],[2,20,2290,2305,5,[]]]]]}';
    const player = parsePlayer(older, 'players/1.json');
    assert.deepEqual(player.days[0].squads, [squad(1, 30, { troop_tier: null })], 'the current soldiers are skipped, the maximum is kept, the tier is unknown');
    assert.deepEqual(player.days[2].squads.map((one) => [one.slot, one.power, one.soldier_load]), [[1, 30, 2305], [2, 20, 2305]]);
    const rewritten = JSON.parse(formatPlayer(player)).days;
    assert.deepEqual(rewritten[0][1][0], [1, 30, 2305, 1796222329, [[50010, 150, 50, 5, 0, 68, 32, 10]], null]);
    assert.deepEqual(rewritten[2][1].map((one) => one.length), [1, 6]);
});

test('the three shapes of a squad array read: with the troop tier, without it, and with the current soldiers', () => {
    const read = (squadArray) => parsePlayer(JSON.stringify({ uid: 1, name: 'A', rank: null, names: [['2026-12-01', 'A']], days: [['2026-12-01', [squadArray]]] }), 'x').days[0].squads[0];
    const heroes = [[50010, 150, 50, 5, 0, 68, 32, 10]];
    assert.deepEqual([read([1, 30, 2305, 99, heroes, 9]).soldier_load, read([1, 30, 2305, 99, heroes, 9]).troop_tier, read([1, 30, 2305, 99, heroes, 9]).seen_at], [2305, 9, 99]);
    assert.deepEqual([read([1, 30, 2305, 99, heroes, null]).troop_tier, read([1, 30, 2305, 99, heroes, null]).seen_at], [null, 99]);
    assert.deepEqual([read([1, 30, 2305, 99, heroes]).soldier_load, read([1, 30, 2305, 99, heroes]).troop_tier, read([1, 30, 2305, 99, heroes]).seen_at], [2305, null, 99]);
    assert.deepEqual([read([1, 30, 2000, 2305, 99, heroes]).soldier_load, read([1, 30, 2000, 2305, 99, heroes]).troop_tier, read([1, 30, 2000, 2305, 99, heroes]).seen_at], [2305, null, 99]);
});

test('an "as before" squad with no such slot before it is a corrupt file and says which', () => {
    const text = '{"uid":1,"name":"A","rank":null,"names":[["2026-12-01","A"]],"days":[["2026-12-01",[[1,5,1,1,1,[]]]],["2026-12-02",[[1],[3]]]]}';
    assert.throws(() => parsePlayer(text, 'players/1.json'), /players\/1\.json: slot 3 on 2026-12-02/);
});

test('a day whose heroes differ is written out in full, even with the same might', () => {
    const player = {
        uid: 7,
        ...NOTHING_YET,
        names: [['2026-12-01', 'Anna']],
        days: [
            { date: '2026-12-01', squads: [squad(1, 30)] },
            { date: '2026-12-02', squads: [squad(1, 30, { heroes: [{ ...hero, lv: 151 }] })] },
        ],
    };
    assert.deepEqual(JSON.parse(formatPlayer(player)).days.map(([, value]) => value === '='), [false, false]);
});

test('a "=" with nothing before it is a corrupt file and says which', () => {
    const text = '{"uid":1,"name":"A","rank":null,"names":[["2026-12-01","A"]],"days":[["2026-12-01","="]]}';
    assert.throws(() => parsePlayer(text, 'players/1.json'), /players\/1\.json: "=" on 2026-12-01/);
});

test('the name in force on a day is the last one from a date up to it', () => {
    const player = { uid: 1, names: [['2026-12-03', 'Old'], ['2026-12-08', 'New']] };
    assert.equal(nameOn(player, '2026-12-01'), 'Old', 'before the history: the first');
    assert.equal(nameOn(player, '2026-12-07'), 'Old');
    assert.equal(nameOn(player, '2026-12-08'), 'New');
    assert.equal(currentName(player), 'New');
});

test('a snapshot adds a day for every member; a name change and a rank change follow the roster', async () => {
    const { players } = await run([
        snapshot('2026-12-01', [member(1, 'Anna', [squad(1, 30)], 'R2')]),
        snapshot('2026-12-02', [member(1, 'Anna', [squad(1, 30)], 'R2'), member(2, 'Bob', null)]),
        snapshot('2026-12-03', [member(1, 'Anna2', [squad(1, 31)], 'R4')]),
    ]);
    const anna = players.get(1);
    assert.deepEqual(anna.names, [['2026-12-01', 'Anna'], ['2026-12-03', 'Anna2']]);
    assert.equal(anna.rank, 'R4');
    assert.deepEqual(anna.days.map((day) => day.date), ['2026-12-01', '2026-12-02', '2026-12-03']);
    assert.deepEqual(players.get(2).days, [{ date: '2026-12-02', squads: null }], 'a failed read is a day with unknown squads');
});

test('vip, level and troop tier keep the highest value ever seen, the avatar the latest; a missing value overwrites nothing', async () => {
    const { players, db } = await run([
        snapshot('2026-12-01', [member(1, 'Anna', [squad(1, 30)], 'R1', { vip: 10, level: 25, avatar_url: 'https://cdn/a1.jpg', troop_tier: 8 })]),
        snapshot('2026-12-02', [member(1, 'Anna', [squad(1, 30)], 'R1', { vip: 9, level: 26, avatar_url: null, troop_tier: 10 })]),
        snapshot('2026-12-03', [member(1, 'Anna', null, 'R1', { vip: null, level: null, avatar_url: null, troop_tier: null })]), // a failed read
    ]);
    const anna = players.get(1);
    assert.deepEqual([anna.vip, anna.level, anna.troop_tier, anna.avatar_url], [10, 26, 10, 'https://cdn/a1.jpg']);

    const changed = await run([snapshot('2026-12-04', [member(1, 'Anna', [squad(1, 30)], 'R1', { avatar_url: 'https://cdn/a2.jpg' })])], db);
    assert.equal(changed.players.get(1).avatar_url, 'https://cdn/a2.jpg');
});

test('the castle skin is the latest one, whatever it was before; a missing skin overwrites nothing', async () => {
    const { players } = await run([
        snapshot('2026-12-01', [member(1, 'Anna', [squad(1, 30)], 'R1', { skin_id: 1014 })]),
        snapshot('2026-12-02', [member(1, 'Anna', [squad(1, 30)], 'R1', { skin_id: 1003 })]), // a different skin: not the highest id, the latest
        snapshot('2026-12-03', [member(1, 'Anna', null, 'R1', { skin_id: null })]), // a failed read
    ]);
    assert.equal(players.get(1).skin_id, 1003);
});

test('a player nobody has data for yet has null for all of them', async () => {
    const { players } = await run([snapshot('2026-12-01', [member(1, 'Anna', null)])]);
    const anna = players.get(1);
    assert.deepEqual([anna.vip, anna.level, anna.troop_tier, anna.avatar_url], [null, null, null, null]);
});

test('the highest troop tier outlives the history: it stays when the days that showed it are trimmed', async () => {
    const snapshots = [snapshot('2026-06-01', [member(1, 'Anna', [squad(1, 30)], 'R1', { vip: 12, level: 28, troop_tier: 10 })])];
    for (let index = 1; index <= HISTORY_DAYS + 5; index++) {
        snapshots.push(snapshot(dayAfter('2026-06-01', index), [member(1, 'Anna', [squad(1, 30)], 'R1', { vip: 12, level: 28, troop_tier: 7 })]));
    }
    const anna = (await run(snapshots)).players.get(1);
    assert.equal(anna.days[0].date > '2026-06-01', true, 'the first day is gone');
    assert.deepEqual([anna.vip, anna.level, anna.troop_tier], [12, 28, 10]);
});

test('a rerun on the same day replaces that day instead of adding a second one', async () => {
    const { players } = await run([
        snapshot('2026-12-01', [member(1, 'Anna', [squad(1, 30)])]),
        snapshot('2026-12-01', [member(1, 'Anna2', [squad(1, 35)])]),
    ]);
    assert.equal(players.get(1).days.length, 1);
    assert.equal(players.get(1).days[0].squads[0].power, 35);
    assert.deepEqual(players.get(1).names, [['2026-12-01', 'Anna2']]);
});

test(`the file shows the last ${HISTORY_DAYS} days: older days are only left out of it, the name in force stays, the first day is written in full`, async () => {
    const snapshots = [];
    for (let index = 0; index < HISTORY_DAYS + 20; index++) {
        const date = dayAfter('2026-09-01', index);
        // renamed on day 10 (dropped by the trimming) and on day 60 (kept); the squads never change
        snapshots.push(snapshot(date, [member(1, index >= 60 ? 'Third' : index >= 10 ? 'Second' : 'First', [squad(1, 30)])]));
    }
    const { players, db } = await run(snapshots);
    const anna = players.get(1);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM squad_days').get().n, HISTORY_DAYS + 20, 'every day is still in the database');
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM squad_names').get().n, 3);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM squad_readings').get().n, 1, 'an unchanged squad is written once');
    assert.equal(anna.days.length, HISTORY_DAYS);
    assert.equal(anna.days.at(-1).date, snapshots.at(-1).date);
    assert.equal(anna.days[0].date, snapshots[20].date);
    assert.deepEqual(anna.names.map(([, name]) => name), ['Second', 'Third']);
    const rows = JSON.parse(formatPlayer(anna)).days;
    assert.ok(Array.isArray(rows[0][1]), 'the oldest kept day has its squads in full, nothing before it to refer to');
    assert.equal(rows.filter(([, value]) => value === '=').length, HISTORY_DAYS - 1);
});

test('a leaver is in the file for the history window after their last day, then left out of it, and stays in the database', async () => {
    const first = '2026-09-01';
    const snapshots = [snapshot(first, [member(1, 'Anna', [squad(1, 30)]), member(2, 'Bob', [squad(1, 20)])])];
    for (let index = 1; index <= HISTORY_DAYS; index++) snapshots.push(snapshot(dayAfter(first, index), [member(2, 'Bob', [squad(1, 20)])]));

    const lastKept = await run(snapshots.slice(0, HISTORY_DAYS)); // the day HISTORY_DAYS - 1 after Anna's last day
    assert.ok(lastKept.players.has(1));
    const gone = await run(snapshots); // HISTORY_DAYS days after
    assert.equal(gone.players.has(1), false);
    assert.ok(gone.players.has(2));
    assert.equal(gone.db.sqlite.prepare('SELECT COUNT(*) AS n FROM squad_days WHERE uid = 1').get().n, 1, 'their day is kept');
    assert.equal(gone.db.sqlite.prepare('SELECT COUNT(*) AS n FROM squad_members WHERE uid = 1').get().n, 1);
    // back after a long time: the file shows them again with the day they have now, the old one stays out of the window
    const back = await run([snapshot(dayAfter(first, HISTORY_DAYS + 1), [member(1, 'Anna', [squad(1, 31)])])], gone.db);
    assert.deepEqual(back.players.get(1).days.map((day) => day.date), [dayAfter(first, HISTORY_DAYS + 1)]);
});

test('a member who comes back continues their file, the days away are missing from it', async () => {
    const { players } = await run([
        snapshot('2026-12-01', [member(1, 'Anna', [squad(1, 30)]), member(2, 'Bob', [squad(1, 20)])]),
        snapshot('2026-12-02', [member(2, 'Bob', [squad(1, 20)])]),
        snapshot('2026-12-03', [member(1, 'Anna', [squad(1, 30)]), member(2, 'Bob', [squad(1, 20)])]),
    ]);
    assert.deepEqual(players.get(1).days.map((day) => day.date), ['2026-12-01', '2026-12-03']);
    const snapshots = snapshotsFromPlayers(players, null);
    assert.deepEqual(snapshots.map((day) => [day.date, day.members.map((one) => one.uid).sort()]), [
        ['2026-12-01', [1, 2]],
        ['2026-12-02', [2]],
        ['2026-12-03', [1, 2]],
    ]);
});

test('the snapshots rebuilt from the players carry the VIP, level, castle skin and troop tier of each', async () => {
    const { players } = await run([snapshot('2026-12-01', [member(1, 'Anna', [squad(1, 30)], 'R1', { vip: 14, level: 30, skin_id: 1014, troop_tier: 10 })])]);
    const [day] = snapshotsFromPlayers(players, null);
    assert.deepEqual([day.members[0].vip, day.members[0].level, day.members[0].skin_id, day.members[0].troop_tier], [14, 30, 1014, 10]);
});

test('the snapshots rebuilt from the players carry the newest avatar of each', async () => {
    const { players } = await run([
        snapshot('2026-12-01', [member(1, 'Anna', [squad(1, 30)], 'R1', { avatar_url: 'https://cdn/a1.jpg' })]),
        snapshot('2026-12-02', [member(1, 'Anna', [squad(1, 30)], 'R1', { avatar_url: 'https://cdn/a2.jpg' })]),
    ]);
    assert.deepEqual(snapshotsFromPlayers(players, null).map((day) => day.members[0].avatar_url), ['https://cdn/a2.jpg', 'https://cdn/a2.jpg']);
});

test('the snapshots rebuilt from the players have the name of each day and the fetch time of the newest run only', async () => {
    const { players } = await run([
        snapshot('2026-12-01', [member(1, 'Old', [squad(1, 30)])]),
        snapshot('2026-12-02', [member(1, 'New', [squad(1, 30)])]),
    ]);
    const snapshots = snapshotsFromPlayers(players, { date: '2026-12-02', fetched_at: '2026-12-02T03:31:00Z' });
    assert.deepEqual(snapshots.map((day) => [day.date, day.members[0].name, day.fetched_at]), [
        ['2026-12-01', 'Old', null],
        ['2026-12-02', 'New', '2026-12-02T03:31:00Z'],
    ]);
    assert.equal(snapshots[1].members[0].squads[0].power, 30);
});

test('the table from the stored players is the one from the snapshots themselves (130 days, saved day by day)', async () => {
    let seed = 11;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const state = new Map(); // the tracker's squads per uid
    const snapshots = [];
    for (let index = 0; index < 130; index++) {
        const date = dayAfter('2026-07-01', index);
        const members = [];
        for (let uid = 1; uid <= 9; uid++) {
            if (uid === 8 && index > 40 && index < 70) continue; // away for a while
            if (uid === 9 && index > 100) continue; // leaves for good
            if (!state.has(uid)) state.set(uid, [1, 2, 3, 4].map((slot) => squad(slot, 10_000_000 + random() * 30_000_000)));
            if (random() < 0.3) {
                const slot = Math.floor(random() * 4);
                state.get(uid)[slot] = squad(slot + 1, 10_000_000 + random() * 30_000_000, { seen_at: 1796000000 + index });
            }
            const name = uid === 3 && index > 50 ? 'Renamed' : `Player${uid}`;
            members.push(member(uid, name, random() < 0.1 ? null : state.get(uid), index > 60 && uid < 3 ? 'R4' : 'R2'));
        }
        snapshots.push(snapshot(date, members));
    }
    const { players } = await run(snapshots);
    assert.ok([...players.values()].every((player) => player.days.length <= HISTORY_DAYS));
    const stored = buildTable(snapshotsFromPlayers(players, { date: snapshots.at(-1).date, fetched_at: snapshots.at(-1).fetched_at }));
    const direct = buildTable(snapshots);
    assert.deepEqual(stored.members, direct.members);
    assert.equal(stored.compareDate, direct.compareDate);
    assert.ok(players.has(9), 'a player who left 29 days ago still has a file');
    assert.deepEqual(
        stored.former.map((row) => row.uid),
        direct.former.map((row) => row.uid),
    );
});

test('what the tables hold is what was saved, day for day: squads as they stood, failed days, squads that appear and vanish', async () => {
    const snapshots = [
        snapshot('2026-12-01', [member(1, 'Anna', [squad(1, 30), squad(2, 20), squad(3, 10)])]),
        snapshot('2026-12-02', [member(1, 'Anna', [squad(1, 30), squad(2, 25), squad(3, 10)])]), // slot 2 changed
        snapshot('2026-12-03', [member(1, 'Anna', null)]), // failed
        snapshot('2026-12-04', [member(1, 'Anna', [squad(2, 25), squad(3, 11), squad(4, 5)])]), // slot 1 gone, 3 changed, 4 new
        snapshot('2026-12-05', [member(1, 'Anna', [])]), // none known
        snapshot('2026-12-06', [member(1, 'Anna', [squad(1, 30)])]), // slot 1 again, as it was before it went
    ];
    const { players, db } = await run(snapshots);
    assert.deepEqual(
        players.get(1).days.map((day) => (day.squads === null ? null : day.squads.map((one) => [one.slot, one.power]))),
        snapshots.map((one) => (one.members[0].squads === null ? null : one.members[0].squads.map((one) => [one.slot, one.power]))),
    );
    // 3 + 1 (slot 2) + 2 (slot 3 and 4) + 1 gone (slot 1) + 3 gone (day 5) + 1 (slot 1 back)
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM squad_readings').get().n, 11);
});

test('a day written twice (a rerun) is the second one, also for a squad, a name and a failed read', async () => {
    const { players, db } = await run([
        snapshot('2026-12-01', [member(1, 'Anna', [squad(1, 30), squad(2, 20)])]),
        snapshot('2026-12-02', [member(1, 'Anna2', null)]),
        snapshot('2026-12-02', [member(1, 'Anna', [squad(1, 30), squad(2, 22)])]), // the profile could be read the second time, and the name is the old one again
        snapshot('2026-12-02', [member(1, 'Anna', [squad(1, 30), squad(2, 22)])]), // the same again changes nothing
    ]);
    const anna = players.get(1);
    assert.deepEqual(anna.days.map((day) => day.squads?.map((one) => one.power)), [[30, 20], [30, 22]]);
    assert.deepEqual(anna.names, [['2026-12-01', 'Anna']]);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM squad_readings').get().n, 3);
});

test('the window starts HISTORY_DAYS - 1 days before the newest day, with the squads that stood then even if they were set long before', async () => {
    const snapshots = [snapshot('2026-01-01', [member(1, 'Anna', [squad(1, 30), squad(2, 20)])])];
    for (let index = 1; index <= 200; index++) snapshots.push(snapshot(dayAfter('2026-01-01', index), [member(1, 'Anna', [squad(1, 30), squad(2, index >= 50 ? 21 : 20)])]));
    const { players } = await run(snapshots);
    const days = players.get(1).days;
    assert.equal(days.length, HISTORY_DAYS);
    assert.deepEqual(days[0].squads.map((one) => one.power), [30, 21], 'the squads of the first day of the window were set on day 50, before it');
    assert.equal(windowStart('2026-12-04'), '2026-09-06');
});
