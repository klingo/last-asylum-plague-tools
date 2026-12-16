// What the Thief Hunt page writes in its own way (pure, no DOM); the clock is the Pumpkin Caravans page's.
export { durationParts, fmt, fmtPower } from '../shell/format.js';
export { serverClock } from '../caravans/format.js';

/**
 * Where a thief stands at a moment (ms on the server's clock): `fair` from its `fairAt` on (the Worker's rule), else `reserved`
 * (for its owner's side), with that `fairAt`. `own` only says it is
 * one of the player's own alliance (`ownTag`, the tag of their refreshed profile; none without one: nobody is "own" then), which
 * the page draws in blue.
 */
export function thiefStatus(thief, nowMs, ownTag) {
    const { fairAt } = thief;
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

/** The levels of the game's thieves, which the level filter offers as both ends of its range: 5 to 100 in steps of 5 (the Worker's `LEVELS`). */
export const LEVEL_STEPS = Array.from({ length: 20 }, (_, i) => 5 + i * 5);

/** A bound of the level filter from text: a level of `LEVEL_STEPS`, else null. So is `open`, the step that leaves nothing out. */
function parseBound(value, open) {
    const level = Number(value);
    return level !== open && LEVEL_STEPS.includes(level) ? level : null;
}

/** The lowest level to show, null for no lower bound. */
export const parseMinLevel = (value) => parseBound(value, LEVEL_STEPS[0]);

/** The highest level to show, null for no upper bound. */
export const parseMaxLevel = (value) => parseBound(value, LEVEL_STEPS.at(-1));

/**
 * Whether a thief passes the level filter (`min` and `max`, null for no bound): its level is within them. A thief whose level isn't known (a
 * power the table lacks) always passes: what can't be judged is not hidden.
 */
export const withinLevels = (thief, min, max) => thief.level === null || ((min === null || thief.level >= min) && (max === null || thief.level <= max));

/** The herbs a thief of each level gives (the figures are the user's, from the game). */
export const HERBS = new Map([
    [5, 702_000],
    [10, 735_000],
    [15, 769_000],
    [20, 802_000],
    [25, 836_000],
    [30, 869_000],
    [35, 902_000],
    [40, 936_000],
    [45, 969_000],
    [50, 1_003_000],
    [55, 1_053_000],
    [60, 1_103_000],
    [65, 1_153_000],
    [70, 1_203_000],
    [75, 1_253_000],
    [80, 1_303_000],
    [85, 1_353_000],
    [90, 1_403_000],
    [95, 1_453_000],
    [100, 1_504_000],
]);

/** The herbs of a thief's level, null where the level (or its figure) isn't known. */
export const herbsOf = (level) => HERBS.get(level) ?? null;

/** Herbs short: 702K, 1.05M (two decimals keep every level apart). */
export const fmtHerbs = (value) => (value >= 1e6 ? `${(value / 1e6).toFixed(2)}M` : `${Math.round(value / 1e3)}K`);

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
