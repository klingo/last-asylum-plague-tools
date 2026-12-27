/**
 * The caravans of a server's map, from the tracker's key API (pure, no I/O: index.js and ../map/index.js do the calls).
 *
 * `GET /v1/map/<server>?layers=caravans` (a Pro key, 1 request; the envelope and the clock are ../map/map.js) has a `caravans` list: the
 * caravans and alliance trains on the road, each with `kind`, `quality_name` (`N` to `UR+`, the rarest), `times_plundered`, `owner`,
 * `from`, `to`, `departed_at` and `arrives_at` (Unix seconds) and a `position` the tracker works out for the moment it answers
 * (not used here: the page works its own out from the two ends and the times, `positionAt` in `public/caravans/format.js`). The
 * rows were never seen with data (see ../map/map.js), so they are read leniently; `tracker_api/openapi.json` has `MapCaravan`. The finder
 * keeps the caravans of `CARAVAN_QUALITY` that nobody has plundered yet (`times_plundered` is `CARAVAN_PLUNDERED`) and that are still
 * on the way, soonest to arrive first.
 */

import { mapBounds } from '../map/bounds.js';
import { mapClock, namedPlayer, placeOf, toMs } from '../map/map.js';

/** The quality of the caravans to find (the highest tier). */
export const CARAVAN_QUALITY = 'UR+';
/** How often a caravan must have been plundered already (not at all). */
export const CARAVAN_PLUNDERED = 0;
/** The `kind` of an alliance caravan, the Golden Train (1 is a regular caravan). */
export const TRAIN_KIND = 2;
/** A Golden Train is listed until it has been plundered this often (twice). */
export const TRAIN_PLUNDERED_LIMIT = 2;

/** One row of `caravans` as a caravan, or null where the row isn't what it should be. */
function caravanOf(row) {
    if (!row || typeof row !== 'object') return null;
    const from = placeOf(row.from);
    const to = placeOf(row.to);
    const departedAt = toMs(row.departed_at);
    const arrivesAt = toMs(row.arrives_at);
    if (!from || !to || departedAt === null || arrivesAt === null || typeof row.quality_name !== 'string' || !Number.isFinite(row.times_plundered)) return null;
    const owner = namedPlayer(row.owner, row.owner_tag ?? row.alliance_tag);
    return {
        id: String(row.id ?? row.caravan_id ?? `${owner.uid || owner.nick}:${departedAt}`),
        quality: row.quality_name,
        plundered: row.times_plundered,
        train: Number(row.kind) === TRAIN_KIND,
        uid: owner.uid,
        nick: owner.nick,
        tag: owner.tag,
        from,
        to,
        departedAt,
        arrivesAt,
    };
}

/**
 * What the page gets for a map: the caravans of `CARAVAN_QUALITY` with `CARAVAN_PLUNDERED` plunders that are still on the way
 * (they arrive after the map's own clock, `serverMs`), soonest first, the Golden Trains (`TRAIN_KIND`, also of `CARAVAN_QUALITY`) that are on the way and
 * plundered fewer than `TRAIN_PLUNDERED_LIMIT` times, also soonest first, with how often (`plundered`), and what is needed to judge them: that
 * clock, the time of the tracker's last scan of the map and how many caravans there are in all. Null where the data isn't a map with a
 * `caravans` list, or where its rows can't be read at all.
 */
export function findCaravans(map, nowMs = Date.now()) {
    if (!map || typeof map !== 'object' || !Array.isArray(map.caravans)) return null;
    const rows = map.caravans.map(caravanOf);
    if (rows.length > 0 && rows.every((row) => row === null)) return null;
    const { serverMs, scanAt } = mapClock(map, nowMs);
    const onTheWay = rows.filter((c) => c && c.arrivesAt > serverMs).sort((a, b) => a.arrivesAt - b.arrivesAt);
    const caravans = onTheWay
        .filter((c) => !c.train && c.quality === CARAVAN_QUALITY && c.plundered === CARAVAN_PLUNDERED)
        .map(({ quality, plundered, train, ...caravan }) => caravan);
    const trains = onTheWay
        .filter((c) => c.train && c.quality === CARAVAN_QUALITY && c.plundered < TRAIN_PLUNDERED_LIMIT)
        .map(({ quality, train, ...caravan }) => caravan);
    return { kid: Number(map.server), serverMs, scanAt, total: rows.length, bounds: mapBounds(map), caravans, trains };
}
