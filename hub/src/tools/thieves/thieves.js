/**
 * The thieves of a server's map, from the tracker's key API (pure, no I/O: index.js does the calls).
 *
 * `GET /v1/map/<server>?layers=thieves` (a Pro key, 1 request; the envelope and the clock are `../caravans/map.js`) has a `thieves`
 * list: the Thief Leader camps on the map, each with `x`, `y`, `level`, `power`, `leaves_at` (when it is gone, Unix seconds),
 * `protected_until` (not used: the rule below is the page's, from `leaves_at`) and `found_by` (the player who owns it). A thief lives about
 * 3.9 hours. The rows were never seen with data (see map.js), so they are read leniently; `tracker_api/openapi.json` has `MapThief`.
 * The level is the API's; where a row has none it is looked up by power (`LEVELS`, from the tracker's old `/static/thief_leaders.json`:
 * one level has exactly one power).
 *
 * A thief is shown until it is gone (the map's own clock, `serverMs`), soonest to go first. The server's rule is the page's:
 * a thief of another alliance is only fair game once it has gone unkilled for an hour, which is when less than `FAIR_GAME_MS`
 * of its time are left; one whose owner has no alliance (no tag) already after `NO_ALLIANCE_RESERVED_MS`. `withFairAt` gives
 * each thief that moment, so the page has the rule from one place, also for a thief it gets no tag of. Which alliance is ours
 * is not known here: the page compares each thief's `tag` with the tag of the player's own refreshed profile.
 *
 * Below the action password a thief's place and owner are held back until it has been fair game for `REVEAL_DELAY_MS`
 * (`withholdRecent`): friends with the action password get there first. They are left out of the answer, not just hidden
 * by the page.
 */

import { mapBounds } from '../caravans/bounds.js';
import { mapClock, namedPlayer, toMs } from '../caravans/map.js';

/** How long a thief is on the map (ms). */
const LIFETIME_MS = 4 * 3_600_000;
/** A thief of another alliance is fair game when less than this is left of it (ms): it has gone unkilled for the hour before. */
export const FAIR_GAME_MS = LIFETIME_MS - 3_600_000;
/** How long a thief whose owner has no alliance is reserved (ms). */
export const NO_ALLIANCE_RESERVED_MS = 5 * 60_000;
/** How long a thief has to be fair game before the view password gets its place and owner (ms). */
export const REVEAL_DELAY_MS = 15 * 60_000;

/** Power to level, from `/static/thief_leaders.json` (levels 5 to 100 in steps of 5; the two camp type families agree). */
export const LEVELS = new Map([
    [1_393_000, 5],
    [3_399_500, 10],
    [6_783_000, 15],
    [8_995_500, 20],
    [11_939_000, 25],
    [13_061_500, 30],
    [15_311_000, 35],
    [16_339_000, 40],
    [17_498_500, 45],
    [20_075_500, 50],
    [22_000_000, 55],
    [24_000_000, 60],
    [27_000_000, 65],
    [30_000_000, 70],
    [31_500_000, 75],
    [33_000_000, 80],
    [34_500_000, 85],
    [36_000_000, 90],
    [37_500_000, 95],
    [40_000_000, 100],
]);

/** The level of a thief by its power, or null for a power that isn't in the table (the page then shows the power alone). */
export const levelOfPower = (power) => LEVELS.get(power) ?? null;

/** One row of `thieves` as a thief, or null where the row isn't what it should be. */
function thiefOf(row) {
    if (!row || typeof row !== 'object') return null;
    const goneAt = toMs(row.leaves_at);
    if (![row.x, row.y, row.power].every(Number.isFinite) || goneAt === null) return null;
    const finder = namedPlayer(row.found_by, row.found_by_tag ?? row.alliance_tag);
    return { x: row.x, y: row.y, owner: finder.nick, tag: finder.tag, power: row.power, level: Number.isFinite(row.level) ? row.level : levelOfPower(row.power), goneAt };
}

/**
 * The thieves with an `id` each, for the page to tell them apart by. It is made of what every password may see (the time it
 * goes and its power, numbered where two share both), so it stays the same once the place shows and says nothing of it.
 */
export function withIds(thieves) {
    const counts = new Map();
    return thieves.map((thief) => {
        const key = `${thief.goneAt}:${thief.power}`;
        const n = counts.get(key) ?? 0;
        counts.set(key, n + 1);
        return { id: `${key}:${n}`, ...thief };
    });
}

/** The thieves with `fairAt`, the moment (ms) each turns fair game: earlier where the owner has no alliance. */
export function withFairAt(thieves) {
    return thieves.map((thief) => ({ ...thief, fairAt: thief.goneAt - (thief.tag ? FAIR_GAME_MS : LIFETIME_MS - NO_ALLIANCE_RESERVED_MS) }));
}

/** The thieves as the view password gets them at `serverMs`: one not fair game for `REVEAL_DELAY_MS` yet is `hidden`, without place, owner and tag. */
export function withholdRecent(thieves, serverMs) {
    return thieves.map((thief) => {
        if (serverMs >= thief.fairAt + REVEAL_DELAY_MS) return thief;
        const { id, level, power, goneAt, fairAt } = thief;
        return { id, level, power, goneAt, fairAt, hidden: true };
    });
}

/**
 * What the page gets for a map: the thieves that are not gone yet (`goneAt` after the map's own clock), the soonest to go
 * first, and what is needed to judge them: that clock, the time of the tracker's last scan of the map and how many thieves there
 * were in all. Null where the data isn't a map with a `thieves` list, or where its rows can't be read at all.
 */
export function findThieves(map, nowMs = Date.now()) {
    if (!map || typeof map !== 'object' || !Array.isArray(map.thieves)) return null;
    const rows = map.thieves.map(thiefOf);
    if (rows.length > 0 && rows.every((row) => row === null)) return null;
    const { serverMs, scanAt } = mapClock(map, nowMs);
    const thieves = rows
        .filter((thief) => thief && thief.goneAt > serverMs)
        .sort((a, b) => a.goneAt - b.goneAt || a.owner.localeCompare(b.owner));
    return { kid: Number(map.server), serverMs, scanAt, total: rows.length, bounds: mapBounds(map), thieves };
}
