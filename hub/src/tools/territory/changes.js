/**
 * The ownership changes of the home server's territories, found by comparing two reads of the tracker's map (every read of the home map goes through
 * `../caravans/index.js` `handleView`, which calls `recordChanges` after it kept the views: no request of its own).
 *
 * The tracker has no capture time for a territory (`fight_at` means something unknown), so a change is dated by the two scans it falls between: it
 * happened after `since` (the scan of the snapshot) and by `at` (the scan that shows it). Rough by design; a tile taken and lost again between two reads
 * is not seen. Hand-made owners never count: they are the admin's guesses, not events.
 *
 * One document, `documents` 'territory' / 'changes' = `{ kid, scanAt, tags, changes }`: the server and the scan (ms) of the snapshot, `tags` the holder's
 * tag of each tile it listed (`{ id: tag }`, `''` for nobody), `changes` the newest `KEEP_CHANGES`, newest first. A change is
 * `{ id, kind, tag, from, at, since }`: `kind` is `take` (`tag` holds the tile now, `from` held it before, `null` for nobody) or `abandon` (`tag` held
 * it, nobody does now; `from` is `null`); `at` and `since` are scans in ms.
 *
 * Nothing is recorded (the snapshot only moves on) on the first read, for another server (a new baseline), where the scan is unknown or not newer than the
 * snapshot's. A tile the new read doesn't list keeps its old tag (unknown is not a change).
 */
import { getDoc, putDoc } from '../../db.js';
import { TILES } from '../../../public/territory/grid.js';

export const KEEP_CHANGES = 10;

const ORDER = new Map(TILES.map((tile, i) => [tile.id, i]));

/** The change of one tile from holder `before` to `now` ('' for nobody), `null` where there is none. */
function changeOf(id, before, now, at, since) {
    if (before === now) return null;
    if (now) return { id, kind: 'take', tag: now, from: before || null, at, since };
    return { id, kind: 'abandon', tag: before, from: null, at, since };
}

/**
 * The document after a read: `stored` (null where there is none) and `found` (the territory view, `findTerritories`' answer). Returns `stored` itself where nothing
 * changes, so that the caller writes only a different document.
 */
export function nextChanges(stored, found) {
    if (!found || !Number.isFinite(found.scanAt)) return stored;
    const tags = Object.fromEntries(found.tiles.map((tile) => [tile.id, tile.tag]));
    if (!stored || stored.kid !== found.kid) return { kid: found.kid, scanAt: found.scanAt, tags, changes: [] };
    if (found.scanAt <= stored.scanAt) return stored;
    const changed = found.tiles
        .map((tile) => changeOf(tile.id, stored.tags[tile.id] ?? '', tile.tag, found.scanAt, stored.scanAt))
        .filter(Boolean)
        .sort((a, b) => ORDER.get(a.id) - ORDER.get(b.id));
    return { kid: found.kid, scanAt: found.scanAt, tags: { ...stored.tags, ...tags }, changes: [...changed, ...stored.changes].slice(0, KEEP_CHANGES) };
}

/** Records what the territory view `found` changed (null: the read had none). */
export async function recordChanges(env, found) {
    if (!found) return;
    const stored = await getDoc(env.DB, 'territory', 'changes');
    const next = nextChanges(stored, found);
    if (next !== stored) await putDoc(env.DB, 'territory', 'changes', next);
}

/** The changes the page shows, newest first (none before the first baseline). */
export async function readChanges(env) {
    return (await getDoc(env.DB, 'territory', 'changes'))?.changes ?? [];
}
