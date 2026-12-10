// The status of a server's map update and the link to the tracker's own "Update Map" button, for the pages that show a server's map
// (Pumpkin Caravans, Visitors, Thieves Watch). The status is polled from /api/caravans/update (public, read from the tracker, see
// src/tools/caravans/index.js); this never starts an update: it notices when one that it saw has ended and has the page load its
// map again. The texts are the page's own (`update.*` in its i18n/<language>.json); the look is map-update.css.
import { api, h } from './dom.js';
import { mapUrl, updateKind } from './format.js';

// How often the status is read: while a job runs or waits, otherwise, and after a failure.
const BUSY_MS = 3_000;
const IDLE_MS = 30_000;
const FAILED_MS = 30_000;
// After the "Update on the site" link is clicked, poll at BUSY_MS for this long (the user is expected to press the real button about
// now), then back off to IDLE_MS.
const LINK_GRACE_MS = 2 * 60_000;
// The texts of the update's states (the same as the tracker's own page tells).
const TEXT = {
    ready: 'update.ready',
    cooldown: 'update.cooldown',
    pro: 'update.pro',
    running: 'update.running',
    queued: 'update.queued',
    paused: 'update.paused',
    outage: 'update.outage',
};

/**
 * The page's update status line in `box`. `t(key, vars)`: its texts; `duration(seconds)`: a time in words; `kid()`: the displayed
 * server (nothing while no map is shown: the line is hidden then); `reload(kid)`: loads that server's map again, skipping the Worker's
 * reuse, and says whether it did (false where a search was running). Returns `{ render, load, reset, stop }`: `render` draws the line
 * (also to count down its cooldown), `load` reads the status and looks again soon (call it after every map shown and when the tab is
 * back), `reset` forgets what is known (another server is shown), `stop` ends the polling (the map could not be loaded).
 */
export function createMapUpdate({ box, t, duration, kid, reload }) {
    // update: the last status (with `fetchedAt`), null where it could not be read, undefined while not read yet; sawJob: an update was
    // running or waiting at the last look; timer: the next look; linkClickedAt: when "Update on the site" was last clicked
    const state = { update: undefined, sawJob: false, timer: 0, linkClickedAt: 0 };

    /** The status line, and, while an update can be started, the link to the tracker's own button (opened in a new tab). */
    function render() {
        box.replaceChildren();
        const server = kid();
        box.hidden = !server;
        if (!server) return;
        const label = h('span', { className: 'muted' }, `${t('update.label')}:`);
        const { update } = state;
        if (update === undefined) return box.append(label, h('span', { className: 'muted' }, '…')); // being read
        if (!update) return box.append(label, h('span', { className: 'muted' }, t('update.unavailable')));
        const left = Math.max(0, update.cooldownSec - (Date.now() - update.fetchedAt) / 1000);
        const kind = updateKind(update, left);
        const key = kind === 'queued' && update.queuePosition === null ? 'update.queued_plain' : TEXT[kind];
        const vars = { pct: update.job?.progressPct ?? 0, position: update.queuePosition, length: update.queueLength, time: duration(left) };
        box.append(label, h('strong', { className: `state-${kind}` }, t(key, vars)));
        const url = mapUrl(server);
        if ((kind === 'ready' || kind === 'pro') && url) {
            const link = h('a', { className: 'button-link', href: url, target: '_blank', rel: 'noopener noreferrer', title: t('update.link_title') }, t('update.link'));
            link.addEventListener('click', () => {
                state.linkClickedAt = Date.now();
                load(); // polls faster right away instead of waiting out the current idle gap
            });
            box.append(link);
        }
    }

    /**
     * Reads the status of the displayed server's map update and looks again soon (quicker while a job runs or waits; not while the tab
     * is hidden). When a job that was seen has ended, the map is new: the page loads it again. Nothing here starts an update.
     */
    async function load() {
        clearTimeout(state.timer);
        const server = kid();
        if (!server) return;
        const later = (ms) => {
            clearTimeout(state.timer);
            state.timer = setTimeout(load, ms);
        };
        if (document.hidden) return later(IDLE_MS);
        const { status, body } = await api('GET', `/api/caravans/update?kid=${server}`);
        if (kid() !== server) return; // another server was looked up meanwhile: its own look follows
        if (status !== 200) {
            state.update = null;
            render();
            return later(FAILED_MS);
        }
        state.update = { ...body, fetchedAt: Date.now() };
        const kind = updateKind(state.update);
        const active = kind === 'running' || kind === 'queued';
        render();
        if (active) state.sawJob = true;
        else if (state.sawJob) {
            state.sawJob = false;
            if (await reload(server)) return; // its own look at the status follows
        }
        const inGrace = Date.now() - state.linkClickedAt < LINK_GRACE_MS;
        later(active || inGrace ? BUSY_MS : IDLE_MS);
    }

    return {
        render,
        load,
        reset() {
            state.update = undefined; // another server: its update status is read anew
            state.sawJob = false;
        },
        stop() {
            clearTimeout(state.timer);
        },
    };
}
