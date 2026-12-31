/**
 * The squad ranking's history in D1 (tables of migrations/0006_squads.sql), kept for good. The page shows the last `HISTORY_DAYS` days,
 * and that is only a query: `playerFiles` builds the files of `public/squads/players.js` for the days from `windowStart` on, and nothing
 * is ever deleted (a leaver stays in the tables; their file simply has no day in the window).
 *
 *   squad_members   one row per player: what is kept once (the highest VIP, level and troop tier, the newest rank, avatar and castle skin) and their newest day
 *   squad_names     the name history
 *   squad_days      a row per player and day they were on a roster; `failed` where the profile could not be read (present, squads unknown)
 *   squad_readings  a squad's state from `from_date` on, written only when it changes (the tracker learns a squad when it sees it on the
 *                   map, so most days write none): a slot's squad on a day is its newest row up to that day, or none where that row is `gone`
 *
 * Writing is incremental: `saveDay` reads what the players' last known state was before the day, and writes only what the day changes, in
 * one batch. Running the same day again replaces that day's rows (a name, a squad or a failed read may differ the second time). A day is
 * only ever added after the newest one; nothing here repairs a day written out of order.
 */
import { HISTORY_DAYS } from '../../../public/squads/config.js';
import { decodeSquad, encodeSquad, formatPlayer, highest } from '../../../public/squads/players.js';

const DAY_MS = 86_400_000;

/** The first day (`YYYY-MM-DD`) of the window that ends on `date`: `HISTORY_DAYS` days, `date` included. */
export const windowStart = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - (HISTORY_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);

/** A squad as the columns of `squad_readings` after the slot: `[power, soldier_load, troop_tier, seen_at, heroes (text)]`. */
function columns(squad) {
    const [, power, load, seenAt, heroes, tier] = encodeSquad(squad);
    return [power, load, tier, seenAt, JSON.stringify(heroes)];
}

/** What tells two states of a squad apart. */
const keyOf = (values) => JSON.stringify(values);

/**
 * What a day's squads change against the state before it: `state` is a Map of slot to the key of the slot's squad (no entry for none).
 * Returns `{ put: [{ slot, values }], gone: [slot] }` and leaves `state` as it is after the day.
 */
function diff(state, squads) {
    const put = [];
    const seen = new Set();
    for (const squad of squads) {
        seen.add(squad.slot);
        const values = columns(squad);
        const key = keyOf(values);
        if (state.get(squad.slot) !== key) put.push({ slot: squad.slot, values });
        state.set(squad.slot, key);
    }
    const gone = [...state.keys()].filter((slot) => !seen.has(slot));
    for (const slot of gone) state.delete(slot);
    return { put, gone };
}

const memberSql = `INSERT INTO squad_members (uid, rank, vip, level, avatar_url, skin_id, troop_tier, last_date) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
    ON CONFLICT (uid) DO UPDATE SET rank = excluded.rank, vip = excluded.vip, level = excluded.level, avatar_url = excluded.avatar_url,
    skin_id = excluded.skin_id, troop_tier = excluded.troop_tier, last_date = excluded.last_date`;
const nameSql = 'INSERT OR REPLACE INTO squad_names (uid, from_date, name) VALUES (?1, ?2, ?3)';
const daySql = 'INSERT OR REPLACE INTO squad_days (uid, date, failed) VALUES (?1, ?2, ?3)';
const putSql = `INSERT OR REPLACE INTO squad_readings (uid, slot, from_date, gone, power, soldier_load, troop_tier, seen_at, heroes)
    VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?8)`;
const goneSql = 'INSERT OR REPLACE INTO squad_readings (uid, slot, from_date, gone) VALUES (?1, ?2, ?3, 1)';

/** The statements that write one player's day: `prior` is what they were before it (`{ member, name, state }`). */
function dayStatements(db, prior, date, member) {
    const old = prior.member;
    const statements = [
        db
            .prepare(memberSql)
            .bind(
                member.uid,
                member.rank ?? old?.rank ?? null,
                highest(old?.vip, member.vip),
                highest(old?.level, member.level),
                member.avatar_url ?? old?.avatar_url ?? null,
                member.skin_id ?? old?.skin_id ?? null,
                highest(old?.troop_tier, member.troop_tier),
                old && old.last_date > date ? old.last_date : date,
            ),
        // a rerun of the day replaces what it wrote the first time
        db.prepare('DELETE FROM squad_names WHERE uid = ?1 AND from_date = ?2').bind(member.uid, date),
        db.prepare('DELETE FROM squad_readings WHERE uid = ?1 AND from_date = ?2').bind(member.uid, date),
        db.prepare(daySql).bind(member.uid, date, member.squads === null ? 1 : 0),
    ];
    if (prior.name !== member.name) statements.push(db.prepare(nameSql).bind(member.uid, date, member.name));
    if (member.squads !== null) {
        const { put, gone } = diff(new Map(prior.state), member.squads);
        for (const { slot, values } of put) statements.push(db.prepare(putSql).bind(member.uid, slot, date, ...values));
        for (const slot of gone) statements.push(db.prepare(goneSql).bind(member.uid, slot, date));
    }
    return statements;
}

/** What the players in `uids` were before `date`: `Map(uid -> { member, name, state })`, `state` a Map of slot to the key of the slot's squad. */
async function priorOf(db, date, uids) {
    const ids = JSON.stringify(uids);
    const [members, names, readings] = await Promise.all([
        db.prepare('SELECT * FROM squad_members WHERE uid IN (SELECT value FROM json_each(?1))').bind(ids).all(),
        db
            .prepare(
                `SELECT n.uid, n.name FROM squad_names n WHERE n.uid IN (SELECT value FROM json_each(?1)) AND n.from_date =
                 (SELECT MAX(from_date) FROM squad_names WHERE uid = n.uid AND from_date < ?2)`,
            )
            .bind(ids, date)
            .all(),
        db
            .prepare(
                `SELECT r.uid, r.slot, r.gone, r.power, r.soldier_load, r.troop_tier, r.seen_at, r.heroes FROM squad_readings r
                 WHERE r.uid IN (SELECT value FROM json_each(?1)) AND r.from_date =
                 (SELECT MAX(from_date) FROM squad_readings WHERE uid = r.uid AND slot = r.slot AND from_date < ?2)`,
            )
            .bind(ids, date)
            .all(),
    ]);
    const known = new Map(uids.map((uid) => [uid, { member: null, name: null, state: new Map() }]));
    for (const row of members.results) known.get(row.uid).member = row;
    for (const row of names.results) known.get(row.uid).name = row.name;
    for (const row of readings.results) {
        if (!row.gone) known.get(row.uid).state.set(row.slot, keyOf([row.power, row.soldier_load, row.troop_tier, row.seen_at, row.heroes]));
    }
    return known;
}

/**
 * Writes `date` for these members (`{ uid, name, rank, vip, level, avatar_url, skin_id, troop_tier, squads }`, `squads` null where the
 * profile could not be read, see snapshot.js) in one batch. A player's `vip`, `level` and `troop_tier` are the highest ever seen, their
 * avatar and skin the latest; a value the snapshot lacks never overwrites one.
 */
export async function saveDay(db, date, members) {
    if (!members.length) return;
    const known = await priorOf(db, date, members.map((member) => member.uid));
    await db.batch(members.flatMap((member) => dayStatements(db, known.get(member.uid), date, member)));
}

/**
 * The statements that write a whole player, `{ uid, rank, vip, level, avatar_url, skin_id, troop_tier, names: [[from, name]], days: [{ date,
 * squads }] }` (public/squads/players.js), as the days would have been saved one by one. For the mock database and for tests.
 */
export function importStatements(db, player) {
    const statements = [
        db
            .prepare(memberSql)
            .bind(player.uid, player.rank, player.vip, player.level, player.avatar_url, player.skin_id, player.troop_tier, player.days.at(-1).date),
        ...player.names.map(([from, name]) => db.prepare(nameSql).bind(player.uid, from, name)),
    ];
    const state = new Map();
    for (const { date, squads } of player.days) {
        statements.push(db.prepare(daySql).bind(player.uid, date, squads === null ? 1 : 0));
        if (squads === null) continue;
        const { put, gone } = diff(state, squads);
        for (const { slot, values } of put) statements.push(db.prepare(putSql).bind(player.uid, slot, date, ...values));
        for (const slot of gone) statements.push(db.prepare(goneSql).bind(player.uid, slot, date));
    }
    return statements;
}

/**
 * The players with a day from `start` on, as `playerFromFile` has them (days oldest first, the squads as they stood each day), from the
 * rows `playerRows` read.
 */
export function playersFromRows({ members, names, days, readings }, start) {
    const by = (rows) => {
        const map = new Map();
        for (const row of rows) (map.get(row.uid) ?? map.set(row.uid, []).get(row.uid)).push(row);
        return map;
    };
    const namesOf = by(names);
    const daysOf = by(days);
    const readingsOf = by(readings);
    return members.map((member) => {
        const history = (namesOf.get(member.uid) ?? []).map((row) => [row.from_date, row.name]);
        // the name in force on the first day of the window stays, the ones before it go (as `nameOn` finds a name)
        const inForce = Math.max(history.findLastIndex(([from]) => from <= start), 0);
        const pending = readingsOf.get(member.uid) ?? [];
        const stateOf = new Map(); // slot -> the squad now standing
        let next = 0;
        return {
            uid: member.uid,
            rank: member.rank,
            vip: member.vip,
            level: member.level,
            avatar_url: member.avatar_url,
            skin_id: member.skin_id,
            troop_tier: member.troop_tier,
            names: history.slice(inForce),
            days: (daysOf.get(member.uid) ?? []).map(({ date, failed }) => {
                for (; next < pending.length && pending[next].from_date <= date; next++) {
                    const row = pending[next];
                    if (row.gone) stateOf.delete(row.slot);
                    else stateOf.set(row.slot, decodeSquad([row.slot, row.power, row.soldier_load, row.seen_at, JSON.parse(row.heroes), row.troop_tier]));
                }
                return { date, squads: failed ? null : [...stateOf.values()].sort((a, b) => a.slot - b.slot) };
            }),
        };
    });
}

/** The rows of the players that have a day from `start` on. The readings are those from `start` on and, per slot, the newest before it (the state the window starts with). */
async function playerRows(db, start) {
    const inWindow = 'SELECT uid FROM squad_members WHERE last_date >= ?1';
    const [members, names, days, readings] = await Promise.all([
        db.prepare('SELECT * FROM squad_members WHERE last_date >= ?1 ORDER BY uid').bind(start).all(),
        db.prepare(`SELECT uid, from_date, name FROM squad_names WHERE uid IN (${inWindow}) ORDER BY uid, from_date`).bind(start).all(),
        db.prepare('SELECT uid, date, failed FROM squad_days WHERE date >= ?1 ORDER BY uid, date').bind(start).all(),
        db
            .prepare(
                `SELECT r.uid, r.slot, r.from_date, r.gone, r.power, r.soldier_load, r.troop_tier, r.seen_at, r.heroes FROM squad_readings r
                 WHERE r.uid IN (${inWindow}) AND (r.from_date >= ?1 OR r.from_date =
                 (SELECT MAX(from_date) FROM squad_readings WHERE uid = r.uid AND slot = r.slot AND from_date < ?1))
                 ORDER BY r.uid, r.from_date, r.slot`,
            )
            .bind(start)
            .all(),
    ]);
    return { members: members.results, names: names.results, days: days.results, readings: readings.results };
}

/** The files (texts, the format of public/squads/players.js) of the players with a day in the window that ends on `date`. */
export async function playerFiles(db, date) {
    const start = windowStart(date);
    return playersFromRows(await playerRows(db, start), start).map(formatPlayer);
}
