/**
 * The players on a server's map who are from another server (pure, no I/O: index.js does the calls).
 *
 * `GET /v1/map/<server>?layers=cities` (a Pro key; the envelope and the clock are map.js) lists every player in `cities`, one object
 * each: `player_id`, `name`, `x`, `y`, `level` (Sanctuary), `power`, `kills`, `alliance_id`, `alliance_tag` (`null` for none),
 * `home_server`, `shielded`, `permanent_shield`, `skin_id`; `alliances` (`{ id, tag, name, cities }`) comes with it. The position is
 * where the tracker last saw the player. A "visitor" is a player whose home server (above 0) is another one than the map's: on server
 * 127's map a handful of players. Every field: `tracker_api/openapi.json` (`getMap`).
 */

import { mapBounds } from '../map/bounds.js';
import { HIVE_RULE, findHives } from './hives.js';
import { mapClock } from '../map/map.js';

/** One city as a player, or null where it isn't what it should be. */
export function playerOf(city) {
    if (!city || typeof city !== 'object') return null;
    const { player_id: uid, name, power, x, y, home_server: home, shielded, alliance_tag: tag } = city;
    if (uid === undefined || ![power, x, y, home].every(Number.isFinite)) return null;
    return { id: String(uid), nick: String(name ?? ''), tag: String(tag ?? ''), home, power, x, y, shielded: Boolean(shielded) };
}

/** The order of the players in a list: strongest first, then by name. */
export const byStrength = (a, b) => b.power - a.power || a.nick.localeCompare(b.nick);

/**
 * What the page gets for a map: the players whose home server is not the map's own, strongest first (then by name), and what is
 * needed to judge them: the map's clock, the time of the tracker's last scan and how many players there are in all. The alliance
 * hives of the map come with it (`hives`, hives.js, and the rule they follow), as the page draws them on the same map. Null where the
 * data isn't a map with `cities`.
 */
export function findForeigners(map, nowMs = Date.now()) {
    if (!map || typeof map !== 'object' || !Array.isArray(map.cities)) return null;
    const kid = Number(map.server);
    const { serverMs, scanAt } = mapClock(map, nowMs);
    const players = map.cities
        .map(playerOf)
        .filter((player) => player && player.home > 0 && player.home !== kid) // a known home server, another one
        .sort(byStrength);
    return { kid, serverMs, scanAt, total: map.cities.length, bounds: mapBounds(map), players, hives: findHives(map), hiveRule: HIVE_RULE };
}
