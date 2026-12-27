/**
 * What every view of a map from the key API shares (pure, no I/O): `GET /v1/map/<server>?layers=...` (a Pro key) answers
 * `{ quota, server, scanned_at, age_sec, bounds, layers, <one list per layer> }`, times in Unix seconds. The fields and what
 * each layer holds: `tracker_api/openapi.json` (`getMap`).
 *
 * The map's clock: the tracker's copy was scanned at `scanned_at` and is `age_sec` old as it answers, so `scanned_at + age_sec`
 * is the tracker's own "now". The views count down from that (`serverMs`), not from ours, as the game's times are the tracker's.
 *
 * The `caravans` and `thieves` lists were empty on every server when this was written (their events were off), so the shape of a
 * row is read as the docs name the fields and as plainly as possible (`placeOf`, `namedPlayer` accept the plausible shapes); it is
 * not checked against real rows yet. A view whose list has rows but none that can be read is an error, never "none found".
 *
 * Also here, as they are about any kept view and any server: `viewDueAt` (when a kept view is read again) and `parseKid` (a server number from text).
 */

import { KINGDOM_GAP_MS } from '../../../public/caravans/servers.js';
import { API_REUSE_MS } from './update.js';

/** The map's own clock: `serverMs` (the tracker's now, ms) and `scanAt` (when its copy was scanned, ms; null where unknown). */
export function mapClock(map, nowMs) {
    const scanned = Number.isFinite(map.scanned_at) ? map.scanned_at : null;
    const age = Number.isFinite(map.age_sec) ? map.age_sec : 0;
    return { serverMs: scanned === null ? nowMs : Math.round((scanned + age) * 1000), scanAt: scanned === null ? null : Math.round(scanned * 1000) };
}

/** A time in Unix seconds as milliseconds, or null where it isn't a number. */
export const toMs = (seconds) => (Number.isFinite(seconds) ? Math.round(seconds * 1000) : null);

/** A place from `{ x, y }` or `[x, y]`, else null. */
export function placeOf(value) {
    const [x, y] = Array.isArray(value) ? value : [value?.x, value?.y];
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

/**
 * A player named in a row: `{ uid, nick, tag }`, from a plain name or from an object (`name` / `nick`, `player_id` / `uid` / `id`,
 * `alliance_tag` / `tag`). `tag` is the alliance tag the row names next to a plain name (`''` where it has none).
 */
export function namedPlayer(value, tag = '') {
    if (value && typeof value === 'object') {
        return {
            uid: String(value.player_id ?? value.uid ?? value.id ?? ''),
            nick: String(value.name ?? value.nick ?? ''),
            tag: String(value.alliance_tag ?? value.tag ?? tag ?? ''),
        };
    }
    return { uid: '', nick: String(value ?? ''), tag: String(tag ?? '') };
}

/** The least time between two reads of a view (the tracker reuses its answers that long: asking sooner gets the same map). */
export const REREAD_MIN_MS = API_REUSE_MS;
/** How often a view whose map is already older than `KINGDOM_GAP_MS` is read again: a newer scan may be there any time, nothing tells. */
export const OVERDUE_REREAD_MS = 60_000;
/** A view without a scan time is reused this long (ms). */
const UNDATED_REUSE_MS = 300_000;

/**
 * When a kept view (`body` as `findCaravans` and the others make it, `fetchedAt` ms) is read again. Every look costs a request of the key's
 * day, but a caravan is on the road for only about 14 minutes (half an hour missed five of them once: a view read from a 3 hour old scan, kept
 * after somebody else's scan had found them), so the view is kept until a newer map can exist, by the map's own clock, not ours: its scan
 * plus `KINGDOM_GAP_MS` (a view read when the map was 9:55 old is read again 30 seconds later, not 10 minutes). A map that is older than
 * that already is read again after `OVERDUE_REREAD_MS`. Never sooner than `REREAD_MIN_MS` after the last read. A scan seen to finish ends
 * it at once (`handleView` in index.js).
 */
export function viewDueAt(body, fetchedAt) {
    if (body.scanAt == null) return fetchedAt + UNDATED_REUSE_MS;
    const ageAtRead = body.serverMs - body.scanAt;
    return fetchedAt + (ageAtRead >= KINGDOM_GAP_MS ? OVERDUE_REREAD_MS : Math.max(REREAD_MIN_MS, KINGDOM_GAP_MS - ageAtRead));
}
/** The highest server number accepted (the tracker knows a few hundred). */
export const MAX_KID = 9999;

/** A server number from text (1 to `MAX_KID`, digits only), else null. */
export function parseKid(value) {
    const text = String(value ?? '').trim();
    if (!/^\d{1,4}$/.test(text)) return null;
    const kid = Number(text);
    return kid >= 1 && kid <= MAX_KID ? kid : null;
}
