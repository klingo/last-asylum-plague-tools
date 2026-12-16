// What the Plunder Watch page writes in its own way (pure, no DOM); the rest is shell/format.js.
import { TRACKER_SITE, fmt } from '../shell/format.js';

export { DEFAULT_AVATAR, TRACKER_SITE, ageParts, avatarSrc, durationParts, fmt, fmtPower, isHttpsUrl } from '../shell/format.js';

/** A distance on the map: one decimal, apostrophe thousands (1'234.5). */
export function fmtDistance(value) {
    const [whole, decimals] = value.toFixed(1).split('.');
    return `${fmt(Number(whole))}.${decimals}`;
}

/**
 * Seconds of travel per unit of distance, measured once in the game: a distance of 131.7 took 2 min 50 s. The time is
 * taken as proportional to the distance (one measurement, so a second one would show whether it is).
 */
export const SECONDS_PER_UNIT = 170 / 131.7;

/** The estimated travel time in whole seconds for a distance on the map. */
export function travelSeconds(distance) {
    return Math.round(distance * SECONDS_PER_UNIT);
}

/**
 * Where a target's name links to: the tracker's map at their place (`/map?kid=&x=&y=&uid=`), or their player page while
 * the place is unknown; null without a valid id. Only whole numbers go into the address.
 */
export function targetUrl({ uid, kid, x, y }) {
    if (!/^\d+$/.test(String(uid))) return null;
    if ([kid, x, y].every((n) => Number.isInteger(n))) return `${TRACKER_SITE}/map?kid=${kid}&x=${x}&y=${y}&uid=${uid}`;
    return `${TRACKER_SITE}/player/${uid}`;
}

/** A place as the game writes it: `X 427 : Y 527`. */
export const fmtCoords = (x, y) => `X ${x} : Y ${y}`;

/** The resource with the largest share of a ratio (`{ grain, herb, timber }`), or null for no share or a tie at the top. */
export function dominantResource(ratio) {
  if (!ratio) return null;
  const shares = ['grain', 'herb', 'timber'].map((key) => [key, Number(ratio[key]) || 0]);
  const top = Math.max(...shares.map(([, share]) => share));
  const leaders = shares.filter(([, share]) => share === top);
  return top > 0 && leaders.length === 1 ? leaders[0][0] : null;
}

/**
 * The list sorted by the share of one resource (`grain`, `herb` or `timber`), largest first; targets without a share come
 * last. Equal shares keep the order they came in (the Worker's: nearest first). Without a resource the list as it is.
 */
export function sortByShare(targets, resource) {
  if (!resource) return targets;
  const share = (target) => target.ratio?.[resource] ?? -1;
  return [...targets].sort((a, b) => share(b) - share(a));
}

/**
 * The targets the map draws: those with a place, in the kingdom of the player's base (all of them while the base's kingdom is
 * unknown, and a target whose kingdom is unknown). `others` counts the placed targets left off because they are in another kingdom.
 */
export function mapTargets(targets, me) {
  const placed = targets.filter((target) => Number.isInteger(target.x) && Number.isInteger(target.y));
  const home = Number.isInteger(me?.kid) ? me.kid : null;
  const shown = home === null ? placed : placed.filter((target) => !Number.isInteger(target.kid) || target.kid === home);
  return { targets: shown, others: placed.length - shown.length };
}
