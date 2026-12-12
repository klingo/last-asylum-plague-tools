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
 */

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
