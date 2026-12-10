// What the Thieves Watch page writes in its own way (pure, no DOM); the clock is the Pumpkin Caravans page's.
export { durationParts, fmt, fmtPower } from '../shell/format.js';
export { serverClock } from '../caravans/format.js';

/**
 * Where a thief stands at a moment (ms on the server's clock): `own` for a thief of the player's own alliance (`ownTag`, the tag of
 * their refreshed profile; none without one: nobody is "own" then), `fair` for one of another alliance with less than `fairGameMs`
 * left, else `reserved`, with `fairAt`, the moment it turns fair game.
 */
export function thiefStatus(thief, nowMs, ownTag, fairGameMs) {
    const fairAt = thief.goneAt - fairGameMs;
    if (ownTag && thief.tag === ownTag) return { kind: 'own', fairAt };
    return { kind: nowMs >= fairAt ? 'fair' : 'reserved', fairAt };
}

/** A thief's id on the page (the pointer on a row lights up its place on the map): its place and its time are unique enough. */
export const thiefId = (thief) => `${thief.x}:${thief.y}:${thief.goneAt}`;

/** The levels the level filter offers: 40 to 90 in steps of 10 (levels of the Worker's `LEVELS`; no filter shows all of them, up to 100). */
export const LEVEL_STEPS = [40, 50, 60, 70, 80, 90];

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
