/**
 * The ranking from the daily snapshots (pure: no I/O, no DOM). `buildTable(snapshots)` is all the page shows. The
 * snapshots are rebuilt from the players' files (`players.snapshotsFromPlayers`), so they reach back `HISTORY_DAYS` days.
 *
 * - A player is their `uid`: a rename keeps the history (the newest name is shown, the earlier ones are listed).
 * - On a day, each squad slot counts with its highest might of the player's snapshots in the last `WINDOW_DAYS` days
 *   (today included), so a squad that is temporarily weaker (heroes moved away, soldiers lost) doesn't cost a rank; a
 *   lasting drop shows once the strong days leave the window. A later snapshot wins a tie. The strongest `TOP_SQUADS`
 *   of a player's squads (they have up to four) are ranked; their sum is the total.
 * - Places go by total, then name; a member with no squad data at all has no total and no place and comes last.
 * - The rank change and the might change compare with the newest snapshot at least `COMPARE_DAYS` days older than the
 *   newest (none yet while the data is younger: `null`). `change` is the places gained (negative: lost, 0: same) or
 *   `'new'` when the player wasn't a member then (a new member and a returning one alike).
 * - The members are the newest snapshot's roster. Everyone seen earlier and not in it is a former member; their history
 *   stays (for `HISTORY_DAYS` days after their last day, then their file is gone), and when they come back it
 *   continues, with the days away as gaps.
 * - A snapshot lists every member of that day's roster, even one whose profile could not be read (`squads: null`), so a
 *   failed read isn't a leave; it just adds no squads to the window.
 */
import { COMPARE_DAYS, TOP_SQUADS, WINDOW_DAYS } from './config.js';
import { dayNumber } from './dates.js';

/** A player's strongest squads' mights, `TOP_SQUADS` long, `null` where they have fewer. */
const padSquads = (top) => Array.from({ length: TOP_SQUADS }, (_, index) => top[index]?.power ?? null);

/** The squad numbers (the game's 1 to 4) of those strongest squads, in the same order: which squad each might is. */
const padNumbers = (top) => Array.from({ length: TOP_SQUADS }, (_, index) => top[index]?.slot ?? null);

/** Highest total first, those without one last; then by name (case-insensitive), then by uid. */
function compareRows(a, b) {
    if ((a.total === null) !== (b.total === null)) return a.total === null ? 1 : -1;
    if (a.total !== b.total) return b.total - a.total;
    const [nameA, nameB] = [a.name.toLowerCase(), b.name.toLowerCase()];
    if (nameA !== nameB) return nameA < nameB ? -1 : 1;
    return a.uid - b.uid;
}

/** The slots that count on `dayNo`, strongest first: per slot the highest might of the entries in the window. */
function effectiveSlots(entries, dayNo) {
    const best = new Map();
    for (let index = entries.length - 1; index >= 0; index--) {
        const age = dayNo - entries[index].dayNo;
        if (age < 0) continue;
        if (age >= WINDOW_DAYS) break;
        for (const squad of entries[index].squads ?? []) {
            // walking from the newest entry back, so the first one found wins a tie
            if (!best.has(squad.slot) || squad.power > best.get(squad.slot).power) best.set(squad.slot, squad);
        }
    }
    return [...best.values()].sort((a, b) => b.power - a.power || a.slot - b.slot);
}

/** One snapshot's members with what counts for them, ranked. */
function standing(snapshot, history) {
    const dayNo = dayNumber(snapshot.date);
    const rows = snapshot.members.map((member) => {
        const slots = effectiveSlots(history.get(member.uid), dayNo);
        const top = slots.slice(0, TOP_SQUADS);
        const total = top.length ? top.reduce((sum, squad) => sum + squad.power, 0) : null;
        const avatar = member.avatar_url ?? null;
        return {
            uid: member.uid,
            name: member.name,
            rank: member.rank ?? null,
            avatar,
            skinId: member.skin_id ?? null,
            vip: member.vip ?? null,
            level: member.level ?? null,
            troopTier: member.troop_tier ?? null,
            slots,
            top,
            total,
            place: null,
        };
    });
    rows.sort(compareRows);
    let place = 0;
    for (const row of rows) if (row.total !== null) row.place = ++place;
    return rows;
}

/** The places gained since the comparison snapshot; `'new'`, or `null` when there is nothing to compare. */
function changeOf(row, compared, before) {
    if (!compared || row.place === null) return null;
    if (before === undefined) return 'new';
    return before.place === null ? null : before.place - row.place;
}

/** The newest `seen_at` of the squads that count, or `null`. */
function newestSeen(top) {
    const seen = top.map((squad) => squad.seen_at).filter((time) => time != null);
    return seen.length ? Math.max(...seen) : null;
}

/** `{ date, fetchedAt, compareDate, members, former, players }` of the snapshots (any order); see the header. */
export function buildTable(snapshots) {
    const files = [...snapshots].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    if (files.length === 0) {
        return { date: null, fetchedAt: null, compareDate: null, members: [], former: [], players: [] };
    }

    const history = new Map();
    for (const file of files) {
        const dayNo = dayNumber(file.date);
        for (const member of file.members) {
            if (!history.has(member.uid)) history.set(member.uid, []);
            history.get(member.uid).push({ date: file.date, dayNo, name: member.name, squads: member.squads });
        }
    }
    const standings = files.map((file) => standing(file, history));
    const byUid = standings.map((rows) => new Map(rows.map((row) => [row.uid, row])));

    const newest = files.at(-1);
    const newestIndex = files.length - 1;
    const compareLimit = dayNumber(newest.date) - COMPARE_DAYS;
    const comparedIndex = files.findLastIndex((file) => dayNumber(file.date) <= compareLimit);
    const compared = comparedIndex >= 0 ? byUid[comparedIndex] : null;

    const members = standings[newestIndex].map((row) => {
        const before = compared?.get(row.uid);
        const mightChange = before && before.total !== null && row.total !== null ? row.total - before.total : null;
        return {
            uid: row.uid,
            name: row.name,
            rank: row.rank,
            avatar: row.avatar,
            place: row.place,
            change: changeOf(row, compared, before),
            squads: padSquads(row.top),
            squadNumbers: padNumbers(row.top),
            total: row.total,
            mightChange,
            seenAt: newestSeen(row.top),
        };
    });

    const former = [];
    const players = [];
    for (const [uid, entries] of history) {
        const first = entries[0].date;
        const last = entries.at(-1);
        const lastIndex = files.findIndex((file) => file.date === last.date);
        const lastRow = byUid[lastIndex].get(uid);
        const days = [];
        for (let index = files.findIndex((file) => file.date === first); index <= lastIndex; index++) {
            const row = byUid[index].get(uid);
            days.push({
                date: files[index].date,
                member: row !== undefined,
                place: row?.place ?? null,
                total: row?.total ?? null,
                squads: padSquads(row?.top ?? []),
            });
        }
        const earlier = [...new Set(entries.map((entry) => entry.name))].filter((name) => name !== last.name);
        players.push({
            uid,
            name: last.name,
            rank: lastRow.rank,
            // what the head of the details shows of the player: the avatar, castle skin, VIP, sanctuary level, highest troop tier
            avatar: lastRow.avatar,
            skinId: lastRow.skinId,
            vip: lastRow.vip,
            level: lastRow.level,
            troopTier: lastRow.troopTier,
            names: earlier,
            firstDate: first,
            lastDate: last.date,
            member: last.date === newest.date,
            days,
            // the player's actual squads (the game's squad 1 to 4), in that order; `counted`: one of the strongest ones
            slots: lastRow.slots
                .map((squad, index) => ({
                    slot: squad.slot,
                    power: squad.power,
                    soldier_load: squad.soldier_load,
                    troopTier: squad.troop_tier ?? null,
                    seen_at: squad.seen_at,
                    // what the squad cards show of a hero: the id (its picture), level, stars (the tracker counts five
                    // per star), quality (the frame) and awakening level; the rest of what is stored isn't published
                    heroes: squad.heroes.map(({ id, lv, star, q, awaken }) => ({ id, lv, star, q, awaken })),
                    counted: index < TOP_SQUADS,
                }))
                .sort((a, b) => a.slot - b.slot),
        });
        if (last.date !== newest.date) {
            former.push({
                uid,
                name: last.name,
                rank: lastRow.rank,
                avatar: lastRow.avatar,
                lastDate: last.date,
                squads: padSquads(lastRow.top),
                squadNumbers: padNumbers(lastRow.top),
                total: lastRow.total,
            });
        }
    }
    former.sort((a, b) => (a.lastDate < b.lastDate ? 1 : a.lastDate > b.lastDate ? -1 : compareRows(a, b)));

    return {
        date: newest.date,
        fetchedAt: newest.fetched_at ?? null,
        compareDate: comparedIndex >= 0 ? files[comparedIndex].date : null,
        members,
        former,
        players,
    };
}
