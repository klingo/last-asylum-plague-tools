// The territory planner's state and the game's rules for it (pure, no DOM: the page, the Worker and the tests use it).
//
// The state is one document, `{ version, owners, steps }`:
//  - `owners` is who holds a tile by hand (`{ "x:y": alliance id }`, the tracker's id: a tag changes when an alliance renames itself), a fallback for what the tracker's map doesn't say (`ownersOf`: a tile the tracker's
//    map lists is always the tracker's);
//  - `steps` is the plan, a list of 1 to `MAX_STEPS` steps, each `{ take, release }`: what our alliance means to take next, in the order the admin
//    chose it, and what it means to give up, and an optional `date` ("YYYY-MM-DD", the day it is meant to be carried out; only a note: the rules don't use it). Step 1 starts from the owners as they are now, step 2 from them with step 1 done, step 3 with steps 1 and
//    2 done, and so on (`chain`, `foundation`). "Implemented" (`implement`) makes step 1 true in the hand-made owners and drops it.
//    A document saved before the steps, `{ version, owners, take, release }`, is read as step 1 (`validState`).
//
// The rules (`evaluate`) are the game's, as the user gave them:
//  - at most `HELD_LIMIT` (6 cities and 4 strongholds) are held at once, and at most `DAILY_LIMIT` (3 cities and 2 strongholds) are taken in a game
//    day, which a step is the batch of;
//  - a take must touch (diagonals count) a tile we hold, or one the plan takes before it;
//  - a tile marked for release counts as a neighbour only while we are below the limit of its kind: at the limit a release of that kind has to
//    happen first (it is done right before the take that needs the room, and no longer counts as a neighbour).
//  - a territory under protection (the tracker's `protected_until`, `protection` below: `{ id: ms }`) can only be taken in a step with a planned `date` whose
//    day ends after the protection does (`dayEnd`); a step without a date isn't checked, nor is a tile an earlier step gave up (its old timer is of no interest).
// Not checked: that the territory stays connected after a release, the days the levels open on, the RES.

import { gameDayEnd } from '../shell/game-time.js';
import { allianceById, tagKey } from './alliances.js';
import { DAILY_LIMIT, HELD_LIMIT, TILES, isTakeable, neighbours, tileById } from './grid.js';

/** The longest a list of a step may be (the rules refuse far fewer: this only keeps a broken document out). */
const MAX_MARKS = 30;
/** The most steps a plan may have. */
export const MAX_STEPS = 10;

const emptyStep = () => ({ take: [], release: [] });
/** A new document: nothing held by hand, three empty steps. */
export const emptyState = () => ({ version: 0, owners: {}, steps: [emptyStep(), emptyStep(), emptyStep()] });

/** A tile id that is a tile of the map that can be taken. */
const takeableId = (id) => typeof id === 'string' && tileById(id) !== undefined && isTakeable(tileById(id));

/** Whether a text is a real calendar day, "YYYY-MM-DD". */
const validDate = (text) => typeof text === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(text) && new Date(`${text}T00:00:00Z`).toJSON()?.slice(0, 10) === text;

/** A step as it is kept, or null: lists of takeable tiles without repeats, no tile both taken and released, a real day or none. */
function validStep(step) {
    if (!step || typeof step !== 'object') return null;
    const { take, release, date } = step;
    if (date !== undefined && date !== null && !validDate(date)) return null;
    if (!Array.isArray(take) || !Array.isArray(release) || take.length > MAX_MARKS || release.length > MAX_MARKS) return null;
    const ids = [...take, ...release];
    if (!ids.every(takeableId) || new Set(ids).size !== ids.length) return null;
    return { take: [...take], release: [...release], ...(date ? { date } : {}) };
}

/**
 * The document as it is kept, or null where it isn't one: a version, owners that are takeable tiles with an alliance id (a positive integer), and 1 to
 * `MAX_STEPS` steps (a tile may come up in several steps: taken in one, released in a later one). The older `{ take, release }` is step 1 of three.
 */
export function validState(doc) {
    if (!doc || typeof doc !== 'object' || !Number.isInteger(doc.version) || doc.version < 0) return null;
    const { owners } = doc;
    if (!owners || typeof owners !== 'object' || Array.isArray(owners)) return null;
    const given = Array.isArray(doc.steps) ? doc.steps : Array.isArray(doc.take) ? [{ take: doc.take, release: doc.release }, emptyStep(), emptyStep()] : null;
    if (!given || given.length < 1 || given.length > MAX_STEPS) return null;
    const steps = given.map(validStep);
    if (steps.includes(null)) return null;
    const cleaned = {};
    for (const [id, aid] of Object.entries(owners)) {
        if (!takeableId(id) || !Number.isInteger(aid) || aid <= 0) return null;
        cleaned[id] = aid;
    }
    return { version: doc.version, owners: cleaned, steps };
}

/**
 * Who holds each tile: `{ "x:y": { aid, tag, source } }` with `source` `api` or `hand`, `aid` the alliance id (`null` where the tracker's row has none) and `tag` the one to show. A tile the tracker's map lists
 * (`api`: `[{ id, tag, allianceId }]`, an empty tag for a tile nobody holds) is the tracker's; any other tile is the hand-made owner, if there is one: its tag is the tracker's current one
 * for that alliance where the map shows it somewhere, else the listed one (`ALLIANCES`).
 */
export function ownersOf(api, hand) {
    const owners = {};
    const live = new Map((api ?? []).filter((row) => row.allianceId && tagKey(row.tag)).map((row) => [row.allianceId, tagKey(row.tag)]));
    for (const [id, aid] of Object.entries(hand ?? {})) owners[id] = { aid, tag: live.get(aid) ?? allianceById(aid)?.tag ?? '', source: 'hand' };
    for (const row of api ?? []) {
        const tag = tagKey(row.tag);
        if (tag) owners[row.id] = { aid: row.allianceId ?? null, tag, source: 'api' };
        else delete owners[row.id];
    }
    return owners;
}

/**
 * How many cities and strongholds each alliance holds (the Royal City is nobody's here) and what they give per hour: `[{ aid, tag, city, stronghold, total, charcoal, crystals }]`, the most territories
 * first, then the most Fire Crystals per hour, then the most Charcoal per hour, then by tag. An alliance is its id (a holder without one: its tag), so a renamed alliance is one row. Alliances that hold nothing are left out. `owners` is `ownersOf`'s or a step's.
 */
export function tally(owners) {
    const rows = new Map();
    for (const tile of TILES) {
        const owner = isTakeable(tile) ? owners[tile.id] : null;
        if (!owner) continue;
        const key = owner.aid ?? owner.tag;
        const row = rows.get(key) ?? { aid: owner.aid, tag: owner.tag, city: 0, stronghold: 0, total: 0, charcoal: 0, crystals: 0 };
        row[tile.kind]++;
        row.total++;
        row.charcoal += tile.income.charcoal;
        row.crystals += tile.income.crystals;
        rows.set(key, row);
    }
    return [...rows.values()].sort((a, b) => b.total - a.total || b.crystals - a.crystals || b.charcoal - a.charcoal || a.tag.localeCompare(b.tag));
}

/** The tiles the alliance `aid` holds, as a set of ids. */
function heldBy(owners, aid) {
    return new Set(TILES.filter((tile) => isTakeable(tile) && aid != null && owners[tile.id]?.aid === aid).map((tile) => tile.id));
}

/**
 * When the planned day `date` ("YYYY-MM-DD") is over, in ms: the game's day, which starts at the 02:00 UTC reset (server time is UTC-2), so the day D ends at D+1 02:00 UTC.
 * The same for everybody, whatever their time zone.
 */
export const dayEnd = gameDayEnd;

const countKind = (ids, kind) => [...ids].filter((id) => tileById(id).kind === kind).length;
const countsOf = (ids) => ({ city: countKind(ids, 'city'), stronghold: countKind(ids, 'stronghold') });

/**
 * Walks the plan against the rules. Returns `{ actions, held, after, taken }`:
 *  - `actions`, in the order to carry them out: the takes in their order, each preceded by the release that makes room for it (its `releaseFirst`), then the other
 *    releases, each `{ type, id, ok, reason?, via?, releaseFirst? }`: `reason` is `already_held` /
 *    `not_held` (the map moved on: nothing to do, not counted), `protected` (still under protection at the end of the step's day), `daily_limit`, `held_limit` or `not_adjacent` where a take can't be; `via` the neighbour
 *    a take rests on, `releaseFirst` the tile that has to be released before it to make room;
 *  - `held` and `after`, how many cities and strongholds are held now and once the whole plan is done, `taken` how many the plan takes.
 */
export function evaluate({ take, release, date }, owners, aid, protection = {}) {
    const deadline = date ? dayEnd(date) : null;
    const held = heldBy(owners, aid);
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
        if (deadline !== null && protection[id] > deadline) {
            result.reason = 'protected';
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

/** The ids of the tiles a new take, added after the ones already planned in `step`, would be valid on (tiles we don't hold and haven't marked). */
export function candidates(step, owners, aid, protection = {}) {
    const held = heldBy(owners, aid);
    const marked = new Set([...step.take, ...step.release]);
    return TILES.filter((tile) => isTakeable(tile) && !held.has(tile.id) && !marked.has(tile.id)).filter((tile) => {
        const { actions } = evaluate({ ...step, take: [...step.take, tile.id] }, owners, aid, protection);
        return actions.find((action) => action.type === 'take' && action.id === tile.id).ok;
    }).map((tile) => tile.id);
}

/**
 * What a click on a tile does to a step (`owners`: who holds what at the start of that step): `{ step }` with the new step, or `{ refused }` with why it
 * can't (a reason of `evaluate`, or `royal`). A marked tile is unmarked; a tile we hold is marked for release; any other is marked to be taken if the
 * rules allow it as the last take.
 */
export function toggle(step, owners, aid, id, protection = {}) {
    const tile = tileById(id);
    if (!tile || !isTakeable(tile)) return { refused: 'royal' };
    if (step.take.includes(id)) return { step: { ...step, take: step.take.filter((other) => other !== id) } };
    if (step.release.includes(id)) return { step: { ...step, release: step.release.filter((other) => other !== id) } };
    if (heldBy(owners, aid).has(id)) return { step: { ...step, release: [...step.release, id] } };
    const next = { ...step, take: [...step.take, id] };
    const { actions } = evaluate(next, owners, aid, protection);
    const added = actions.find((action) => action.type === 'take' && action.id === id);
    return added.ok ? { step: next } : { refused: added.reason };
}

/** The owners once a step is done: its takes are ours (`source: 'step'`, `step` its index), the tiles it releases nobody's. Actions the rules refuse change nothing. */
function applyStep(step, owners, aid, index, protection) {
    const evaluation = evaluate(step, owners, aid, protection);
    const next = { ...owners };
    const tag = Object.values(owners).find((owner) => owner.aid === aid)?.tag ?? allianceById(aid)?.tag ?? ''; // the tag to show on what the step takes: ours as the map has it now
    for (const action of evaluation.actions) {
        if (!action.ok) continue;
        if (action.type === 'take') next[action.id] = { aid, tag, source: 'step', step: index };
        else delete next[action.id];
    }
    return { evaluation, owners: next };
}

/**
 * Every step on its foundation: `[{ owners, released, evaluation }]`, `owners` being who holds what when the step starts (the owners given, with the steps
 * before it done), `released` the tiles an earlier step gave up and nobody has taken since (`{ id: index of that step }`) and `evaluation` the step's
 * `evaluate` answer on them, `protection` the protection that counted in it. `protection` is `{ id: ms }`, the end of each tile's protection (none: no tile is protected).
 */
export function chain(owners, steps, aid, protection = {}) {
    const out = [];
    let current = owners;
    let gone = {};
    steps.forEach((step, index) => {
        const open = Object.fromEntries(Object.entries(protection).filter(([id]) => gone[id] === undefined)); // a tile an earlier step gave up has no protection of interest
        const done = applyStep(step, current, aid, index, open);
        out.push({ owners: current, released: gone, evaluation: done.evaluation, protection: open });
        gone = { ...gone };
        for (const action of done.evaluation.actions) {
            if (!action.ok) continue;
            if (action.type === 'release') gone[action.id] = index;
            else delete gone[action.id];
        }
        current = done.owners;
    });
    return out;
}

/** Who holds what when step `index` starts. */
export const foundation = (owners, steps, index, aid, protection = {}) => chain(owners, steps.slice(0, index + 1), aid, protection)[index].owners;

/** The state with an empty step added at the end (as it is where there are `MAX_STEPS` already). */
export const addStep = (state) => (state.steps.length >= MAX_STEPS ? state : { ...state, steps: [...state.steps, emptyStep()] });
/** The state without its last step (as it is where there is only one). A step in between is never removed. */
export const removeLastStep = (state) => (state.steps.length <= 1 ? state : { ...state, steps: state.steps.slice(0, -1) });
/** The step with its day set ("YYYY-MM-DD"), or, for an empty text, without one. */
export const withDate = (step, date) => {
    const { date: _old, ...rest } = step;
    return date ? { ...rest, date } : rest;
};

/** The state with step `index` replaced. */
export const setStep = (state, index, step) => ({ ...state, steps: state.steps.map((other, i) => (i === index ? step : other)) });

/**
 * "Implemented": step 1 has been done in the game. Its ok takes become ours and its ok releases nobody's in the hand-made owners (where the tracker lists
 * a tile its row still wins, until the next scan), step 1 is dropped and the later steps move down, so there is one step less (a plan with only that step keeps an
 * empty one: a plan has at least one). `owners` is who holds what now (`ownersOf`).
 */
export function implement(state, owners, aid, protection = {}) {
    const [first, ...rest] = state.steps;
    const hand = { ...state.owners };
    for (const action of evaluate(first, owners, aid, protection).actions) {
        if (!action.ok) continue;
        if (action.type === 'take') hand[action.id] = aid;
        else delete hand[action.id];
    }
    return { ...state, owners: hand, steps: rest.length > 0 ? rest : [emptyStep()] };
}

/** The state with a tile given to an alliance by hand (`aid` an alliance's id), or, for no id, left to nobody. */
export function paint(state, id, aid) {
    const owners = { ...state.owners };
    if (aid) owners[id] = aid;
    else delete owners[id];
    return { ...state, owners };
}
