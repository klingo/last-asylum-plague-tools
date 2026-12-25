/**
 * The territories of the home server's map, from the tracker's key API (pure, no I/O: `../caravans/index.js` does the call).
 *
 * `GET /v1/map/<server>?layers=mechs` (a Pro key; read together with the cities and the thieves, `HOME_VIEW`) has a `mechs` list; the docs name
 * its fields `name`, `level`, `x`, `y`, `state`, `hp`, `max_hp`, `npc_troops`, `alliance`, `protected_until`, `fight_at` and `first_occupied_by`,
 * which is what the Frozen Era's cities and strongholds should be. **The list was EMPTY on server 127 when this was written (2026-12-25), so a
 * row's real shape is not known**: a row is read leniently (its place `x`, `y`, and the holder's tag from `alliance` as an object with a `tag`, as
 * `royal_city` has it, or as a plain tag, or from `alliance_tag`), and only the place and the tag are kept (no player names). The tracker's provider was
 * asked to fill the layer; check the first real answer against this and `tracker_api/openapi.json` (`MapMech`).
 *
 * What the page gets: for each row on a tile of the 13 by 13 map (`public/territory/grid.js`, the nearest tile within half a step) `{ id, tag }`, `tag`
 * being `''` where the row names no holder; rows that lie on no tile are only counted. The map's own clock comes with it, as with every view.
 */
import { mapClock } from '../caravans/map.js';
import { tagKey } from '../../../public/territory/alliances.js';
import { isTakeable, tileAt } from '../../../public/territory/grid.js';

/** The tag of the alliance a row names, `''` for none. */
function tagOf(row) {
    const alliance = row.alliance;
    const raw = alliance && typeof alliance === 'object' ? (alliance.tag ?? alliance.abbr) : (alliance ?? row.alliance_tag);
    return typeof raw === 'string' ? tagKey(raw) : '';
}

/** One row of `mechs` as `{ id, tag }`, or null where it is not on a tile that can be held. */
function tileOf(row) {
    if (!row || typeof row !== 'object') return null;
    const tile = tileAt(row.x, row.y);
    return tile && isTakeable(tile) ? { id: tile.id, tag: tagOf(row) } : null;
}

/**
 * What the page gets for a map: `{ kid, serverMs, scanAt, total, tiles }`, `total` being the rows of the list and `tiles` the ones on the map (a tile
 * twice: the last row). Null where the data isn't a map with a `mechs` list, or where it has rows and none of them is on a tile.
 */
export function findTerritories(map, nowMs = Date.now()) {
    if (!map || typeof map !== 'object' || !Array.isArray(map.mechs)) return null;
    const rows = map.mechs.map(tileOf);
    if (rows.length > 0 && rows.every((row) => row === null)) return null;
    const { serverMs, scanAt } = mapClock(map, nowMs);
    const tiles = [...new Map(rows.filter(Boolean).map((tile) => [tile.id, tile])).values()];
    return { kid: Number(map.server), serverMs, scanAt, total: rows.length, tiles };
}
