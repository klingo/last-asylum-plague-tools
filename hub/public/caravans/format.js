// What the Pumpkin Caravans page writes in its own way (pure, no DOM); the rest is shell/format.js.
import { TRACKER_SITE } from '../shell/format.js';

export { TRACKER_SITE, ageParts, durationParts, fmtPower } from '../shell/format.js';

/** The game's server time is UTC−2 all year (its day resets at its 00:00, our 02:00 UTC). */
export const SERVER_OFFSET_HOURS = -2;

/** A moment (ms) on the game's clock, as `23:15 ST` (ST = server time). */
export function serverClock(ms) {
    const server = new Date(ms + SERVER_OFFSET_HOURS * 3_600_000);
    return `${server.toISOString().slice(11, 16)} ST`;
}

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
