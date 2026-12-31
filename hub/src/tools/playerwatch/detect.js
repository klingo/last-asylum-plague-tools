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
 *
 * The same map read also lists what the watched players gather (`resources` of `GET /v1/map/<server>`, a row with a `gatherer`; `MapResource` in
 * `tracker_api/openapi.json`, seen on server 127 on 2026-12-31): `gatherOf` reads a row into a gathering, `newGathers` finds the ones a player has started since the
 * last look. The kind comes from the game's own resource id (`kindOfResource`), the end from `gather_started_at + amount / gather_per_hour`: the row's
 * `amount` is what the field holds and does not shrink while somebody gathers (it equals `capacity` on 87 of the 90 gathered fields seen), so the time left
 * is an estimate, as good as the tracker's rate.
 */
import { mapBounds } from '../map/bounds.js';
import { playerOf } from '../caravans/foreigners.js';
import { mapClock, toMs } from '../map/map.js';

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
/** The ids of the game's Diamond Mines (its `ResourceInfo` table): the tracker's `type` has no name for them that was ever seen (no diamond mine was on server 127's map). */
const DIAMOND_IDS = new Set([...range(501, 505), ...range(1301, 1307), ...range(2301, 2310), ...range(3301, 3310), ...range(15015, 15030)]);
/** The tracker's `type` of a field as the game's resource: its `food` is the Farm (grain), `wood` the Lumberyard (timber) and `iron` the Herb Garden (herb, ids 3xx). `diamond` is a guess, never seen. */
const TYPE_KINDS = { food: 'grain', wood: 'timber', iron: 'herb', diamond: 'diamond' };

/** What a resource field is, `grain`, `herb`, `timber` or `diamond` (null where neither its id nor its type says): the game's id first, then the tracker's `type`. */
export function kindOfResource(resourceId, type) {
    if (DIAMOND_IDS.has(resourceId)) return 'diamond';
    return TYPE_KINDS[String(type ?? '').toLowerCase()] ?? null;
}

/**
 * A `resources` row with a gatherer as a gathering, null where it has none or can't be read (a row of an odd shape is left out, it never fails the view):
 * `{ uid, kind, type, resourceId, level, x, y, amount, perHour, startedAt, endsAt }`, times in ms. `endsAt` is the estimate `startedAt + amount / perHour`
 * hours (null where one of the three is missing or `amount` or `perHour` isn't above 0).
 */
export function gatherOf(row) {
    const gatherer = row?.gatherer;
    if (!gatherer || typeof gatherer !== 'object') return null;
    const uid = gatherer.player_id ?? gatherer.uid ?? gatherer.id;
    if (uid === undefined || uid === null || !Number.isFinite(row.x) || !Number.isFinite(row.y)) return null;
    const amount = Number.isFinite(row.amount) ? row.amount : null;
    const perHour = Number.isFinite(row.gather_per_hour) && row.gather_per_hour > 0 ? row.gather_per_hour : null;
    const startedAt = toMs(row.gather_started_at);
    const endsAt = startedAt !== null && amount > 0 && perHour !== null ? Math.round(startedAt + (amount / perHour) * 3_600_000) : null;
    const resourceId = Number.isFinite(row.resource_id) ? row.resource_id : null;
    return {
        uid: String(uid),
        kind: kindOfResource(resourceId, row.type),
        type: String(row.type ?? ''),
        resourceId,
        level: Number.isFinite(row.level) ? row.level : null,
        x: row.x,
        y: row.y,
        amount,
        perHour,
        startedAt,
        endsAt,
    };
}

/** What identifies one gathering: who, where and since when (the same field gathered again later is a new one). */
export const gatherKey = (gather) => `${gather.uid}:${gather.x}:${gather.y}:${gather.startedAt}`;

/** The gatherings of `current` that `previous` (a player's list as last kept; undefined at the first look) doesn't have: the ones that started since. */
export function newGathers(previous, current) {
    const known = new Set((previous ?? []).map(gatherKey));
    return current.filter((gather) => !known.has(gatherKey(gather)));
}

/**
 * What the home map's view keeps for the watched players (`HOME_VIEW`'s `playerwatch`): the map's clock and edges, the players of `uids` that are
 * on it, in `foreigners.js`'s shape (`id`, `nick`, `tag`, `home`, `power`, `x`, `y`, `shielded`), and their `gathers` (`gatherOf`; null where the map has
 * no `resources` list, which says nothing about whether they gather, so nothing is compared then). Null for no uids or where the data isn't a map with
 * `cities`.
 */
export function findWatched(map, nowMs, uids = []) {
    if (!map || typeof map !== 'object' || !Array.isArray(map.cities) || uids.length === 0) return null;
    const wanted = new Set(uids.map(String));
    const { serverMs, scanAt } = mapClock(map, nowMs);
    const players = map.cities.filter((city) => wanted.has(String(city?.player_id))).map(playerOf).filter(Boolean);
    const gathers = Array.isArray(map.resources)
        ? map.resources.filter((row) => row?.gatherer && wanted.has(String(row.gatherer.player_id ?? row.gatherer.uid ?? row.gatherer.id))).map(gatherOf).filter(Boolean)
        : null;
    return { kid: Number(map.server), serverMs, scanAt, total: map.cities.length, bounds: mapBounds(map), players, gathers };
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
