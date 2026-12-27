/**
 * The ownership changes of the home server's territories, found by comparing two reads of the tracker's map (every read of the home map goes through
 * `../map/index.js` `handleView`, which calls `recordChanges` after it kept the views: no request of its own).
 *
 * The tracker has no capture time for a territory (`fight_at` means something unknown), so a change is dated by the two scans it falls between: it
 * happened after `since` (the scan of the snapshot) and by `at` (the scan that shows it). Rough by design; a tile taken and lost again between two reads
 * is not seen. Hand-made owners never count: they are the admin's guesses, not events. The Royal City (`royal` of the territory view, the tile in the middle of the map) is one of the tiles here: its
 * holder changes like any other's, from the first read that lists it on (the snapshots from before have no entry for it, which is no change).
 *
 * Stored in `documents`, forever (nothing deletes a change): one row per change, `territory_change` / `<at, 13 digits>:<999 - the tile's place in the map's reading order, 3 digits>`
 * = `{ id, kind, tag, from, at, since }` (`id` the tile; `kind` is `take`, `tag` holds it now and `from` held it before, `null` for nobody, or `abandon`, `tag` held it
 * and nobody does now, `from` `null`; `at` and `since` are scans in ms), so that the ids sort newest first and, within one read, in the map's reading order;
 * and the snapshot the next read is compared with, `territory` / `snapshot` = `{ kid, scanAt, tags, until }` (the server and the scan, ms, of the last read, each listed
 * tile's holder's tag, `{ id: tag }`, `''` for nobody, and each tile's last known protection end, `{ id: Unix seconds }`). The page gets the newest `SHOW_CHANGES` (`readChanges`).
 *
 * The protection timers are recorded too, for a replay of the map's history later (nothing reads them yet): a tile whose `protectedUntil` is a new end gives a row of its own kind,
 * `territory_protect` / the same id scheme as a change's = `{ id, until, was, at, since }` (`until` the new end in Unix seconds, `was` the last known one, `null` for none), so that undoing the
 * row restores the protection before it. The kind is apart from `territory_change` so that the changes the page lists are not diluted. A difference of `PROTECT_JITTER_S` or less is the same protection
 * (no row); a tile with no protection now writes nothing and keeps its last end (the end is in the past then: expiry is implicit).
 *
 * Nothing is recorded (the snapshot only moves on) on the first read, for another server (a new baseline), where the scan is unknown or not newer than the
 * snapshot's. A tile the new read doesn't list keeps its old tag and protection (unknown is not a change). A snapshot without `until` (from before the protection was recorded)
 * only gets the protection ends, no rows.
 */
import { getDoc, latestDocs, putStatement } from '../../db.js';
import { TILES } from '../../../public/territory/grid.js';

/** How many of the newest changes the route gives (the page shows 10 of them, 50 on request). */
export const SHOW_CHANGES = 50;
/** A protection end that moves by no more than this many seconds is the same protection (the tracker may round it differently between two scans). */
export const PROTECT_JITTER_S = 60;

const ORDER = new Map(TILES.map((tile, i) => [tile.id, i]));
const ROYAL_ID = TILES.find((tile) => tile.kind === 'royal').id;

/** The tiles a read lists with their holders' tags: the territories, and the Royal City where the map has it. */
const listedOf = (found) => (found.royal ? [...found.tiles, { id: ROYAL_ID, tag: found.royal.tag }] : found.tiles);

/** The change of one tile from holder `before` to `now` ('' for nobody), `null` where there is none. */
function changeOf(id, before, now, at, since) {
    if (before === now) return null;
    if (now) return { id, kind: 'take', tag: now, from: before || null, at, since };
    return { id, kind: 'abandon', tag: before, from: null, at, since };
}

/** The id of a change's row: newest first when sorted downwards, the map's reading order within one read. */
export const changeRowId = (change) => `${String(change.at).padStart(13, '0')}:${String(999 - (ORDER.get(change.id) ?? 0)).padStart(3, '0')}`;

/** A tile's protection end as the territory view gives it (Unix seconds), `null` where it has none. */
const endOf = (tile) => (Number.isFinite(tile.protectedUntil) && tile.protectedUntil > 0 ? tile.protectedUntil : null);

/** The ends of the protections of `tiles`, `{ id: Unix seconds }`. */
const endsOf = (tiles) => Object.fromEntries(tiles.filter((tile) => endOf(tile) !== null).map((tile) => [tile.id, endOf(tile)]));

/** The protection rows a read brings: the tiles whose end is new against `until` (the last known ends), in the map's reading order. */
function protectionsOf(tiles, until, at, since) {
    return tiles
        .filter((tile) => endOf(tile) !== null && (until[tile.id] === undefined || Math.abs(endOf(tile) - until[tile.id]) > PROTECT_JITTER_S))
        .map((tile) => ({ id: tile.id, until: endOf(tile), was: until[tile.id] ?? null, at, since }))
        .sort((a, b) => ORDER.get(a.id) - ORDER.get(b.id));
}

/**
 * What a read brings: `stored` (the snapshot, `null` where there is none) and `found` (the territory view, `findTerritories`' answer) give `{ snapshot, changes, protections }`, the
 * snapshot as it is now (`stored` itself where nothing moves on), the changes the read found and the new protection ends (none for a baseline).
 */
export function nextChanges(stored, found) {
    if (!found || !Number.isFinite(found.scanAt)) return { snapshot: stored, changes: [], protections: [] };
    const listed = listedOf(found);
    const tags = Object.fromEntries(listed.map((tile) => [tile.id, tile.tag]));
    if (!stored || stored.kid !== found.kid) return { snapshot: { kid: found.kid, scanAt: found.scanAt, tags, until: endsOf(found.tiles) }, changes: [], protections: [] };
    if (found.scanAt <= stored.scanAt) return { snapshot: stored, changes: [], protections: [] };
    // a snapshot from before the protection was recorded has no ends: the first read only sets them (a baseline, no rows)
    const protections = stored.until ? protectionsOf(found.tiles, stored.until, found.scanAt, stored.scanAt) : [];
    const until = stored.until ? { ...stored.until, ...Object.fromEntries(protections.map((row) => [row.id, row.until])) } : endsOf(found.tiles);
    const changes = listed
        .filter((tile) => tile.id !== ROYAL_ID || tile.id in stored.tags) // the Royal City's first reading is a baseline, not a take
        .map((tile) => changeOf(tile.id, stored.tags[tile.id] ?? '', tile.tag, found.scanAt, stored.scanAt))
        .filter(Boolean)
        .sort((a, b) => ORDER.get(a.id) - ORDER.get(b.id));
    return { snapshot: { kid: found.kid, scanAt: found.scanAt, tags: { ...stored.tags, ...tags }, until }, changes, protections };
}

/** Records what the territory view `found` changed (null: the read had none): the changes, the protection rows and the snapshot in one batch. */
export async function recordChanges(env, found) {
    if (!found) return;
    const stored = await getDoc(env.DB, 'territory', 'snapshot');
    const { snapshot, changes, protections } = nextChanges(stored, found);
    if (snapshot === stored) return;
    await env.DB.batch([
        ...changes.map((change) => putStatement(env.DB, 'territory_change', changeRowId(change), change)),
        ...protections.map((row) => putStatement(env.DB, 'territory_protect', changeRowId(row), row)),
        putStatement(env.DB, 'territory', 'snapshot', snapshot),
    ]);
    if (protections.length > 0) console.log(`server ${found.kid}: ${protections.length} protection rows recorded`);
}

/** The newest `SHOW_CHANGES` changes, newest first (none before the first one is found). */
export async function readChanges(env) {
    return (await latestDocs(env.DB, 'territory_change', SHOW_CHANGES)).map((text) => JSON.parse(text));
}
