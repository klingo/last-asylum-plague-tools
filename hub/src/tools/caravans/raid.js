/**
 * The targets of an Alliance Duel Raid on a server's map (pure, no I/O: index.js does the calls): the players with a Sanctuary of level
 * `RAID_LEVEL`, without a shield, with at least `RAID_POWER` power, whose home server is not our own. They may be from any other server,
 * the map's own included; a player whose home server isn't known (0) is left out, as they could be one of ours.
 *
 * Our own alliance's members on the map are listed apart (`allies`), all of them, whatever their level, power or shield: the players with our
 * alliance's tag whose home server is our own or isn't known (the same tag on another server is another alliance). The map and its fields:
 * foreigners.js.
 */

import { mapBounds } from '../map/bounds.js';
import { byStrength, playerOf } from './foreigners.js';
import { HIVE_RULE, findHives } from './hives.js';
import { mapClock } from '../map/map.js';

export const RAID_LEVEL = 30;
export const RAID_POWER = 100_000_000;

/**
 * What the page gets for a map, `home` being our own server and `tag` our alliance's (`''`: not known, no allies): the targets (`players`) and
 * our own (`allies`), each strongest first, the rule the targets follow (`rule`), and like the visitors' view the map's clock, how many players there are in all and the alliance hives. Null where the data isn't a map with `cities`.
 */
export function findRaidTargets(map, home, tag, nowMs = Date.now()) {
    if (!map || typeof map !== 'object' || !Array.isArray(map.cities)) return null;
    const { serverMs, scanAt } = mapClock(map, nowMs);
    const players = [];
    const allies = [];
    for (const city of map.cities) {
        const player = playerOf(city);
        if (!player) continue;
        if (tag && player.tag === tag && (player.home === home || player.home === 0)) allies.push(player);
        else if (city.level === RAID_LEVEL && !city.shielded && !city.permanent_shield && player.power >= RAID_POWER && player.home > 0 && player.home !== home) {
            players.push(player);
        }
    }
    players.sort(byStrength);
    allies.sort(byStrength);
    return {
        kid: Number(map.server),
        serverMs,
        scanAt,
        total: map.cities.length,
        bounds: mapBounds(map),
        players,
        allies,
        hives: findHives(map),
        hiveRule: HIVE_RULE,
        rule: { level: RAID_LEVEL, power: RAID_POWER, home },
    };
}
