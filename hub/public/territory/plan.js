// The territory planner's state and the game's rules for it (pure, no DOM: the page, the Worker and the tests use it).
//
// The state is one document, `{ version, owners, take, release }`:
//  - `owners` is who holds a tile by hand (`{ "x:y": TAG }`), a fallback for what the tracker's map doesn't say (`ownersOf`: a tile the tracker's
//    map lists is always the tracker's);
//  - `take` is what our alliance means to take next, in the order the admin chose it; `release` what it means to give up.
//
// The rules (`evaluate`) are the game's, as the user gave them:
//  - at most `HELD_LIMIT` (6 cities and 4 strongholds) are held at once, and at most `DAILY_LIMIT` (3 cities and 2 strongholds) are taken in a game
//    day, which the plan is the next one of;
//  - a take must touch (diagonals count) a tile we hold, or one the plan takes before it;
//  - a tile marked for release counts as a neighbour only while we are below the limit of its kind: at the limit a release of that kind has to
//    happen first (it is done right before the take that needs the room, and no longer counts as a neighbour).
// Not checked: that the territory stays connected after a release, the days the levels open on, the RES.

import { tagKey } from './alliances.js';
import { DAILY_LIMIT, HELD_LIMIT, TILES, isTakeable, neighbours, tileById } from './grid.js';

/** The longest a list of a document may be (the rules refuse far fewer: this only keeps a broken document out). */
const MAX_MARKS = 30;

export const emptyState = () => ({ version: 0, owners: {}, take: [], release: [] });

/** A tile id that is a tile of the map that can be taken. */
const takeableId = (id) => typeof id === 'string' && tileById(id) !== undefined && isTakeable(tileById(id));

/**
 * The document as it is kept, or null where it isn't one: a version, owners that are takeable tiles with an alliance tag (made upper case), and
 * lists of takeable tiles without repeats, no tile both taken and released.
 */
export function validState(doc) {
    if (!doc || typeof doc !== 'object' || !Number.isInteger(doc.version) || doc.version < 0) return null;
    const { owners, take, release } = doc;
    if (!owners || typeof owners !== 'object' || Array.isArray(owners)) return null;
    if (!Array.isArray(take) || !Array.isArray(release) || take.length > MAX_MARKS || release.length > MAX_MARKS) return null;
    const cleaned = {};
    for (const [id, tag] of Object.entries(owners)) {
        const key = typeof tag === 'string' ? tagKey(tag) : '';
        if (!takeableId(id) || !/^[A-Z0-9]{1,12}$/.test(key)) return null;
        cleaned[id] = key;
    }
    const ids = [...take, ...release];
    if (!ids.every(takeableId) || new Set(ids).size !== ids.length) return null;
    return { version: doc.version, owners: cleaned, take: [...take], release: [...release] };
}

/**
 * Who holds each tile: `{ "x:y": { tag, source } }` with `source` `api` or `hand`. A tile the tracker's map lists (`api`: `[{ id, tag }]`, an empty tag for
 * a tile nobody holds) is the tracker's; any other tile is the hand-made owner, if there is one.
 */
export function ownersOf(api, hand) {
    const owners = {};
    for (const [id, tag] of Object.entries(hand ?? {})) owners[id] = { tag: tagKey(tag), source: 'hand' };
    for (const row of api ?? []) {
        const tag = tagKey(row.tag);
        if (tag) owners[row.id] = { tag, source: 'api' };
        else delete owners[row.id];
    }
    return owners;
}

/** The tiles `tag` holds, as a set of ids. */
function heldBy(owners, tag) {
    const me = tagKey(tag);
    return new Set(TILES.filter((tile) => isTakeable(tile) && owners[tile.id]?.tag === me && me !== '').map((tile) => tile.id));
}

const countKind = (ids, kind) => [...ids].filter((id) => tileById(id).kind === kind).length;
const countsOf = (ids) => ({ city: countKind(ids, 'city'), stronghold: countKind(ids, 'stronghold') });

/**
 * Walks the plan against the rules. Returns `{ actions, held, after, taken }`:
 *  - `actions`, in the order to carry them out: the takes in their order, each preceded by the release that makes room for it (its `releaseFirst`), then the other
 *    releases, each `{ type, id, ok, reason?, via?, releaseFirst? }`: `reason` is `already_held` /
 *    `not_held` (the map moved on: nothing to do, not counted), `daily_limit`, `held_limit` or `not_adjacent` where a take can't be; `via` the neighbour
 *    a take rests on, `releaseFirst` the tile that has to be released before it to make room;
 *  - `held` and `after`, how many cities and strongholds are held now and once the whole plan is done, `taken` how many the plan takes.
 */
export function evaluate({ take, release }, owners, tag) {
    const held = heldBy(owners, tag);
    const current = new Set(held);
    const pending = { city: [], stronghold: [] };
    const results = new Map();
    for (const id of release) {
        if (held.has(id)) pending[tileById(id).kind].push(id);
        else results.set(`release:${id}`, { type: 'release', id, ok: false, reason: 'not_held' });
    }
    const taken = { city: 0, stronghold: 0 };
    for (const id of take) {
        const tile = tileById(id);
        const result = { type: 'take', id, ok: false };
        results.set(`take:${id}`, result);
        if (held.has(id)) {
            result.reason = 'already_held';
            continue;
        }
        const { kind } = tile;
        if (taken[kind] >= DAILY_LIMIT[kind]) {
            result.reason = 'daily_limit';
            continue;
        }
        const next = new Set(current);
        const atLimit = countKind(next, kind) >= HELD_LIMIT[kind];
        const freed = atLimit ? pending[kind][0] : undefined;
        if (atLimit && freed === undefined) {
            result.reason = 'held_limit';
            continue;
        }
        if (freed !== undefined) next.delete(freed);
        const via = neighbours(tile).find((other) => next.has(other.id));
        if (!via) {
            result.reason = 'not_adjacent';
            continue;
        }
        if (freed !== undefined) {
            pending[kind].shift();
            current.delete(freed);
            result.releaseFirst = freed;
        }
        current.add(id);
        taken[kind]++;
        Object.assign(result, { ok: true, via: via.id });
    }
    for (const id of release) {
        if (held.has(id)) results.set(`release:${id}`, { type: 'release', id, ok: true });
        current.delete(id);
    }
    // a take at the limit comes after the release that frees its place: that release moves up in front of it
    const actions = [];
    const listed = new Set();
    const push = (type, id) => {
        if (listed.has(`${type}:${id}`)) return;
        listed.add(`${type}:${id}`);
        actions.push(results.get(`${type}:${id}`));
    };
    for (const id of take) {
        const { releaseFirst } = results.get(`take:${id}`);
        if (releaseFirst !== undefined) push('release', releaseFirst);
        push('take', id);
    }
    for (const id of release) push('release', id);
    return { actions, held: countsOf(held), after: countsOf(current), taken };
}

/** The ids of the tiles a new take, added after the ones already planned, would be valid on (tiles we don't hold and haven't marked). */
export function candidates(state, owners, tag) {
    const held = heldBy(owners, tag);
    const marked = new Set([...state.take, ...state.release]);
    return TILES.filter((tile) => isTakeable(tile) && !held.has(tile.id) && !marked.has(tile.id)).filter((tile) => {
        const { actions } = evaluate({ take: [...state.take, tile.id], release: state.release }, owners, tag);
        return actions.find((action) => action.type === 'take' && action.id === tile.id).ok;
    }).map((tile) => tile.id);
}

/**
 * What a click on a tile does to the plan: `{ state }` with the new state, or `{ refused }` with why it can't (a reason of `evaluate`, or `royal`).
 * A marked tile is unmarked; a tile we hold is marked for release; any other is marked to be taken if the rules allow it as the last take.
 */
export function toggle(state, owners, tag, id) {
    const tile = tileById(id);
    if (!tile || !isTakeable(tile)) return { refused: 'royal' };
    if (state.take.includes(id)) return { state: { ...state, take: state.take.filter((other) => other !== id) } };
    if (state.release.includes(id)) return { state: { ...state, release: state.release.filter((other) => other !== id) } };
    if (heldBy(owners, tag).has(id)) return { state: { ...state, release: [...state.release, id] } };
    const next = { ...state, take: [...state.take, id] };
    const { actions } = evaluate(next, owners, tag);
    const added = actions.find((action) => action.type === 'take' && action.id === id);
    return added.ok ? { state: next } : { refused: added.reason };
}

/** The state with a tile given to an alliance by hand (`tag` an alliance's tag), or, for an empty tag, left to nobody. */
export function paint(state, id, tag) {
    const owners = { ...state.owners };
    const key = tagKey(tag);
    if (key) owners[id] = key;
    else delete owners[id];
    return { ...state, owners };
}
