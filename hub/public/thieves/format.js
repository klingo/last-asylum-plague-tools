// What the Thief Hunt page writes in its own way (pure, no DOM); the clock is the Pumpkin Caravans page's.
export { durationParts, fmt, fmtPower } from '../shell/format.js';
export { serverClock } from '../caravans/format.js';

/**
 * Where a thief stands at a moment (ms on the server's clock): `fair` once less than `fairGameMs` of it are left, else `reserved`
 * (for its own alliance), with `fairAt`, the moment it turns fair game. The rule is the same for every thief; `own` only says it is
 * one of the player's own alliance (`ownTag`, the tag of their refreshed profile; none without one: nobody is "own" then), which
 * the page draws in blue.
 */
export function thiefStatus(thief, nowMs, ownTag, fairGameMs) {
    const fairAt = thief.goneAt - fairGameMs;
    return { kind: nowMs >= fairAt ? 'fair' : 'reserved', fairAt, own: Boolean(ownTag) && thief.tag === ownTag };
}

/**
 * The thieves per alliance for the chart, `[{ tag, n }]`: the most first, then by tag, owners without an alliance ('') last among
 * equals.
 */
export function allianceCounts(thieves) {
    const counts = new Map();
    for (const { tag } of thieves) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts].map(([tag, n]) => ({ tag, n })).sort((a, b) => b.n - a.n || (a.tag === '') - (b.tag === '') || a.tag.localeCompare(b.tag));
}

/** The levels the level filter offers: 40 to 95 in steps of 5 (levels of the Worker's `LEVELS`; no filter shows all of them, up to 100). */
export const LEVEL_STEPS = Array.from({ length: 12 }, (_, i) => 40 + i * 5);

/** The level filter's value from text (a level of `LEVEL_STEPS`), else null: no filter. */
export function parseMaxLevel(value) {
    const level = Number(value);
    return value !== '' && value !== null && LEVEL_STEPS.includes(level) ? level : null;
}

/**
 * Whether a thief passes the level filter (`maxLevel`, null for none): its level is at most that. A thief whose level isn't known (a power the
 * table lacks) always passes: what can't be judged is not hidden.
 */
export const withinLevel = (thief, maxLevel) => maxLevel === null || thief.level === null || thief.level <= maxLevel;

/**
 * The listed thieves (`{ thief, status }`) that are fair game and whose id is not in `seen` (a Set of ids the page has already counted as
 * fair, or handled): the ones to alert for. Reserved thieves never are, nor is a `hidden` one (no place to go to yet).
 */
export const newlyFair = (seen, listed) => listed.filter(({ thief, status }) => status.kind === 'fair' && !thief.hidden && !seen.has(thief.id));

/** The thieves the player has dismissed (killed already), `{ id: goneAt }`, from the text in the storage: broken or expired entries are left out, junk is `{}`. */
export function parseDismissed(text, nowMs) {
    let parsed;
    try {
        parsed = JSON.parse(text ?? '{}');
    } catch {
        return {};
    }
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? pruneDismissed(parsed, nowMs) : {};
}

/** The dismissed thieves that are still there: an entry whose time (`goneAt`, a number) has passed, or is not a number, is dropped. */
export const pruneDismissed = (dismissed, nowMs) => Object.fromEntries(Object.entries(dismissed).filter(([, goneAt]) => Number.isFinite(goneAt) && goneAt > nowMs));
