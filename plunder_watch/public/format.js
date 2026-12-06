// How the page writes numbers, ages and picture links (pure, no DOM: test/page.test.js imports it in Node).
// One number style in every language: apostrophe thousands, point decimals (20'000, 189.6M, 123.4).

/** A whole number with apostrophe thousands: 94'150'367. */
export function fmt(value) {
    return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

/** A might short: 189.6M, 1.25B; an em dash for none. */
export function fmtPower(value) {
    if (value === null || value === undefined) return '—';
    if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
    if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
    if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
    return String(Math.round(value));
}

/** A distance on the map: one decimal, apostrophe thousands (1'234.5). */
export function fmtDistance(value) {
    const [whole, decimals] = value.toFixed(1).split('.');
    return `${fmt(Number(whole))}.${decimals}`;
}

/** Whether a value is an https link: the only kind of picture address the page loads (it comes from the tracker's data). */
export function isHttpsUrl(value) {
    return typeof value === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(value);
}

export const TRACKER_SITE = 'https://lastasylumtracker.com';
/** The picture of a player without an avatar link or a default head of their own. */
export const DEFAULT_AVATAR = `${TRACKER_SITE}/static/avatars/head_90001.png`;

/**
 * The picture address of a player: their avatar link (the tracker gives a relative `/static/...` one for a default head,
 * which lives on its own site), else the default head their `icon_id` names, else `DEFAULT_AVATAR`. Always an https address.
 */
export function avatarSrc(avatarUrl, iconId) {
    if (isHttpsUrl(avatarUrl)) return avatarUrl;
    if (typeof avatarUrl === 'string' && /^\/static\/[\w./-]+$/.test(avatarUrl) && !avatarUrl.includes('..')) {
        return `${TRACKER_SITE}${avatarUrl}`;
    }
    if (Number.isInteger(iconId) && iconId > 0) return `${TRACKER_SITE}/static/avatars/head_${iconId}.png`;
    return DEFAULT_AVATAR;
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

/** A time in seconds as its largest two units: `[['min', 2], ['s', 50]]`, `[['h', 1], ['min', 5]]`; `[['s', 0]]` for none. */
export function durationParts(seconds) {
    const total = Math.max(0, Math.round(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours > 0) return minutes > 0 ? [['h', hours], ['min', minutes]] : [['h', hours]];
    if (minutes > 0) return secs > 0 ? [['min', minutes], ['s', secs]] : [['min', minutes]];
    return [['s', secs]];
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

/** An age in seconds as the largest whole unit: `{ unit: 'min' | 'hour' | 'day', n }` (a minute at least, never negative). */
export function ageParts(seconds) {
    const s = Math.max(0, seconds);
    if (s >= 86400) return { unit: 'day', n: Math.floor(s / 86400) };
    if (s >= 3600) return { unit: 'hour', n: Math.floor(s / 3600) };
    return { unit: 'min', n: Math.max(1, Math.floor(s / 60)) };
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
 * The targets the map draws: those with a place, in the kingdom of the player's base (all of them while the base's kingdom is
 * unknown, and a target whose kingdom is unknown). `others` counts the placed targets left off because they are in another kingdom.
 */
export function mapTargets(targets, me) {
  const placed = targets.filter((target) => Number.isInteger(target.x) && Number.isInteger(target.y));
  const home = Number.isInteger(me?.kid) ? me.kid : null;
  const shown = home === null ? placed : placed.filter((target) => !Number.isInteger(target.kid) || target.kid === home);
  return { targets: shown, others: placed.length - shown.length };
}
