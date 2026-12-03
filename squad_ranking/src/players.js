/**
 * The data: one file per player (`data/players/<uid>.json`), holding that player's last `HISTORY_DAYS` days. Pure: this
 * module knows the file's text and the rules, `store.js` reads and writes the files.
 *
 * In memory a player is `{ uid, rank, names: [[fromDate, name]], days: [{ date, squads }] }`, `days` oldest first:
 * a day is an entry of its date because the player was on that day's roster; `squads` is their list (`[]`: the tracker
 * knows none) or `null` when their profile could not be read that day (present, squads unknown). A squad is
 * `{ slot, power, soldiers, soldier_load, seen_at, heroes }` (see `snapshot.js`), `names` is the name history
 * (the name in force on a day is the last one from a date up to it).
 *
 * In the file the squads are compact arrays, and a day whose squads equal the last known ones (the newest earlier day
 * that has squads, a failed day in between doesn't count) is just `"="`, which is most days, as the tracker only learns a
 * squad when it sees it on the map:
 *
 *   { "uid": 1, "name": "Anna", "rank": "R4", "names": [["2026-12-04", "Anna"]], "days": [
 *       ["2026-12-04", [[1, 34826194, 2325, 2325, 1796222329, [[50010, 150, 50, 5, 0, 68, 32, 10]]]]],
 *       ["2026-12-05", "="], ["2026-12-06", null] ] }
 *
 * A day that isn't `"="` lists every squad it has, so a squad that disappeared is as expressible as a new one; but one
 * that is exactly as in the last known day (same might, soldiers, sighting and heroes) is only `[slot]`, since the
 * heroes are most of its text. A file never depends on another. Dropping old days is done on the expanded days and
 * encoded again afterwards, so the first day with squads of a file is always written out in full.
 */
import { HISTORY_DAYS } from './config.js';
import { dayNumber } from './dates.js';

const HERO_FIELDS = ['id', 'lv', 'star', 'q', 'awaken', 'honor', 'ue', 'tier'];

const encodeSquad = (squad) => [
    squad.slot,
    squad.power,
    squad.soldiers,
    squad.soldier_load,
    squad.seen_at,
    squad.heroes.map((hero) => HERO_FIELDS.map((field) => hero[field])),
];

const decodeSquad = ([slot, power, soldiers, soldier_load, seen_at, heroes]) => ({
    slot,
    power,
    soldiers,
    soldier_load,
    seen_at,
    heroes: heroes.map((values) => Object.fromEntries(HERO_FIELDS.map((field, index) => [field, values[index]]))),
});

/** The name in force on `date`: the last one from a date up to it, else the first (the history may start later). */
export function nameOn(player, date) {
    const from = player.names.findLast(([start]) => start <= date);
    return (from ?? player.names[0])[1];
}

/** The player's newest name. */
export const currentName = (player) => player.names.at(-1)[1];

/** The text of a player's file. */
export function formatPlayer(player) {
    let lastText = null; // the text of the last known squads...
    let lastBySlot = new Map(); // ...and of each of them, by slot
    const rows = player.days.map(({ date, squads }) => {
        if (squads === null) return [date, null];
        const encoded = squads.map(encodeSquad);
        const text = JSON.stringify(encoded);
        if (text === lastText) return [date, '='];
        // a squad that is as it was is only its slot: the heroes are most of a squad's text
        const written = encoded.map((one) => (lastBySlot.get(one[0]) === JSON.stringify(one) ? [one[0]] : one));
        lastText = text;
        lastBySlot = new Map(encoded.map((one) => [one[0], JSON.stringify(one)]));
        return [date, written];
    });
    const body = rows.map((row) => `    ${JSON.stringify(row)}`).join(',\n');
    return (
        `{\n  "uid": ${player.uid},\n  "name": ${JSON.stringify(currentName(player))},\n` +
        `  "rank": ${JSON.stringify(player.rank)},\n  "names": ${JSON.stringify(player.names)},\n` +
        `  "days": [\n${body}\n  ]\n}\n`
    );
}

/** A player from the text of their file; `where` names the file in an error. */
export function parsePlayer(text, where) {
    const file = JSON.parse(text);
    let last;
    const days = file.days.map(([date, value]) => {
        if (value === null) return { date, squads: null };
        if (value === '=') {
            if (last === undefined) throw new Error(`${where}: "=" on ${date} has no squads before it`);
            return { date, squads: last };
        }
        const before = last;
        last = value.map((one) => {
            if (one.length > 1) return decodeSquad(one);
            const same = before?.find((squad) => squad.slot === one[0]);
            if (!same) throw new Error(`${where}: slot ${one[0]} on ${date} is "as before" but wasn't there`);
            return same;
        });
        return { date, squads: last };
    });
    return { uid: file.uid, rank: file.rank ?? null, names: file.names, days };
}

/** The player without the days before `firstDay` (a day number); the name in force on that day stays. */
function trimmed(player, firstDay) {
    const days = player.days.filter((day) => dayNumber(day.date) >= firstDay);
    const inForce = player.names.findLastIndex(([start]) => dayNumber(start) <= firstDay);
    return { ...player, days, names: player.names.slice(Math.max(inForce, 0)) };
}

/**
 * The players after a snapshot: every member of its roster gets that day (a rerun on the same day replaces it), their
 * name history and rank follow the roster; then every player, members or not, loses the days older than `HISTORY_DAYS`
 * and a player left with no day is dropped. Returns `{ players, removed }` (a new Map, the uids dropped); the input
 * isn't changed.
 */
export function applySnapshot(players, snapshot) {
    const next = new Map(players);
    for (const member of snapshot.members) {
        const old = players.get(member.uid) ?? { uid: member.uid, rank: null, names: [], days: [] };
        const days = [...old.days.filter((day) => day.date !== snapshot.date), { date: snapshot.date, squads: member.squads }];
        days.sort((a, b) => (a.date < b.date ? -1 : 1));
        // a rerun on the same day may rename again: that day's entry is replaced, not stacked
        const names = old.names.filter(([from]) => from !== snapshot.date);
        if (names.length === 0 || names.at(-1)[1] !== member.name) names.push([snapshot.date, member.name]);
        next.set(member.uid, { uid: member.uid, rank: member.rank ?? old.rank, names, days });
    }
    const firstDay = dayNumber(snapshot.date) - HISTORY_DAYS + 1;
    const removed = [];
    for (const [uid, player] of next) {
        const kept = trimmed(player, firstDay);
        if (kept.days.length === 0) {
            next.delete(uid);
            removed.push(uid);
        } else {
            next.set(uid, kept);
        }
    }
    return { players: next, removed };
}

/**
 * The day by day snapshots the table is built from: for every date any player has, who was on the roster then, with
 * the name in force that day, their rank (the newest known) and their squads. `meta` (the newest run's `meta.json`)
 * gives that day its fetch time.
 */
export function snapshotsFromPlayers(players, meta) {
    const byDate = new Map();
    for (const player of players.values()) {
        for (const { date, squads } of player.days) {
            if (!byDate.has(date)) byDate.set(date, []);
            byDate.get(date).push({ uid: player.uid, name: nameOn(player, date), rank: player.rank, squads });
        }
    }
    return [...byDate.keys()].sort().map((date) => ({
        date,
        fetched_at: meta?.date === date ? meta.fetched_at : null,
        members: byDate.get(date),
    }));
}
