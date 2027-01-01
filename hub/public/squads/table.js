/**
 * The ranking from the daily snapshots (pure: no I/O, no DOM). `buildTable(snapshots)` is all the page shows. The
 * snapshots are rebuilt from the players' files (`players.snapshotsFromPlayers`), so they reach back `HISTORY_DAYS` days.
 *
 * - A player is their `uid`: a rename keeps the history (the newest name is shown, the earlier ones are listed).
 * - On a day, each squad slot counts with the latest information there is for it: the reading the tracker saw last (its
 *   `seen_at`; with the same sighting the newest snapshot). A might isn't assumed to only go up: gear moves between squads,
 *   so a squad that is seen again weaker is weaker from then on. (A squad the tracker hasn't seen again keeps its old
 *   reading, which is how the gear can be on two squads for a while: the tracker's gap, not ours to fix.) A slot that a
 *   later snapshot lacks keeps its latest reading (a player never loses a squad slot). The strongest `TOP_SQUADS` of a
 *   player's squads (they have up to four) are ranked; their sum is the total.
 * - Places go by total, then name; a member with no squad data at all has no total and no place and comes last.
 * - The rank change and the might change compare with the newest snapshot at least `COMPARE_DAYS` days older than the
 *   newest (none yet while the data is younger: `null`). `change` is the places gained (negative: lost, 0: same) or
 *   `'new'` when the player wasn't a member then (a new member and a returning one alike).
 * - The members are the newest snapshot's roster. Everyone seen earlier and not in it is a former member; their history
 *   stays (for `HISTORY_DAYS` days after their last day, then they are left out of the files), and when they come back it
 *   continues, with the days away as gaps.
 * - A snapshot lists every member of that day's roster, even one whose profile could not be read (`squads: null`), so a
 *   failed read isn't a leave; it just adds no squads (and neither does an empty list: that says nothing).
 * - A day (or a row) is `mixed` (`outdated` on a row) when a counted squad's reading may be out of date because gear moved to
 *   another squad and is then on both: its reading is more than `OUTDATED_HOURS` older than the player's newest, or the tracker
 *   read another squad of the player later that has one of the same heroes (a hero is in one squad at a time; this catches a move
 *   between readings minutes apart). **The ranking doesn't count such a day**: the player keeps the squads and total of their
 *   last day when no counted squad was, so a held day never holds an inflated sum (`heldDate`, for as long as it takes), and has
 *   no total, no place and comes last when there was none yet. The row's `outdated` marks both. The player's details keep the
 *   readings as they were: `days` (charts, day table) and `slots` (cards) are live, `mixed` marks the days the ranking held back.
 * - **A jump waits for a second sighting** (`count`): a squad whose reading rose by `JUMP_CONFIRM` (3M) or more over its recent peak
 *   (`PEAK_DAYS`), or fell by that much below what it counts with, isn't counted with that reading (no squad gains or loses that much
 *   between two readings by itself: it is gear moved between squads, which the tracker may have seen on one side only; of the
 *   drops that big on record, 31 of 37 were back by the next sighting) until the tracker sees the squad again (a newer `seen_at`) and
 *   the might is still there (`CONFIRM_SHARE`); a reading that came back counts as read. Until then the squad counts with its previous
 *   might (`rankPower`), the row's `pending` lists the squads that wait, and a day with one is `mixed`. The player's details show the
 *   reading as it is (`pending` on a card).
 * - The page can re-order the members by another value (`sortRows`: rank, sanctuary level, soldier tier, VIP); the places
 *   and changes stay the ones by total.
 */
import { COMPARE_DAYS, CONFIRM_SHARE, JUMP_CONFIRM, OUTDATED_HOURS, PEAK_DAYS, TOP_SQUADS } from './config.js';
import { dayNumber } from '../shell/chart.js';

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

/** The values the list can be sorted by (the page's sort buttons), and what each is for a row; `null`: the row has none. */
const SORT_VALUES = {
    rank: (row) => {
        const number = /^R(\d+)/.exec(row.rank ?? '');
        return number ? Number(number[1]) : null; // "R4 · Recruiter" is 4
    },
    level: (row) => row.level ?? null,
    troopTier: (row) => row.troopTier ?? null,
    vip: (row) => row.vip ?? null,
};

export const SORT_KEYS = Object.keys(SORT_VALUES);

/** A copy of `rows` with the highest `key` first (one of `SORT_KEYS`), those without one last; a tie keeps the order by total. */
export function sortRows(rows, key) {
    const value = SORT_VALUES[key];
    return [...rows].sort((a, b) => {
        const [x, y] = [value(a), value(b)];
        if ((x === null) !== (y === null)) return x === null ? 1 : -1;
        return x === y || x === null ? compareRows(a, b) : y - x;
    });
}

/**
 * What a slot counts with after a reading: its `counted` might (what the ranking uses) and whether the latest reading is a `pending`
 * jump. A rise of `JUMP_CONFIRM` or more over the squad's **recent peak** (the highest might it counted with in the last `PEAK_DAYS`
 * days, the current one included), or a drop of that much below what it counts with, waits (the counted might stays) until the
 * tracker sees the squad again (`newer`: a strictly newer `seen_at`) and the jump is still there; anything else counts as read, so a
 * jump that fell back is never counted. Measured against the peak, a squad that was down for a while and is back where it was counts
 * again at once: that is a restore, not a gain. A reading without a `seen_at` can't be confirmed later, so it counts as read.
 */
function count(state, squad, newer, dayNo) {
    const peak = Math.max(state.counted, ...state.recent.filter((one) => one.dayNo >= dayNo - PEAK_DAYS).map((one) => one.power));
    // which way the reading jumped: up against the recent peak, down against what the squad counts with
    const direction = squad.seen_at == null ? 0 : squad.power - peak >= JUMP_CONFIRM ? 1 : state.counted - squad.power >= JUMP_CONFIRM ? -1 : 0;
    // the next sighting confirms a waiting jump when it is still at `CONFIRM_SHARE` of it (up) or no more than as far from it (down)
    const confirms = state.pending && newer && state.direction === direction && (direction > 0 ? squad.power >= state.pendingPower * CONFIRM_SHARE : squad.power <= state.pendingPower * (2 - CONFIRM_SHARE));
    if (direction === 0 || confirms) {
        state.counted = squad.power;
        state.pending = false;
    } else {
        state.pending = true;
        state.direction = direction;
        state.pendingPower = squad.power;
    }
    state.recent = [...state.recent.filter((one) => one.dayNo >= dayNo - PEAK_DAYS), { dayNo, power: state.counted }];
}

/**
 * The squads of `dayNo`, strongest first by their reading: per slot the reading the tracker saw last (`seen_at`) in the entries up
 * to that day, the newest entry winning a tie; the entries are in date order. Each squad also has `rankPower`, the might the
 * ranking counts it with (its latest reading unless that is a jump still waiting for confirmation, see `count`), and `pending`.
 */
function effectiveSlots(entries, dayNo) {
    const slots = new Map();
    for (const entry of entries) {
        if (entry.dayNo > dayNo) break;
        for (const squad of entry.squads ?? []) {
            const known = slots.get(squad.slot);
            if (!known) {
                slots.set(squad.slot, { squad, counted: squad.power, pending: false, direction: 0, pendingPower: 0, recent: [{ dayNo: entry.dayNo, power: squad.power }] });
                continue;
            }
            const [seen, knownSeen] = [squad.seen_at ?? -Infinity, known.squad.seen_at ?? -Infinity];
            if (seen < knownSeen) continue;
            count(known, squad, seen > knownSeen, entry.dayNo);
            known.squad = squad;
        }
    }
    return [...slots.values()]
        .map(({ squad, counted, pending }) => ({ ...squad, rankPower: counted, pending }))
        .sort((a, b) => b.power - a.power || a.slot - b.slot);
}

/** Whether a reading is more than `OUTDATED_HOURS` older than the player's newest one (`newest`, a Unix time, or null). */
function isOutdated(squad, newest) {
    return squad.seen_at != null && newest != null && newest - squad.seen_at > OUTDATED_HOURS * 3600;
}

/**
 * Whether another squad of the player was read later and has one of the same heroes: a hero is in one squad at a time, so this
 * reading is out of date (the gear and heroes moved, and the tracker hasn't seen this squad since). Equal or missing sighting
 * times never decide.
 */
function isSuperseded(squad, slots) {
    if (squad.seen_at == null) return false;
    const mine = new Set(squad.heroes.map((hero) => hero.id));
    return slots.some((other) => other.slot !== squad.slot && other.seen_at != null && other.seen_at > squad.seen_at && other.heroes.some((hero) => mine.has(hero.id)));
}

/** Whether a reading can't be trusted as it is: older than the player's newest by `OUTDATED_HOURS`, or superseded. */
const isStale = (squad, slots, newest) => isOutdated(squad, newest) || isSuperseded(squad, slots);

/**
 * One snapshot's members with what counts for them, ranked. `held` (uid -> `{ top, total, date }`) is the last day a player's
 * counted squads were all recent; it is carried from one snapshot to the next, so call this in date order.
 */
function standing(snapshot, history, held) {
    const dayNo = dayNumber(snapshot.date);
    const rows = snapshot.members.map((member) => {
        const slots = effectiveSlots(history.get(member.uid), dayNo);
        const liveTop = slots.slice(0, TOP_SQUADS);
        const liveTotal = liveTop.length ? liveTop.reduce((sum, squad) => sum + squad.power, 0) : null;
        // The squads the ranking counts are the strongest by what they count with (`rankPower`: a jump still waiting for confirmation
        // counts with the might before it), in that might.
        const countedTop = slots
            .map((squad) => ({ ...squad, power: squad.rankPower }))
            .sort((a, b) => b.power - a.power || a.slot - b.slot)
            .slice(0, TOP_SQUADS);
        const countedTotal = countedTop.length ? countedTop.reduce((sum, squad) => sum + squad.power, 0) : null;
        const latest = newestSeen(slots); // the player's newest reading: what the others are compared with
        // a counted squad is an older reading than the newest, or one whose heroes were seen later in another squad
        const outdated = countedTop.some((squad) => isStale(squad, slots, latest));
        // the squads with a jump still waiting, where it matters: in the ranking's squads or in the details' strongest ones
        const shown = new Set([...countedTop, ...liveTop].map((squad) => squad.slot));
        const pending = slots.filter((squad) => squad.pending && shown.has(squad.slot)).map((squad) => squad.slot).sort((a, b) => a - b);
        // What the ranking counts: the squads while none is stale, else the last day that was so (none before the first).
        if (!outdated && countedTotal !== null) held.set(member.uid, { top: countedTop, total: countedTotal, date: snapshot.date });
        const ranked = outdated ? (held.get(member.uid) ?? { top: [], total: null, date: null }) : { top: countedTop, total: countedTotal, date: null };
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
            rankSlots: new Set(countedTop.map((squad) => squad.slot)),
            top: ranked.top,
            total: ranked.total,
            heldDate: outdated ? ranked.date : null,
            liveTop,
            liveTotal,
            latestSeen: latest,
            outdated,
            pending,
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
    const held = new Map();
    const standings = files.map((file) => standing(file, history, held));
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
            vip: row.vip,
            level: row.level,
            troopTier: row.troopTier,
            place: row.place,
            change: changeOf(row, compared, before),
            squads: padSquads(row.top),
            squadNumbers: padNumbers(row.top),
            total: row.total,
            mightChange,
            seenAt: newestSeen(row.liveTop),
            outdated: row.outdated,
            pending: row.pending,
            heldDate: row.heldDate,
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
                // the readings of the day as they were (the charts and the table of days), not what the ranking counted
                total: row?.liveTotal ?? null,
                squads: padSquads(row?.liveTop ?? []),
                mixed: row ? row.outdated || row.pending.length > 0 : false,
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
                .map((squad) => ({
                    slot: squad.slot,
                    power: squad.power,
                    soldier_load: squad.soldier_load,
                    troopTier: squad.troop_tier ?? null,
                    seen_at: squad.seen_at,
                    // what the squad cards show of a hero: the id (its picture), level, stars (the tracker counts five
                    // per star), quality (the frame) and awakening level; the rest of what is stored isn't published
                    heroes: squad.heroes.map(({ id, lv, star, q, awaken }) => ({ id, lv, star, q, awaken })),
                    counted: lastRow.rankSlots.has(squad.slot),
                    outdated: isStale(squad, lastRow.slots, lastRow.latestSeen),
                    pending: squad.pending,
                }))
                .sort((a, b) => a.slot - b.slot),
        });
        if (last.date !== newest.date) {
            former.push({
                uid,
                name: last.name,
                rank: lastRow.rank,
                avatar: lastRow.avatar,
                vip: lastRow.vip,
                level: lastRow.level,
                troopTier: lastRow.troopTier,
                lastDate: last.date,
                squads: padSquads(lastRow.top),
                squadNumbers: padNumbers(lastRow.top),
                total: lastRow.total,
                outdated: lastRow.outdated,
                pending: lastRow.pending,
                heldDate: lastRow.heldDate,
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
