// The state of a server's map scan and the button that starts one, for the pages that show a server's map (Pumpkin Caravans, Visitors, Thieves
// Watch). The state is read from /api/caravans/update (public, only what the Worker has stored, see src/tools/caravans/index.js); the button
// (`needs-action`: only the action password and the admin password see it) is `POST /api/caravans/update`, and while that password is in
// the browser the same polling also moves the scan's job on. Everybody, button or not, always gets a link to the tracker's own map page (`tracker-link`),
// where its own "Update Map" button may be tried: its cooldown is not the API key's, so both can be used. A scan started there is not one of ours (the
// page doesn't follow it; the new map shows once the kept view is renewed). When a scan that was seen going has ended the page loads its map again (the
// Worker has the new one by then). The texts are the page's own (`update.*`, `error.*` in its i18n/<language>.json); the look is map-update.css.
import { api, h } from './dom.js';
import { mapUrl, updateKind } from './format.js';

// How often the state is read: while a scan goes, otherwise, and after a failure.
const BUSY_MS = 2_000;
const IDLE_MS = 30_000;
const FAILED_MS = 30_000;
// The texts of the update's states.
const TEXT = {
    ready: 'update.ready',
    cooldown: 'update.cooldown',
    running: 'update.running',
    queued: 'update.queued',
    failed: 'update.failed',
    paused: 'update.paused',
    outage: 'update.outage',
    budget: 'update.budget',
};
// The states in which a new scan may be asked for (once the server's cooldown is over).
const STARTABLE = new Set(['ready', 'failed']);

/**
 * The page's update status line in `box`. `t(key, vars)`: its texts; `duration(seconds)`: a time in words; `kid()`: the displayed
 * server (nothing while no map is shown: the line is hidden then); `freshLeft()`: the seconds the tracker still refuses a scan of it because the map was
 * scanned less than ten minutes ago, by anybody (the map's own scan time tells, nothing to ask); `reload(kid)`: loads that server's map again and says whether it did
 * (false where a search was running). Returns `{ render, load, reset, stop }`: `render` draws the line (also to count down its cooldown),
 * `load` reads the state and looks again soon (call it after every map shown and when the tab is back), `reset` forgets what is known
 * (another server is shown), `stop` ends the polling (the map could not be loaded).
 */
export function createMapUpdate({ box, t, duration, kid, freshLeft, reload }) {
    // update: the last state (with `fetchedAt`), null where it could not be read, undefined while not read yet; sawJob: a scan was going at
    // the last look; timer: the next look; starting: the start request is on its way; startError: why the last start was refused
    const state = { update: undefined, sawJob: false, timer: 0, starting: false, startError: null };

    /** Asks for a scan of the displayed server and shows what the Worker says. */
    async function start(server) {
        state.starting = true;
        state.startError = null;
        render();
        const { status, body } = await api('POST', `/api/caravans/update?kid=${server}`);
        state.starting = false;
        if (kid() !== server) return;
        if (status === 200) state.update = { ...body, fetchedAt: Date.now() };
        else state.startError = body?.error ?? 'network';
        await load(); // the scan is followed from here: quickly while it goes
    }

    /** The status line, the button while a scan may be asked for (only the action password sees it), and always the link to the tracker's own map page. */
    function render() {
        box.replaceChildren();
        const server = kid();
        box.hidden = !server;
        if (!server) return;
        const label = h('span', { className: 'muted' }, `${t('update.label')}:`);
        const url = mapUrl(server);
        const link = url ? h('a', { className: 'tracker-link', href: url, target: '_blank', rel: 'noopener noreferrer', title: t('update.link_title') }, t('update.link')) : null;
        const { update } = state;
        if (update === undefined) return box.append(label, h('span', { className: 'muted' }, '…'), ...(link ? [link] : [])); // being read
        if (!update) return box.append(label, h('span', { className: 'muted' }, t('update.unavailable')), ...(link ? [link] : []));
        const left = Math.max(0, update.cooldownSec - (Date.now() - update.fetchedAt) / 1000, freshLeft());
        const kind = updateKind(update, left);
        const key = kind === 'queued' && update.job.queuePosition === null ? 'update.queued_plain' : TEXT[kind];
        const vars = { pct: update.job?.progressPct ?? 0, position: update.job?.queuePosition, time: duration(left) };
        box.append(label, h('strong', { className: `state-${kind}` }, t(key, vars)));
        if (STARTABLE.has(kind) && left <= 0) {
            const button = h('button', { type: 'button', className: 'needs-action', title: t('update.button_title') }, t('update.button'));
            button.disabled = state.starting;
            button.addEventListener('click', () => start(server));
            box.append(button);
        }
        if (link) box.append(link);
        if (state.startError) box.append(h('span', { className: 'state-outage' }, t(`error.${state.startError}`)));
    }

    /**
     * Reads the state of the displayed server's scan and looks again soon (quickly while a scan goes; not while the tab is hidden). When a
     * scan that was seen has ended, the map is new: the page loads it again.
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
            if (await reload(server)) return; // its own look at the state follows
        }
        later(active ? BUSY_MS : IDLE_MS);
    }

    return {
        render,
        load,
        reset() {
            state.update = undefined; // another server: its state is read anew
            state.sawJob = false;
            state.startError = null;
        },
        stop() {
            clearTimeout(state.timer);
        },
    };
}
