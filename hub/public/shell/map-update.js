// The update of a server's map, for the pages that show one (Pumpkin Caravans, Visitors, Thief Hunt, Territory Plan): the countdown ring to the next update, what the
// scan is doing, and the button that starts one early. The state is read from /api/map/update (see src/tools/map/index.js): every poll
// with the action password tells the Worker that somebody is watching this server, which is what makes it start the scans by itself (and follow their jobs), so a
// page that is open is a page that is kept up to date; a hidden tab doesn't poll. Without it (`auto: false` in the answer) nothing is
// scanned for the visitor: no ring, no button, no more polls, only the link to the tracker's own site (which only the admin sees, see below: the box is then hidden for the others). The Territory Plan (`follow`) is the exception: its server is scanned by Player Watch's cron
// whether a page is open or not, so every visitor, with or without the action password, follows that scan (the polls are free for the tracker: they read the Worker's state, and a job's status is not charged) and the page loads the new map when it is made. The button (`needs-action`: only the action password and the admin
// password see it) is `POST /api/map/update`: the same scan a little early, never against the kingdom's wait or the keys' slots. The admin
// also gets a link to the tracker's own map page (`tracker-link`, `needs-admin`: the tracker's own map update is for its Pro members only), where its own "Update Map" button may be tried: its cooldown is not the API key's, so both
// can be used. A scan started there is not one of ours (the page doesn't follow it; the new map shows once the kept view is renewed). When a scan has ended
// (the Worker says when: `doneAt`) the page loads its map again. The texts are the page's own (`update.*`, `error.*` in its i18n/<language>.json); the
// look is map-update.css, the ring is map-countdown.js.
import { api, h } from './dom.js';
import { mapUrl, updateKind } from './format.js';
import { OVERDUE, countdownOf, ringOf, waitSec } from './map-countdown.js';

// How often the state is read: while a scan goes, otherwise, and after a failure. A countdown that is about to end is read at its end.
const BUSY_MS = 2_000;
const IDLE_MS = 30_000;
const FAILED_MS = 30_000;
// While the countdown is at its end and the scan has not started yet.
const STARTING_MS = 5_000;
// A page that `follow`s the cron's scans: how often the state is read while a map is being made or waited for, the longest sleep until a countdown's end (so a scan
// started by somebody's button is noticed), and how long a map may be due before the wheel gives up (the cron's minute, a scan of 20 to 40 seconds and the tracker's
// 30 seconds of cache are two and a half minutes at most): the cron may be off, or have no key that may scan.
const FOLLOW_MS = 10_000;
const FOLLOW_MAX_MS = 300_000;
const GIVE_UP_MS = 300_000;
// ... and how often the state is read after that (`OVERDUE`): a new map ends it, but the page need not look quickly for one that is not coming.
const OVERDUE_MS = 60_000;
// The states in which a new scan may be asked for (once the wait is over).
const STARTABLE = new Set(['ready', 'failed']);

/**
 * The page's update box. `t(key, vars)`: its texts; `kid()`: the displayed server (nothing while no map is shown: the box is hidden then);
 * `freshLeft()`: the seconds the tracker still refuses a scan of it because the map was scanned less than ten minutes ago, by anybody (the map's own scan time
 * tells, nothing to ask); `reload(kid)`: loads that server's map again and says whether it did (false where a search was running). Returns `{ render, load,
 * reset, stop }`: `follow` is for the Territory Plan, whose map is made by Player Watch's cron (and the button): its polls say `auto=0`, so they follow a scan but never mark the server as watched or start one,
 * for everybody (an `auto: false` answer doesn't end them, only a `manual` one does: the cron can't scan, so there is nothing to wait for); the ring is a countdown to the cron's scan that turns into a spinning wheel when it is over,
 * until the new map is shown (`waiting()`: a newer map than the one shown is due; the Worker's own countdown restarts as soon as the next scan has started, so the wheel does not follow it) or, if none comes for `GIVE_UP_MS`, `OVERDUE` (read every `OVERDUE_MS` then, until a new map ends it); the polls are slower than on the pages that watch (`FOLLOW_MS`). `manualStart` is for the Pumpkin Caravans and Alliance Duel Raid pages, whose server is only updated by itself after a first scan by hand (the button): until then (and again
 * once another server is shown, `reset`) the polls do not ask for automatic updates and the ring says so; the home pages are automatic from the first visit. `render` draws the box, `load` reads the state and looks again soon (call it after every map shown and when the tab is back), `reset` forgets what is
 * known (another server is shown), `stop` ends the polling (the map could not be loaded). The ring counts down on its own, every second.
 */
export function createMapUpdate({ box, t, kid, freshLeft, reload, waiting = () => false, manualStart = false, follow = false }) {
    // update: the last state (with `fetchedAt`), null where it could not be read, undefined while not read yet; doneAt: the scan end the page has loaded the
    // map for (null: none seen yet); timer: the next look; starting: the start request is on its way; startError: why the last start was refused;
    // dueAt: since when the map has been due (`follow` only; null: not due)
    const state = { update: undefined, doneAt: null, timer: 0, starting: false, startError: null, armed: false, dueAt: null };
    const ring = ringOf(h);
    const caption = h('strong');
    let lastFrame = null;
    let textNode = null; // what `render` drew beside the ring

    const elapsed = () => (state.update ? (Date.now() - state.update.fetchedAt) / 1000 : 0);
    /** Seconds until the button may start a scan: the Worker's wait (kingdom and keys) less the time since, and the map's own scan time. */
    const lockedSec = () => Math.max(0, state.update.cooldownSec - elapsed(), freshLeft());

    /** Whether the box has a ring for this answer: the Worker lets the visitor have automatic updates, or the page `follow`s the cron's and the cron is scanning (the answer is not `manual`). */
    const shown = (update) => update.auto !== false || (follow && !update.manual);

    /** What the ring shows now; of a `follow` page's, when a map has been due for `GIVE_UP_MS` without coming, `OVERDUE`. */
    function frameNow() {
        const frame = countdownOf(state.update, lockedSec(), elapsed(), follow ? { spinner: true, waiting: waiting() } : undefined);
        state.dueAt = frame.due ? (state.dueAt ?? Date.now()) : null;
        return frame.due && Date.now() - state.dueAt >= GIVE_UP_MS ? OVERDUE : frame;
    }

    /** Puts what the ring and its caption show now into them (once a second, and when the state changes). */
    function tick() {
        if (box.hidden || !state.update || !shown(state.update)) return;
        const frame = frameNow();
        const text = t(frame.caption, frame.vars);
        if (JSON.stringify([frame, text]) === lastFrame) return;
        lastFrame = JSON.stringify([frame, text]);
        ring.set(frame);
        ring.element.setAttribute('aria-label', `${t('update.label')}: ${frame.main}`);
        caption.className = `state-${frame.state}`;
        caption.textContent = text;
    }

    /** Asks for a scan of the displayed server and shows what the Worker says. */
    async function start(server) {
        state.starting = true;
        state.startError = null;
        render();
        const { status, body } = await api('POST', `/api/map/update?kid=${server}`);
        state.starting = false;
        if (kid() !== server) return;
        if (status === 200) {
            state.update = { ...body, fetchedAt: Date.now() };
            state.armed = manualStart; // the first scan was started by hand: from here on the page asks for the automatic ones
        } else state.startError = body?.error ?? 'network';
        await load(); // the scan is followed from here: quickly while it goes
    }

    /** The box: the ring and what it says, the button while a scan may be asked for (only the action password sees it), and, for the admin only, the link to the tracker's own map page. */
    function render() {
        // The ring stays in the box from one drawing to the next (only what is beside it is made anew): taking it out of the page and putting it back would start its spinning wheel over, at every poll.
        textNode?.remove();
        textNode = null;
        lastFrame = null;
        const server = kid();
        box.hidden = !server;
        box.classList.remove('link-only');
        if (!server) return ring.element.remove();
        const url = mapUrl(server);
        const link = url ? h('a', { className: 'tracker-link needs-admin', href: url, target: '_blank', rel: 'noopener noreferrer', title: t('update.link_title') }, t('update.link')) : null;
        const actions = h('div', { className: 'update-actions' });
        const text = h('div', { className: 'update-text' }, h('span', { className: 'muted' }, t('update.label')), caption, actions);
        textNode = text;
        const { update } = state;
        if (!update || !shown(update)) {
            caption.className = 'muted';
            caption.textContent = update?.auto === false ? '' : update === undefined ? '…' : t('update.unavailable'); // being read, or not readable (nothing for a visitor without the action password)
            actions.append(...(link ? [link] : []));
            box.classList.add('link-only'); // nothing but the admin's link: the others see no box (map-update.css)
            ring.element.remove();
            return box.append(text);
        }
        const kind = updateKind(update, lockedSec());
        tick();
        if (STARTABLE.has(kind) && lockedSec() <= 0) {
            const button = h('button', { type: 'button', className: 'needs-action', title: t('update.button_title') }, t('update.button'));
            button.disabled = state.starting;
            button.addEventListener('click', () => start(server));
            actions.append(button);
        }
        if (link) actions.append(link);
        if (state.startError) actions.append(h('span', { className: 'state-outage' }, t(`error.${state.startError}`)));
        if (ring.element.parentNode !== box) box.append(ring.element);
        box.append(text);
    }

    /**
     * Reads the state of the displayed server's scan and looks again soon (quickly while a scan goes, at the end of the countdown while one is coming; not while
     * the tab is hidden). When a scan has ended since the map was loaded, the map is new: the page loads it again.
     */
    async function load() {
        clearTimeout(state.timer);
        const server = kid();
        if (!server || (state.update && !shown(state.update))) return; // (a visitor without the action password is not polled again)
        const later = (ms) => {
            clearTimeout(state.timer);
            state.timer = setTimeout(load, ms);
        };
        if (document.hidden) return later(IDLE_MS);
        const { status, body } = await api('GET', `/api/map/update?kid=${server}${follow ? '&auto=0' : !manualStart || state.armed ? '&auto=1' : ''}`);
        if (kid() !== server) return; // another server was looked up meanwhile: its own look follows
        if (status !== 200) {
            state.update = null;
            render();
            return later(FAILED_MS);
        }
        state.update = { ...body, fetchedAt: Date.now() };
        if (!shown(body)) return render(); // no automatic updates for this visitor: the link only, no more polls
        if (body.manual) state.armed = false; // the Worker has let go of it (half an hour without a poll)
        const kind = updateKind(state.update);
        const active = kind === 'running' || kind === 'queued';
        render();
        const ended = state.doneAt !== null && (body.doneAt ?? 0) > state.doneAt;
        state.doneAt = Math.max(state.doneAt ?? 0, body.doneAt ?? 0);
        if (ended && !active && (await reload(server))) return; // its own look at the state follows
        const wait = waitSec(state.update, lockedSec(), 0);
        if (follow) {
            // the wheel: quickly while a map is being made or waited for, until the countdown's end while one is coming, slowly where nothing is (the cron can't scan, an outage, the wheel gave up)
            const frame = frameNow();
            return later(frame.state === 'updating' ? FOLLOW_MS : frame.state === 'counting' ? Math.min(FOLLOW_MAX_MS, Math.max(FOLLOW_MS, wait * 1000 + 500)) : frame.state === 'overdue' ? OVERDUE_MS : IDLE_MS);
        }
        later(active ? BUSY_MS : wait > 0 ? Math.min(IDLE_MS, Math.max(BUSY_MS, wait * 1000 + 500)) : STARTING_MS);
    }

    setInterval(tick, 1000);

    return {
        render,
        load,
        reset() {
            state.update = undefined; // another server: its state is read anew
            state.doneAt = null;
            state.dueAt = null;
            state.startError = null;
            state.armed = false; // another server: manual again until a scan of it is started
        },
        stop() {
            clearTimeout(state.timer);
        },
        /** False once the Worker said that nothing updates by itself for this visitor (`auto: false`): a page that re-reads its map every few minutes stops then. */
        automatic: () => state.update?.auto !== false,
    };
}
