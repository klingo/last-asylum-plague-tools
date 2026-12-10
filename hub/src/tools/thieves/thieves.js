/**
 * The thieves of a server's map, from the tracker's map data (pure, no I/O: index.js does the calls).
 *
 * `GET https://lastasylumtracker.com/api/map?kid=<server>` has a `thieves` list: the thief camps on the map. A row is
 *
 *   [x, y, camp type id, gone at, spawned at, owner name, owner's alliance tag, power]
 *
 * with the two times in milliseconds (a thief lives about 3.9 hours: `gone at` less `spawned at` was 3.92 h on every row seen).
 * The layout is in `tracker_api/openapi.json` (`MapThiefRow`), whose names for [4] ("protection") and [7] ("ability") were
 * guesses: [4] is the spawn time and [7] the power, checked against the tracker's `/static/thief_leaders.json`. That file
 * (camp type id to `{ level, power, ... }`) gives the camp's level, and the power says it as well: one level has exactly one
 * power, so `LEVELS` below is the same lookup by power and nothing needs the file at run time.
 *
 * A thief is shown until it is gone (the map's own clock, `server_ms`), soonest to go first. The server's rule is the page's:
 * a thief of another alliance is only fair game once less than `FAIR_GAME_MS` of its time are left. Which alliance is ours
 * is not known here: the page compares each thief's `tag` with the tag of the player's own refreshed profile. The answer
 * carries `fairGameMs`, so the page has the rule from one place.
 */

import { mapBounds } from '../caravans/bounds.js';

/** A thief of another alliance is fair game when less than this is left of it (ms): it has gone unkilled for the hour before. */
export const FAIR_GAME_MS = 3 * 3_600_000;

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
    if (!Array.isArray(row) || row.length < 8) return null;
    const [x, y, , goneAt, , owner, tag, power] = row;
    if (![x, y, goneAt, power].every(Number.isFinite)) return null;
    return { x, y, owner: String(owner ?? ''), tag: String(tag ?? ''), power, level: levelOfPower(power), goneAt };
}

/**
 * What the page gets for a map: the thieves that are not gone yet (`goneAt` after the map's own clock), the soonest to go
 * first, and what is needed to judge them: the server's clock, the time of the tracker's last scan of the map and how many
 * thieves there were in all. `known` is false for a server the tracker has no players of (it answers an empty map, not an
 * error). Null where the data isn't a map.
 */
export function findThieves(map, nowMs = Date.now()) {
    if (!map || typeof map !== 'object' || !Array.isArray(map.thieves) || !Array.isArray(map.cities)) return null;
    const serverMs = Number.isFinite(map.server_ms) ? map.server_ms : nowMs;
    const scanSeconds = map.stats?.last_updated_at;
    const thieves = map.thieves
        .map(thiefOf)
        .filter((thief) => thief && thief.goneAt > serverMs)
        .sort((a, b) => a.goneAt - b.goneAt || a.owner.localeCompare(b.owner));
    return {
        kid: Number(map.kid),
        known: map.cities.length > 0,
        serverMs,
        fairGameMs: FAIR_GAME_MS,
        scanAt: Number.isFinite(scanSeconds) ? Math.round(scanSeconds * 1000) : null,
        total: map.thieves.length,
        bounds: mapBounds(map),
        thieves,
    };
}
