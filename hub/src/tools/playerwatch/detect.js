/**
 * What Player Watch reads of a player and what changed since the last reading (pure, no I/O: index.js does the calls).
 *
 * A reading is `{ nick, tag, x, y, kid, power, shielded, scanAt }`: where the tracker last saw the player's city, their shield and alliance tag
 * (`''` = none), and `scanAt`, the tracker's scan the reading comes from (ms). It comes from the home server's map (`findWatched`, one request for
 * all players: `cities` of `GET /v1/map/<server>`, fields in `tracker_api/openapi.json` `getMap`) or, for a player who isn't on that map (another
 * kingdom now), from their profile (`readingOfProfile`: `shielding`, `x`, `y`, `sid`, `union_abbr`, `nick`, `map_updated_at`, which are as old as
 * the tracker's last scan of that player, whatever `?fresh=1` says). Players are followed by `uid`, so a rename or a move to another alliance
 * changes the reading, not who is watched.
 *
 * `detectChanges` compares a reading with the one before: the shield dropped (or the player is open at the very first sighting), a move (shielded or
 * not, but not at the drop, whose alert has the new place), a rename and an alliance change (also to or from none).
 */
import { mapBounds } from '../caravans/bounds.js';
import { playerOf } from '../caravans/foreigners.js';
import { mapClock, toMs } from '../caravans/map.js';

/**
 * What the home map's view keeps for the watched players (`HOME_VIEW`'s `playerwatch`): the map's clock and edges and the players of `uids` that are
 * on it, in `foreigners.js`'s shape (`id`, `nick`, `tag`, `home`, `power`, `x`, `y`, `shielded`). Null for no uids or where the data isn't a map with
 * `cities`.
 */
export function findWatched(map, nowMs, uids = []) {
    if (!map || typeof map !== 'object' || !Array.isArray(map.cities) || uids.length === 0) return null;
    const wanted = new Set(uids.map(String));
    const { serverMs, scanAt } = mapClock(map, nowMs);
    const players = map.cities.filter((city) => wanted.has(String(city?.player_id))).map(playerOf).filter(Boolean);
    return { kid: Number(map.server), serverMs, scanAt, total: map.cities.length, bounds: mapBounds(map), players };
}

/** A player of the view as a reading (`kid` and `scanAt` are the view's: the map the city stands on and its scan). */
export const readingOfPlayer = (player, view) => ({
    nick: player.nick,
    tag: player.tag,
    x: player.x,
    y: player.y,
    kid: view.kid,
    power: player.power,
    shielded: player.shielded,
    scanAt: view.scanAt ?? view.serverMs,
});

/** A profile (by uid) as a reading, null where it tells nothing: no `shielding` number or no place (the stored reading stays). */
export function readingOfProfile(profile) {
    if (!profile || typeof profile !== 'object' || typeof profile.shielding !== 'number' || !Number.isFinite(profile.x) || !Number.isFinite(profile.y)) return null;
    return {
        nick: String(profile.nick ?? profile.nick_name ?? ''),
        tag: String(profile.union_abbr ?? profile.alliance_abbr ?? ''),
        x: profile.x,
        y: profile.y,
        kid: Number.isFinite(profile.sid ?? profile.kid) ? (profile.sid ?? profile.kid) : null,
        power: Number.isFinite(profile.power) ? profile.power : null,
        shielded: profile.shielding > 0,
        scanAt: toMs(profile.map_updated_at),
    };
}

/**
 * Compares a reading with the stored one (`prev`, undefined at the first sighting): `{ entry, alert, moved, renamed, alliance }`. `entry` is what is stored
 * from now on. `alert`: unshielded and (first seen, or shielded before: whoever is open when the watch starts or when they are added is told once);
 * `moved`: where the player was (`{ x, y, kid }`) when the place or kingdom changed, except at an alert; `renamed`: `{ from }`; `alliance`: `{ from }`,
 * the tag the player had (`''` = none). A reading older than the stored one (a profile behind the map) changes nothing.
 */
export function detectChanges(prev, reading) {
    const none = { alert: false, moved: null, renamed: null, alliance: null };
    if (prev && reading.scanAt !== null && prev.scanAt !== null && reading.scanAt < prev.scanAt) return { entry: prev, ...none };
    const entry = { ...reading, nick: reading.nick || prev?.nick || '?', kid: reading.kid ?? prev?.kid ?? null, power: reading.power ?? prev?.power ?? null };
    if (!prev) return { entry, ...none, alert: !entry.shielded };
    const alert = !entry.shielded && prev.shielded;
    const placed = entry.x !== prev.x || entry.y !== prev.y || (entry.kid !== null && prev.kid !== null && entry.kid !== prev.kid);
    return {
        entry,
        alert,
        moved: placed && !alert ? { x: prev.x, y: prev.y, kid: prev.kid } : null,
        renamed: entry.nick !== prev.nick ? { from: prev.nick } : null,
        alliance: entry.tag !== prev.tag ? { from: prev.tag } : null,
    };
}
