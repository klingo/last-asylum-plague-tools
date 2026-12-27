/**
 * The territories of the home server's map, from the tracker's key API (pure, no I/O: `../caravans/index.js` does the call).
 *
 * `GET /v1/map/<server>?layers=mechs` (a Pro key; read together with the cities and the thieves, `HOME_VIEW`) has a `mechs` list: since 2026-12-27 one row
 * for each of the Frozen Era's 168 cities and strongholds (`tracker_api/openapi.json`, `MapMech`). A row is read leniently (its place `x`, `y`, and the
 * holder's tag from `alliance` as an object with a `tag`, or as a plain tag, or from `alliance_tag`; its protection from `protected_until`, Unix
 * seconds; its `state` and `name` as text; the alliance's `name`), and only those are kept (no player names).
 *
 * What the page gets: for each row on a tile of the 13 by 13 map (`public/territory/grid.js`, the nearest tile within half a step) `{ id, tag, allianceName, protectedUntil, state, name }`,
 * `tag` being `''` where the row names no holder, `allianceName` that holder's name, `protectedUntil` the end of the tile's protection in Unix seconds (compare it with
 * the map's own clock, `serverMs`), `state` the tracker's word for the tile's state and `name` the territory's own name (`Village`), each `null` where the row has none; rows that lie on no tile are only counted. The map's own clock comes with it, as with every view.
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

/** The name of the alliance a row names, `null` for none. */
function allianceNameOf(row) {
    const alliance = row.alliance;
    return alliance && typeof alliance === 'object' && typeof alliance.name === 'string' && alliance.name !== '' ? alliance.name : null;
}

/** A row's text field, `null` where it is missing or empty. */
const textOf = (value) => (typeof value === 'string' && value !== '' ? value : null);

/** The end of a row's protection (Unix seconds), `null` where it has none. */
const protectedUntilOf = (row) => (Number.isFinite(row.protected_until) && row.protected_until > 0 ? row.protected_until : null);

/** One row of `mechs` as `{ id, tag, allianceName, protectedUntil, state, name }`, or null where it is not on a tile that can be held. */
function tileOf(row) {
    if (!row || typeof row !== 'object') return null;
    const tile = tileAt(row.x, row.y);
    return tile && isTakeable(tile) ? { id: tile.id, tag: tagOf(row), allianceName: allianceNameOf(row), protectedUntil: protectedUntilOf(row), state: textOf(row.state), name: textOf(row.name) } : null;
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
