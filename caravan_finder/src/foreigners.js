/**
 * The players on a server's map who are from another server (pure, no I/O: index.js does the calls).
 *
 * The tracker's map data (see caravans.js) lists every player in `cities`, one row of 12 values each. The tracker's own page
 * script (`/static/map.js`, `unpackCities`) reads a row as:
 *
 *   [player id, name, power, Sanctuary level, alliance id, x, y, HQ skin id, shielding, shield type, kills, home server]
 *
 * The position is where the tracker last saw the player. `shielding` is truthy while the player has a shield (`shield type` 1: a
 * permanent one). The alliance id is looked up in the map's `alliances` (`{ aid, abbr, name, n }`); 0 means none. The page script
 * calls a player whose home server (above 0) is another one than the map's a "visitor": on server 127's map a handful of players.
 * That is how the page script reads the data, not a documented API. The rows of the whole map: `tracker_api/openapi.json`.
 */

import { mapBounds } from './bounds.js';
import { HIVE_RULE, findHives } from './hives.js';

/** One row of `cities` as a player, or null where the row isn't what it should be. */
function playerOf(row, tags) {
    if (!Array.isArray(row) || row.length < 12) return null;
    const [uid, nick, power, , aid, x, y, , shielding, , , home] = row;
    if (uid === undefined || ![power, x, y, home].every(Number.isFinite)) return null;
    return { id: String(uid), nick: String(nick ?? ''), tag: tags.get(aid) ?? '', home, power, x, y, shielded: Boolean(shielding) };
}

/**
 * What the page gets for a map: the players whose home server is not the map's own, strongest first (then by name), and
 * what is needed to judge them: the server's clock, the time of the tracker's last scan of the map and how many players
 * there are in all. The alliance hives of the map come with it (`hives`, hives.js, and the rule they follow), as the page draws
 * them on the same map. `known` is false for a server the tracker has no players of. Null where the data isn't a map.
 */
export function findForeigners(map, nowMs = Date.now()) {
    if (!map || typeof map !== 'object' || !Array.isArray(map.cities)) return null;
    const kid = Number(map.kid);
    const tags = new Map((Array.isArray(map.alliances) ? map.alliances : []).map((alliance) => [alliance?.aid, String(alliance?.abbr ?? '')]));
    const scanSeconds = map.stats?.last_updated_at;
    const players = map.cities
        .map((row) => playerOf(row, tags))
        .filter((player) => player && player.home > 0 && player.home !== kid) // the page script's rule: a known home server, another one
        .sort((a, b) => b.power - a.power || a.nick.localeCompare(b.nick));
    return {
        kid,
        known: map.cities.length > 0,
        serverMs: Number.isFinite(map.server_ms) ? map.server_ms : nowMs,
        scanAt: Number.isFinite(scanSeconds) ? Math.round(scanSeconds * 1000) : null,
        total: map.cities.length,
        bounds: mapBounds(map),
        players,
        hives: findHives(map),
        hiveRule: HIVE_RULE,
    };
}
