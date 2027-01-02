/**
 * The ownership changes of the home server's territories, found by comparing two reads of the tracker's map (every read of the home map goes through
 * `../map/view.js` `handleView`, which calls `recordChanges` after it kept the views: no request of its own).
 *
 * The tracker has no capture time for a territory (`fight_at` means something unknown), so a change is dated by the two scans it falls between: it
 * happened after `since` (the scan of the snapshot) and by `at` (the scan that shows it). Rough by design; a tile taken and lost again between two reads
 * is not seen. Hand-made owners never count: they are the admin's guesses, not events. The Royal City (`royal` of the territory view, the tile in the middle of the map) is one of the tiles here: its
 * holder changes like any other's, from the first read that lists it on (the snapshots from before have no entry for it, which is no change).
 *
 * Stored in the territory tables (store.js, migration 0008), forever (nothing deletes a change): a row of `territory_changes` per change (`id` the tile; `kind` is `take`, `tag` holds it now and
 * `from` held it before, `null` for nobody, or `abandon`, `tag` held it and nobody does now, `from` `null`; `aid` and `fromAid` are those holders' alliance ids, `null` where there is none;
 * `at` and `since` are scans in ms), and the snapshot the next read is compared with, `territory_scan` and `territory_tiles` = `{ kid, scanAt, tags, ids, until }` in memory (the server and the scan, ms, of the last
 * read, each listed tile's holder's tag, `{ id: tag }`, `''` for nobody, and alliance id, `{ id: alliance id }`, `null` for nobody, and each tile's last known protection end, `{ id: Unix seconds }`).
 * The page gets the newest `HISTORY_LIMIT` (`readChanges`). Within one scan the takes are listed above the abandons (`withinRead`: the list is newest first and an alliance at its limit gives a tile up before it takes another), each in the map's reading order;
 * the order is not stored (the key is `(at, tile)`), it is figured on every read, so it applies to the changes recorded before as well.
 *
 * A holder is the alliance's id, not its tag: an alliance that renames itself (WLV became WINK) is no change, the snapshot only takes the new tag. Where a side has no id (nobody, a
 * row without one) the tags are compared instead.
 *
 * The protection timers are recorded too, for a later version of the map history (`public/territory/replay.js` replays ownership only; nothing reads these yet): a tile whose `protectedUntil` is a new end gives a row of
 * `territory_protections` = `{ id, until, was, at, since }` (`until` the new end in Unix seconds, `was` the last known one, `null` for none), so that undoing the
 * row restores the protection before it. They are a table apart from the changes so that the changes the page lists are not diluted. A difference of `PROTECT_JITTER_S` or less is the same protection
 * (no row); a tile with no protection now writes nothing and keeps its last end (the end is in the past then: expiry is implicit).
 *
 * Nothing is recorded (the snapshot only moves on) on the first read, for another server (a new baseline), where the scan is unknown or not newer than the
 * snapshot's. A tile the new read doesn't list keeps its old tag and protection (unknown is not a change).
 */
import { TILES } from '../../../public/territory/grid.js';
import { READING_ORDER as ORDER, changeStatements, protectionStatements, readSnapshot, snapshotStatements, withinRead } from './store.js';

/** A protection end that moves by no more than this many seconds is the same protection (the tracker may round it differently between two scans). */
export const PROTECT_JITTER_S = 60;

const ROYAL_ID = TILES.find((tile) => tile.kind === 'royal').id;

/** The tiles a read lists with their holders: `{ id, tag, aid }` (`aid` the alliance id, `null` for nobody or where the row has none): the territories, and the Royal City where the map has it. */
const listedOf = (found) => [...found.tiles, ...(found.royal ? [{ id: ROYAL_ID, ...found.royal }] : [])].map((tile) => ({ id: tile.id, tag: tile.tag, aid: tile.allianceId ?? null }));

/**
 * The change of one tile from the holder `before` (`{ tag, aid }`, `tag` '' for nobody) to `now`, `null` where there is none. Two holders are the same alliance when
 * their ids are (an alliance that renames itself changes its tag, not its id), or, where one side has no id (nobody, a row without one, a snapshot from before the ids were kept), when their tags are.
 */
function changeOf(id, before, now, at, since) {
    if (before.aid !== null && now.aid !== null ? before.aid === now.aid : before.tag === now.tag) return null;
    if (now.tag) return { id, kind: 'take', tag: now.tag, from: before.tag || null, aid: now.aid, fromAid: before.aid, at, since };
    return { id, kind: 'abandon', tag: before.tag, from: null, aid: before.aid, fromAid: null, at, since };
}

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
    const ids = Object.fromEntries(listed.map((tile) => [tile.id, tile.aid]));
    if (!stored || stored.kid !== found.kid) return { snapshot: { kid: found.kid, scanAt: found.scanAt, tags, ids, until: endsOf(found.tiles) }, changes: [], protections: [] };
    if (found.scanAt <= stored.scanAt) return { snapshot: stored, changes: [], protections: [] };
    const protections = protectionsOf(found.tiles, stored.until, found.scanAt, stored.scanAt);
    const until = { ...stored.until, ...Object.fromEntries(protections.map((row) => [row.id, row.until])) };
    const changes = listed
        .filter((tile) => tile.id !== ROYAL_ID || tile.id in stored.tags) // the Royal City's first reading is a baseline, not a take
        .map((tile) => changeOf(tile.id, { tag: stored.tags[tile.id] ?? '', aid: stored.ids[tile.id] ?? null }, tile, found.scanAt, stored.scanAt))
        .filter(Boolean)
        .sort(withinRead);
    return { snapshot: { kid: found.kid, scanAt: found.scanAt, tags: { ...stored.tags, ...tags }, ids: { ...stored.ids, ...ids }, until }, changes, protections };
}

/** Records what the territory view `found` changed (null: the read had none): the changes, the protection rows and the snapshot in one batch. */
export async function recordChanges(env, found) {
    if (!found) return;
    const stored = await readSnapshot(env.DB);
    const { snapshot, changes, protections } = nextChanges(stored, found);
    if (snapshot === stored) return;
    await env.DB.batch([...changeStatements(env.DB, changes), ...protectionStatements(env.DB, protections), ...snapshotStatements(env.DB, stored, snapshot)]);
    if (protections.length > 0) console.log(`server ${found.kid}: ${protections.length} protection rows recorded`);
}
