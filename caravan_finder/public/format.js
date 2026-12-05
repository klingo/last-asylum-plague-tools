// How the page writes times and ages (pure, no DOM: test/page.test.js imports it in Node).

/** The game's server time is UTC−2 all year (its day resets at its 00:00, our 02:00 UTC). */
export const SERVER_OFFSET_HOURS = -2;

/** A moment (ms) on the game's clock, as `23:15 ST` (ST = server time). */
export function serverClock(ms) {
    const server = new Date(ms + SERVER_OFFSET_HOURS * 3_600_000);
    return `${server.toISOString().slice(11, 16)} ST`;
}

/**
 * The map's edges where an answer has none (the tracker's `bounds`, 1 and 1000 on every server seen; `src/bounds.js`): the playable
 * squares are `min` to `max - 1` both ways, 0 and `max` are the border line around them.
 */
export const DEFAULT_BOUNDS = Object.freeze({ min: 1, max: 1000 });

/**
 * Where a caravan probably is at a moment (ms on the server's clock): on the straight line from its start to its
 * destination, as far along as the time passed since it left is of the time it takes. The data has no position, only the
 * two ends and the times, so this assumes a steady march on a straight line; `progress` is 0 to 1 (before it left / after
 * it arrived: the start / the destination).
 */
export function positionAt({ from, to, departedAt, arrivesAt }, ms) {
    const span = arrivesAt - departedAt;
    const progress = span > 0 ? Math.min(1, Math.max(0, (ms - departedAt) / span)) : 1;
    return { x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress, progress };
}

export const TRACKER_SITE = 'https://lastasylumtracker.com';

/** A server number from text or a number (a whole number from 1 to 9999, the range the Worker accepts), else null. */
export function parseServer(value) {
    const text = String(value ?? '').trim();
    if (!/^\d{1,4}$/.test(text)) return null;
    const server = Number(text);
    return server >= 1 ? server : null;
}

/** The server the address names with `?server=127` (null where there is none or it isn't a server number). */
export function serverFromSearch(search) {
    return parseServer(new URLSearchParams(search).get('server'));
}

/** The address's query with `server=<n>` set; every other parameter stays. */
export function searchWithServer(search, server) {
    const params = new URLSearchParams(search);
    params.set('server', String(server));
    return `?${params}`;
}

/** The tracker's page of a server's map, where its own "Update Map" button is; null for anything but a whole server number. */
export function mapUrl(kid) {
    return Number.isInteger(kid) && kid > 0 ? `${TRACKER_SITE}/map?kid=${kid}` : null;
}

/** A Pro member (Patreon) may update a map every 5 minutes instead of every 30: the seconds after the last update. */
export const PRO_COOLDOWN_SEC = 300;

/**
 * The state of a server's map update (the Worker's `update`: paused, outage, job, cooldownSec), sorted the way the tracker's
 * own page does: paused, a job running, a game outage, a job waiting, a cooldown still left, else ready. `cooldownSec` is
 * what is left now (the answer's, less the time since it came). A cooldown that has run for `PRO_COOLDOWN_SEC` already is
 * `pro`: over for a Pro member, who may update now, not yet for everybody else.
 */
export function updateKind(update, cooldownSec = update.cooldownSec) {
    if (update.paused) return 'paused';
    if (update.job?.status === 'running') return 'running';
    if (update.outage) return 'outage';
    if (update.job?.status === 'queued') return 'queued';
    if (cooldownSec <= 0) return 'ready';
    return update.cooldownTotalSec - cooldownSec >= PRO_COOLDOWN_SEC ? 'pro' : 'cooldown';
}

/** A might short: 189.6M, 1.25B, 52.3K; the plain number below a thousand, an em dash for none. */
export function fmtPower(value) {
    if (!Number.isFinite(value)) return '—';
    if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
    if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
    if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
    return String(Math.round(value));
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

/** An age in seconds as the largest whole unit: `{ unit: 'min' | 'hour' | 'day', n }` (a minute at least, never negative). */
export function ageParts(seconds) {
    const s = Math.max(0, seconds);
    if (s >= 86400) return { unit: 'day', n: Math.floor(s / 86400) };
    if (s >= 3600) return { unit: 'hour', n: Math.floor(s / 3600) };
    return { unit: 'min', n: Math.max(1, Math.floor(s / 60)) };
}
