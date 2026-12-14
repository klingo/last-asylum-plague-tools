// The countdown ring of the pages that show a server's map (Pumpkin Caravans, Visitors, Thieves Watch): a circle that fills up to the next automatic
// update of the map, with the time left in the middle (the look is map-update.css, the state it shows is the Worker's, see `publicState` in
// src/tools/caravans/update.js). `countdownOf` works out what to show (pure); `ringOf` draws it; map-update.js keeps it running.
import { updateKind } from './format.js';
import { s } from './map.js';

const RADIUS = 44;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** The span the arc is drawn against where the Worker does not say (the key's ten minutes). */
const DEFAULT_INTERVAL_SEC = 600;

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

/**
 * What the ring shows for the Worker's `update` state: `{ state, fraction, main, caption, vars }`. `state` is a word for the colour (`counting`,
 * `behind` while the home server goes first, `starting`, `running`, `queued`, or `outage`, `paused`, `budget` while nothing can happen), `fraction`
 * how much of the circle is filled (0 to 1), `main` the text in the middle, `caption` the key of the text beside it (with `vars`). `left` is the
 * seconds the button is still locked (the page knows the map's own scan time), `elapsedSec` the time since the state was read.
 */
export function countdownOf(update, left, elapsedSec) {
    const kind = updateKind(update, left);
    if (kind === 'running') return { state: 'running', fraction: (update.job?.progressPct ?? 0) / 100, main: `${update.job?.progressPct ?? 0}%`, caption: 'update.ring_running' };
    if (kind === 'queued') {
        const position = update.job?.queuePosition ?? null;
        return { state: 'queued', fraction: 0, main: '…', caption: position === null ? 'update.queued_plain' : 'update.queued', vars: { position } };
    }
    if (FROZEN[kind]) return { state: kind, fraction: 0, main: '–', caption: FROZEN[kind] };
    const wait = waitSec(update, left, elapsedSec);
    if (wait <= 0) return { state: 'starting', fraction: 1, main: '…', caption: 'update.ring_starting' };
    const fraction = Math.min(1, Math.max(0, 1 - wait / (update.intervalSec || DEFAULT_INTERVAL_SEC)));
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
            main.textContent = text;
        },
    };
}
