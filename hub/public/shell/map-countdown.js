// The countdown ring of the pages that show a server's map (Pumpkin Caravans, Visitors, Thief Hunt, Territory Plan): a circle that fills up to the next automatic
// update of the map, with the time left in the middle (the look is map-update.css, the state it shows is the Worker's, see `publicState` in
// src/tools/caravans/update.js). The Territory Plan's ring (`spinner`) turns into a spinning wheel when the countdown is over. `countdownOf` works out what to show (pure); `ringOf` draws it; map-update.js keeps it running.
import { KEY_GAP_MS } from '../caravans/servers.js';
import { updateKind } from './format.js';
import { s } from './map.js';

const RADIUS = 44;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** The ring is full at this many seconds, whatever the interval of the scans is (the key's ten minutes): a page opened with 5:00 left shows it half full, and with more keys it never shows more than the time left. */
const FULL_RING_SEC = KEY_GAP_MS / 1000;

// The texts of the states in which nothing can happen.
const FROZEN = { outage: 'update.outage', paused: 'update.paused', budget: 'update.budget' };

/** Seconds as `m:ss`. */
export const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/**
 * How long until the next update of the map starts by itself (whole seconds, 0: now or any moment): what the Worker said (`nextAutoSec`, less
 * `elapsedSec` since it said it) or, where it said nothing, `left`, the seconds the kingdom and the keys still refuse a scan.
 */
export function waitSec(update, left, elapsedSec) {
    const auto = update.nextAutoSec === null || update.nextAutoSec === undefined ? 0 : Math.max(0, update.nextAutoSec - elapsedSec);
    return Math.ceil(Math.max(auto, left));
}

/** The frames of `spinner` mode: a quarter of the circle turning (map-update.css) while a map is being made or waited for, and what stays when none comes in time. */
const UPDATING = { state: 'updating', fraction: 0.25, main: '', caption: 'update.ring_updating' };
export const OVERDUE = { state: 'overdue', fraction: 0, main: '–', caption: 'update.ring_overdue' };

/**
 * What the ring shows for the Worker's `update` state: `{ state, fraction, main, caption, vars }`. `state` is a word for the colour (`counting`,
 * `behind` while the home server goes first, `manual` while it waits for a first scan by hand, `starting`, `running`, `queued`, or `outage`, `paused`, `budget` while nothing can happen), `fraction`
 * how much of the circle is filled (0 to 1), `main` the text in the middle, `caption` the key of the text beside it (with `vars`). `left` is the
 * seconds the button is still locked (the page knows the map's own scan time), `elapsedSec` the time since the state was read.
 * With `spinner` (the Territory Plan) a scan that goes (`queued`, `running`) and a countdown that is over (`starting`) are one frame, `updating`, and `waiting` (the map
 * shown lags behind a scan that has finished) holds it as long as that lasts. The frame of a countdown that is over or waited for has `due: true`, so that the page can tell
 * how long a map has been due (map-update.js turns it into `OVERDUE`).
 */
export function countdownOf(update, left, elapsedSec, { spinner = false, waiting = false } = {}) {
    const kind = updateKind(update, left);
    if (spinner && (kind === 'running' || kind === 'queued')) return UPDATING;
    if (kind === 'running') return { state: 'running', fraction: (update.job?.progressPct ?? 0) / 100, main: `${update.job?.progressPct ?? 0}%`, caption: 'update.ring_running' };
    if (kind === 'queued') {
        const position = update.job?.queuePosition ?? null;
        return { state: 'queued', fraction: 0, main: '…', caption: position === null ? 'update.queued_plain' : 'update.queued', vars: { position } };
    }
    if (FROZEN[kind]) return { state: kind, fraction: 0, main: '–', caption: FROZEN[kind] };
    if (spinner && waiting) return { ...UPDATING, due: true };
    if (update.manual) {
        const locked = Math.ceil(left);
        return { state: 'manual', fraction: Math.min(1, locked / FULL_RING_SEC), main: locked > 0 ? clock(locked) : '▶', caption: locked > 0 ? 'update.ring_manual_wait' : 'update.ring_manual' };
    }
    const wait = waitSec(update, left, elapsedSec);
    if (wait <= 0) return spinner ? { ...UPDATING, due: true } : { state: 'starting', fraction: 0, main: '…', caption: 'update.ring_starting' };
    const fraction = Math.min(1, wait / FULL_RING_SEC);
    return { state: update.behindHome ? 'behind' : 'counting', fraction, main: clock(wait), caption: update.behindHome ? 'update.ring_behind_home' : 'update.ring_next' };
}

/** Draws the ring: `{ element, set }`, `set({ state, fraction, main })` changes it in place (once a second, without drawing it anew). */
export function ringOf(h) {
    const arc = s('circle', { class: 'ring-arc', cx: 50, cy: 50, r: RADIUS, 'stroke-dasharray': `0 ${CIRCUMFERENCE}`, transform: 'rotate(-90 50 50)' });
    const svg = s('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true' }, s('circle', { class: 'ring-track', cx: 50, cy: 50, r: RADIUS }), arc);
    const main = h('span', { className: 'ring-main' });
    const element = h('div', { className: 'ring', role: 'timer' }, svg, main);
    return {
        element,
        set({ state, fraction, main: text }) {
            element.className = `ring state-${state}`;
            arc.setAttribute('stroke-dasharray', `${(fraction * CIRCUMFERENCE).toFixed(1)} ${CIRCUMFERENCE.toFixed(1)}`);
            arc.setAttribute('visibility', fraction > 0 ? 'visible' : 'hidden'); // an empty arc would still draw the dot of its round cap
            main.textContent = text;
        },
    };
}
