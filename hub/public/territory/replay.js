// The Territory Plan's map history, one step per game day (pure, no DOM: the page and the tests use it).
//
// A step is the map as it stood at a daily reset (the game day starts at 02:00 UTC = 03:00 CET; the game server's time is UTC-2), the last "step" being the live map (Now). Nothing of the past
// is stored as a map: the page undoes the recorded ownership changes (`src/tools/territory/changes.js`, `GET /api/territory/changes`) from the owners the tracker gives now, newest first, which gives
// the owners at any moment (`ownersAt`). A change is dated by the scan that showed it (`at`), so a day is rough by up to one scan gap, as the Recent changes card is. Only ownership is replayed: the
// protection timers the Worker records are not read here (yet), and neither are the plan's marks, the hand-made owners or the Royal City's name (its holder is a tile like the others).

/** The hour of the game's daily reset, UTC. */
export const RESET_HOUR_UTC = 2;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The steps of the history: every reset (ms) from the first one at or after the oldest recorded change up to `nowMs`, oldest first (the map is known exactly from the oldest change on;
 * before it the recording hadn't started or the list is cut off), `[]` where nothing was recorded. `changes` is the route's list, newest first.
 */
export function replaySteps(changes, nowMs) {
    if (changes.length === 0) return [];
    const oldest = Math.min(...changes.map((change) => change.at));
    const steps = [];
    for (let day = Math.ceil((oldest - RESET_HOUR_UTC * HOUR_MS) / DAY_MS); day * DAY_MS + RESET_HOUR_UTC * HOUR_MS <= nowMs; day += 1) steps.push(day * DAY_MS + RESET_HOUR_UTC * HOUR_MS);
    return steps;
}

/**
 * The owners at the moment `ms`: `current` (`{ "x:y": { aid, tag, source } }`, the tracker's owners now, the Royal City's included) with every change after `ms` undone, newest first: a take gives the tile back to
 * the alliance it was taken from (nobody's where `from` is null), an abandon to the alliance that gave it up. A restored holder wears the tag the map gives its alliance now (an alliance that renamed itself
 * since keeps one name through the whole history), else the tag stored with the change.
 */
export function ownersAt(current, changes, ms) {
    const owners = { ...current };
    const live = new Map(Object.values(current).filter((owner) => owner.aid && owner.tag).map((owner) => [owner.aid, owner.tag]));
    const restored = (aid, tag) => ({ aid: aid ?? null, tag: (aid && live.get(aid)) || tag, source: 'api' });
    for (const change of changes.filter((one) => one.at > ms).sort((a, b) => b.at - a.at)) {
        if (change.kind === 'take') {
            if (change.from) owners[change.id] = restored(change.fromAid, change.from);
            else delete owners[change.id];
        } else owners[change.id] = restored(change.aid, change.tag);
    }
    return owners;
}

/** Whether two holders (`{ aid, tag }` or nothing) are the same alliance: by id where both have one, else by tag. */
const sameHolder = (a, b) => (a && b ? (a.aid != null && b.aid != null ? a.aid === b.aid : a.tag === b.tag) : !a && !b);

/** The ids of the tiles whose holder differs between two owner maps (net: a tile taken and given up again in between is the same). */
export function changedTiles(before, after) {
    return new Set([...new Set([...Object.keys(before), ...Object.keys(after)])].filter((id) => !sameHolder(before[id], after[id])));
}
