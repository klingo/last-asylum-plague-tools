/**
 * The caravans of a server's map, from the tracker's map data (pure, no I/O: index.js does the calls).
 *
 * `GET https://lastasylumtracker.com/api/map?kid=<server>` is the website's own map data (not the documented API with
 * a key): one JSON with every player (`cities`), the alliances and, in `escorts`, the caravans that are on their way.
 * A caravan is a row of 14 values:
 *
 *   [id, kind, quality, plundered, owner id, owner name, alliance tag, from x, from y, to x, to y, left at, arrives at, updated at]
 *
 * with the three times in milliseconds (`kind` 2 is a train, 1 a caravan: from the site's own script, not used here; `id` and
 * owner id are strings). Every position is described in `tracker_api/openapi.json` (`MapEscortRow`). What the values mean is read from the data, not documented: `quality` runs from
 * 1 to 6 (6 is the rarest tier: 27 of 367 caravans on one look, taken here as "UR+") and `plundered` from 0 to 2 (never
 * more), so the game's "plundered 1/2" is 1. The finder keeps the caravans of `CARAVAN_QUALITY` that nobody has plundered
 * yet and that are still on the way, soonest to arrive first.
 */

import { mapBounds } from './bounds.js';

/** The quality of the caravans to find (the highest tier). */
export const CARAVAN_QUALITY = 6;
/** How often a caravan must have been plundered already (not at all). */
export const CARAVAN_PLUNDERED = 0;
/** How long a server's answer is reused (seconds): the map is scanned every few minutes, so asking more often changes nothing. */
export const CACHE_SECONDS = 60;
/**
 * A look "without the cache" (`nocache=1`, the page's look right after a map update) asks the tracker again only when the cached
 * answer is at least this old (ms). There is no password, so this is what keeps the Worker from being a way to ask the tracker's
 * site more often than that.
 */
export const REFRESH_MIN_AGE_MS = 10_000;
/** The highest server number accepted (the tracker knows a few hundred). */
export const MAX_KID = 9999;

/** A server number from text (1 to `MAX_KID`, digits only), else null. */
export function parseKid(value) {
    const text = String(value ?? '').trim();
    if (!/^\d{1,4}$/.test(text)) return null;
    const kid = Number(text);
    return kid >= 1 && kid <= MAX_KID ? kid : null;
}

/** One row of `escorts` as a caravan, or null where the row isn't what it should be. */
function caravanOf(row) {
    if (!Array.isArray(row) || row.length < 13) return null;
    const [id, , quality, plundered, uid, nick, tag, fromX, fromY, toX, toY, departedAt, arrivesAt] = row;
    const numbers = [quality, plundered, fromX, fromY, toX, toY, departedAt, arrivesAt];
    if (!numbers.every(Number.isFinite) || id === undefined || uid === undefined) return null;
    return {
        id: String(id),
        quality,
        plundered,
        uid: String(uid),
        nick: String(nick ?? ''),
        tag: String(tag ?? ''),
        from: { x: fromX, y: fromY },
        to: { x: toX, y: toY },
        departedAt,
        arrivesAt,
    };
}

/**
 * What the page gets for a map: the caravans of `CARAVAN_QUALITY` with `CARAVAN_PLUNDERED` plunders that are still on the
 * way (they arrive after the map's own clock, `server_ms`), soonest first, and what is needed to judge them: the
 * server's clock, the time of the tracker's last scan of the map and how many caravans there are in all. `known` is false
 * for a server the tracker has no players of (it answers an empty map, not an error). Null where the data isn't a map.
 */
export function findCaravans(map, nowMs = Date.now()) {
    if (!map || typeof map !== 'object' || !Array.isArray(map.escorts) || !Array.isArray(map.cities)) return null;
    const serverMs = Number.isFinite(map.server_ms) ? map.server_ms : nowMs;
    const scanSeconds = map.stats?.last_updated_at;
    const caravans = map.escorts
        .map(caravanOf)
        .filter((c) => c && c.quality === CARAVAN_QUALITY && c.plundered === CARAVAN_PLUNDERED && c.arrivesAt > serverMs)
        .sort((a, b) => a.arrivesAt - b.arrivesAt)
        .map(({ quality, plundered, ...caravan }) => caravan);
    return {
        kid: Number(map.kid),
        known: map.cities.length > 0,
        quality: CARAVAN_QUALITY,
        plundered: CARAVAN_PLUNDERED,
        serverMs,
        scanAt: Number.isFinite(scanSeconds) ? Math.round(scanSeconds * 1000) : null,
        total: map.escorts.length,
        bounds: mapBounds(map),
        caravans,
    };
}
