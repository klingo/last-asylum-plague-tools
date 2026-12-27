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
 * and the snapshot the next read is compared with, `territory` / `snapshot` = `{ kid, scanAt, tags }` (the server and the scan, ms, of the last read and each listed
 * tile's holder's tag, `{ id: tag }`, `''` for nobody). The page gets the newest `SHOW_CHANGES` (`readChanges`).
 *
 * Nothing is recorded (the snapshot only moves on) on the first read, for another server (a new baseline), where the scan is unknown or not newer than the
 * snapshot's. A tile the new read doesn't list keeps its old tag (unknown is not a change).
 */
import { getDoc, latestDocs, putStatement } from '../../db.js';
import { TILES } from '../../../public/territory/grid.js';

/** How many of the newest changes the route gives (the page shows 10 of them, 50 on request). */
export const SHOW_CHANGES = 50;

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

/**
 * What a read brings: `stored` (the snapshot, `null` where there is none) and `found` (the territory view, `findTerritories`' answer) give `{ snapshot, changes }`, the
 * snapshot as it is now (`stored` itself where nothing moves on) and the changes the read found (none for a baseline).
 */
export function nextChanges(stored, found) {
    if (!found || !Number.isFinite(found.scanAt)) return { snapshot: stored, changes: [] };
    const listed = listedOf(found);
    const tags = Object.fromEntries(listed.map((tile) => [tile.id, tile.tag]));
    if (!stored || stored.kid !== found.kid) return { snapshot: { kid: found.kid, scanAt: found.scanAt, tags }, changes: [] };
    if (found.scanAt <= stored.scanAt) return { snapshot: stored, changes: [] };
    const changes = listed
        .filter((tile) => tile.id !== ROYAL_ID || tile.id in stored.tags) // the Royal City's first reading is a baseline, not a take
        .map((tile) => changeOf(tile.id, stored.tags[tile.id] ?? '', tile.tag, found.scanAt, stored.scanAt))
        .filter(Boolean)
        .sort((a, b) => ORDER.get(a.id) - ORDER.get(b.id));
    return { snapshot: { kid: found.kid, scanAt: found.scanAt, tags: { ...stored.tags, ...tags } }, changes };
}

/** Records what the territory view `found` changed (null: the read had none): the changes and the snapshot in one batch. */
export async function recordChanges(env, found) {
    if (!found) return;
    const stored = await getDoc(env.DB, 'territory', 'snapshot');
    const { snapshot, changes } = nextChanges(stored, found);
    if (snapshot === stored) return;
    await env.DB.batch([...changes.map((change) => putStatement(env.DB, 'territory_change', changeRowId(change), change)), putStatement(env.DB, 'territory', 'snapshot', snapshot)]);
}

/** The newest `SHOW_CHANGES` changes, newest first (none before the first one is found). */
export async function readChanges(env) {
    return (await latestDocs(env.DB, 'territory_change', SHOW_CHANGES)).map((text) => JSON.parse(text));
}
