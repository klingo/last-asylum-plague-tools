// The Thief Hunt page: loads the thieves of the player's own home server from /api/thieves/list (the Worker knows the server: the kingdom of
// the player's own profile, there is none to pick) and draws them on the map and in two tables, the one that disappears first on top (the order the
// Worker gives): the thieves that are fair game now (the crossed swords) and the ones still reserved for their own alliance (the sleeping icon).
// The server's rule: a thief is fair game once it has gone unkilled for an hour (ours too), one of a player without an alliance after five minutes;
// the Worker says when for each (`fairAt`). Which alliance is ours
// comes with the answer: the tag of the player's own refreshed profile (`me.tag`, from the Plunder Watch), so nothing here names an alliance; our
// thieves are only drawn in blue. A row and a thief's hover text on the map say how many herbs its level gives. The level filter is a range,
// lowest to highest. Only the admin password also gets the place of the base (`me.x`, `me.y`), which is then drawn. On the map a fair
// thief is its picture with its level on it, a reserved one a small dot. The countdowns are worked out from the Worker's server clock and redrawn every
// few seconds, the list is asked for again every few minutes (the Worker keeps a view half an hour), and the state of the server's map scan is shown as
// on the caravans page (shell/map-update.js).
// The bell switches an alert on: a beep and, where the browser allows it, a notification when a thief that was not fair game before is. What is there
// when the page opens never alerts; a thief the player dismissed (killed already, kept in this browser only) never does either. Every text comes from
// i18n/<language>.json; names go in as text, never as markup. With the view password a recent thief comes `hidden`, without place and owner (the answer
// then has `revealAfterMs`): blurred stand-ins fill its row, it isn't on the map, the alert waits until the place shows, and the page asks again at that
// moment. The password (the page needs the view one) and the language are the masthead's
// (shell/nav.js). The routes are in src/tools/thieves/index.js.
import { api, h } from '../shell/dom.js';
import { loadTexts } from '../shell/i18n.js';
import { KINGDOM_GAP_MS } from '../caravans/servers.js';
import { ageTier, mapAgeBox } from '../shell/map-age.js';
import { createMapUpdate } from '../shell/map-update.js';
import { DEFAULT_BOUNDS, createMap, s } from '../shell/map.js';
import { LEVEL_STEPS, allianceCounts, durationParts, fmt, fmtHerbs, fmtPower, herbsOf, newlyFair, parseDismissed, parseMaxLevel, parseMinLevel, pruneDismissed, serverClock, thiefStatus, withinLevels } from './format.js';

const MIN_LEVEL_KEY = 'tw_minlevel';
const MAX_LEVEL_KEY = 'tw_maxlevel';
const ALERT_KEY = 'tw_alert';
const DISMISSED_KEY = 'tw_dismissed';
// How often the countdowns are redrawn, and so how soon a thief that is gone leaves the list; and how often the list is asked for again.
const REDRAW_MS = 15_000;
const RELOAD_MS = 2 * 60_000;
// How soon the list is asked for again while a scan that just finished is not in the map yet (the tracker reuses its answers for about 30 seconds).
const PENDING_RETRY_MS = 35_000;
// How long after the moment a thief turns fair game the page looks again (so that the clock has certainly passed it).
const FAIR_MARGIN_MS = 500;
// The least time between two looks at the Worker for a hidden thief whose place is due, so that a failing one isn't repeated at once.
const REVEAL_RETRY_MS = 15_000;
// The status icons (the tables' headings and the status column).
const ICONS = { fair: '/assets/icons/attack.png', reserved: '/assets/icons/waiting.png' };
const HERB_ICON = '/assets/icons/herb.png';
// A fair thief on the map: its picture (220 by 250), centered on its place, drawn this wide and high in game squares, with its level in the middle.
const THIEF_IMAGE = '/assets/icons/map/thief-leader.png';
const THIEF = { w: 44, h: 50 };
// A reserved thief on the map: a dot of this radius in game squares.
const DOT_RADIUS = 11;
// data: the last answer of the Worker (null until loaded); loadedAt: when it came (the browser's clock), to tell how much of the
// Worker's server clock has passed since; busy: a search is running; error: what the Worker answered with when the last search failed
// (kept as it is, so the notice changes language with the page); hot: the id of the thief whose row the pointer is on (lit up on the
// map); reloadTimer: the next look at the Worker; minLevel, maxLevel: the level filter (thieves outside them are left out; null: no bound), kept in localStorage;
// alert: the bell is on (localStorage); dismissed: the thieves taken off the list, `{ id: goneAt }` (localStorage; the stored text is cleaned of
// the broken entries here and of the expired ones in renderResult, by the server's clock); seen: ids of the thieves that are fair game already or
// were dealt with, which don't alert (them and only the ones still there); primed: the first answer was seen, so that what it holds doesn't alert;
// fairTimer: the look at the moment the next reserved thief turns fair game; revealTimer: the next question to the Worker, when a hidden thief's place
// is due; askedAt: when the Worker was last asked (the browser's clock)
const state = {
    minLevel: parseMinLevel(localStorage.getItem(MIN_LEVEL_KEY)),
    maxLevel: parseMaxLevel(localStorage.getItem(MAX_LEVEL_KEY)),
    lang: 'en',
    data: null,
    loadedAt: 0,
    busy: false,
    error: null,
    hot: null,
    reloadTimer: 0,
    alert: localStorage.getItem(ALERT_KEY) === '1',
    dismissed: parseDismissed(localStorage.getItem(DISMISSED_KEY), 0),
    seen: new Set(),
    primed: false,
    fairTimer: 0,
    revealTimer: 0,
    askedAt: 0,
};

const el = (id) => document.getElementById(id);
let t = (key) => key; // set in start(), once the texts are loaded
let mapUpdate; // the map update's status line (shell/map-update.js), made in start()
let audio = null; // the page's AudioContext, made in a tap or click (a browser allows sound only after one)

// ---- small pieces -----------------------------------------------------------------------------------------------

/** The text of an error the Worker named (`{ error }`). */
const errorText = (body) => (body?.error ? t(`error.${body.error}`) : t('error.generic', { error: '?' }));

/** A time in seconds in words: 2 min 50 s. */
const duration = (seconds) => durationParts(seconds).map(([unit, n]) => t(`duration.${unit}`, { n })).join(' ');

const age = (seconds) => {
    const secs = Math.max(0, seconds);
    if (secs >= 86400) return t('age.day', { n: Math.floor(secs / 86400) });
    if (secs >= 3600) return t('age.hour', { n: Math.floor(secs / 3600) });
    return t('age.min', { n: Math.max(1, Math.floor(secs / 60)) });
};

/** A moment's time of day in the user's own time zone and language. */
const localTime = (ms) => new Intl.DateTimeFormat(state.lang, { timeStyle: 'short' }).format(new Date(ms));

/** The server's clock now: its clock when the answer came, plus the time that has passed here since. */
const serverNow = () => state.data.serverMs + (Date.now() - state.loadedAt);

/** Seconds until the tracker takes a new scan of the displayed server: it refuses one while the map was scanned less than five minutes ago, by anybody. */
const scanGapLeft = () => (state.data?.scanAt == null ? 0 : Math.max(0, (state.data.scanAt + KINGDOM_GAP_MS - serverNow()) / 1000));

const place = ({ x, y }) => t('thief.place', { x, y });

/** The level of a thief in words: Lvl 55, Lvl ? where it isn't known. */
const levelText = (thief) => (thief.level === null ? t('thief.level_unknown') : t('thief.level', { level: thief.level }));

/** The alliance tag of the player's own profile, '' where there is none yet (nobody is "our own" then). */
const ownTag = () => state.data?.me?.tag ?? '';

/** A thief's owner as written everywhere on the page: the alliance tag first, then the name. */
const ownerText = (thief) => (thief.tag ? `[${thief.tag}] ${thief.owner}` : thief.owner);

/** The note of a password that doesn't see the recent thieves' places, else ''. */
const hiddenNote = () => (state.data?.revealAfterMs ? t('hidden.note', { n: state.data.revealAfterMs / 60_000 }) : '');

/** The notice above the list: the last search's error, in the page's language. */
function renderNotice() {
    const node = el('message');
    node.textContent = state.error ? errorText(state.error) : '';
    node.hidden = !state.error;
}

// ---- the alert --------------------------------------------------------------------------------------------------

/** The page's AudioContext, made on first use; null where the browser has none. */
function audioContext() {
    const Context = window.AudioContext ?? window.webkitAudioContext;
    if (!Context) return null;
    audio ??= new Context();
    return audio;
}

/** Lets the sound play (a browser starts it only from a tap, a click or a key); true if it does. */
function resumeAudio() {
    const context = audioContext();
    context?.resume?.().then(renderAlert, () => {});
    return context?.state === 'running';
}

/** Two short tones. */
function beep() {
    const context = audioContext();
    if (!context) return;
    context.resume?.().catch(() => {});
    const start = context.currentTime + 0.02;
    [880, 1175].forEach((frequency, i) => {
        const at = start + i * 0.18;
        const tone = context.createOscillator();
        const volume = context.createGain();
        tone.type = 'sine';
        tone.frequency.value = frequency;
        volume.gain.setValueAtTime(0.0001, at);
        volume.gain.exponentialRampToValueAtTime(0.25, at + 0.02);
        volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
        tone.connect(volume).connect(context.destination);
        tone.start(at);
        tone.stop(at + 0.18);
    });
}

/** A notification for the thieves that just turned fair game: only where the browser allows it and the page isn't in front. */
function showNotification(alerting) {
    if (!('Notification' in window) || Notification.permission !== 'granted' || (!document.hidden && document.hasFocus())) return;
    const [{ thief }] = alerting;
    const body =
        alerting.length === 1
            ? t('alert.notify_one', { level: levelText(thief), owner: ownerText(thief), place: place(thief) })
            : t('alert.notify_many', { n: alerting.length });
    try {
        const note = new Notification(t('header.title'), { body, tag: 'thief-hunt', icon: ICONS.fair });
        note.onclick = () => {
            window.focus();
            note.close();
        };
    } catch {
        // a browser that only allows notifications through a service worker (Chrome on Android): the sound has played
    }
}

/**
 * The thieves that turned fair game since the last look: remembers every fair one as seen (so one never alerts twice), forgets the ones that are gone, and
 * sounds the alert for the new ones that pass the level filter. The first look only remembers. `known` is every thief that is there, the dismissed ones
 * and the ones the level filter hides too: widening the filter or showing the dismissed ones again must not alert.
 */
function checkAlert(known) {
    const ids = new Set(known.map(({ thief }) => thief.id));
    for (const id of Object.keys(state.dismissed)) if (ids.has(id)) state.seen.add(id);
    const fresh = newlyFair(state.seen, known).filter(({ thief }) => withinLevels(thief, state.minLevel, state.maxLevel));
    for (const { thief, status } of known) if (status.kind === 'fair' && !thief.hidden) state.seen.add(thief.id);
    for (const id of state.seen) if (!ids.has(id)) state.seen.delete(id);
    const sound = state.primed && state.alert && fresh.length > 0;
    state.primed = true;
    if (!sound) return;
    beep();
    showNotification(fresh);
}

/** What is wrong with the alert, if anything: the sound isn't allowed yet (a tap on the page will), or the browser shows no notifications. */
function alertNote() {
    if (!state.alert) return '';
    if (audio?.state !== 'running') return t('alert.tap_to_enable');
    if (!('Notification' in window) || Notification.permission !== 'granted') return t('alert.no_notifications');
    return '';
}

function renderAlert() {
    const button = el('alert');
    // both labels lie on top of each other and only the current one shows: the button is as wide as the longer one, so it never moves
    button.replaceChildren(...[true, false].map((on) => h('span', { className: on === state.alert ? '' : 'other' }, `${on ? '🔔' : '🔕'} ${t(on ? 'alert.on' : 'alert.off')}`)));
    button.title = t(state.data?.revealAfterMs ? 'alert.title_limited' : 'alert.title');
    button.setAttribute('aria-pressed', String(state.alert));
    button.classList.toggle('on', state.alert);
    const note = el('alert-note');
    note.textContent = alertNote();
    note.hidden = !note.textContent;
}

/** The bell: switching it on unlocks the sound (this is inside the click), plays a beep to show it, and asks to show notifications. */
async function toggleAlert() {
    state.alert = !state.alert;
    if (state.alert) localStorage.setItem(ALERT_KEY, '1');
    else localStorage.removeItem(ALERT_KEY);
    renderAlert();
    if (!state.alert) return;
    resumeAudio();
    beep();
    if ('Notification' in window && Notification.permission === 'default') {
        try {
            await Notification.requestPermission();
        } catch {
            // refused or not possible: the sound stays
        }
    }
    renderAlert();
}

// ---- dismissed thieves ------------------------------------------------------------------------------------------

function saveDismissed() {
    if (Object.keys(state.dismissed).length === 0) localStorage.removeItem(DISMISSED_KEY);
    else localStorage.setItem(DISMISSED_KEY, JSON.stringify(state.dismissed));
}

/** Takes a thief off the list and the map (killed already): this browser only, and only until the thief is gone anyway. */
function dismiss(thief) {
    state.dismissed = { ...pruneDismissed(state.dismissed, serverNow()), [thief.id]: thief.goneAt };
    saveDismissed();
    state.hot = null;
    renderResult();
}

function showDismissed() {
    state.dismissed = {};
    saveDismissed();
    renderResult();
}

// ---- the lists --------------------------------------------------------------------------------------------------

/** What the status icon says of a thief. */
function statusText(status, now) {
    if (status.kind === 'reserved') return t('status.reserved', { time: duration((status.fairAt - now) / 1000) });
    return t(`status.${status.kind}`);
}

/** The place and owner of a thief: the place is the main line (it is what you look for on the map), the owner below it. */
function whereCell(thief) {
    if (!thief.hidden) {
        return h(
            'td',
            { className: 'where' },
            h('strong', {}, place(thief)),
            h('div', { className: 'small' }, thief.tag ? h('span', { className: 'tag' }, `[${thief.tag}] `) : null, h('span', { className: 'name' }, thief.owner)),
        );
    }
    // blurred stand-ins: the answer holds neither the place nor the owner
    return h(
        'td',
        { className: 'where withheld', title: hiddenNote(), 'aria-label': hiddenNote() },
        h('strong', { 'aria-hidden': 'true' }, place({ x: '000', y: '000' })),
        h('div', { className: 'small name', 'aria-hidden': 'true' }, '[●●●●] ●●●●●●●●'),
    );
}

/** Under a thief's level: the herbs it gives; its power where the level, and with it the herbs, isn't known. */
function yieldLine(thief) {
    const herbs = herbsOf(thief.level);
    if (herbs === null) return h('div', { className: 'muted small' }, fmtPower(thief.power));
    return h('div', { className: 'muted small herbs', title: t('thief.herbs', { herbs: fmt(herbs) }) }, h('img', { src: HERB_ICON, alt: '', width: 14, height: 14 }), fmtHerbs(herbs));
}

/**
 * One thief: its level (and herbs), the place (the main line: it is what you look for on the map) with the owner below it, a time (when it disappears
 * in the fair game table, when it turns fair game in the reserved one: in how long, and the time of day on the server's clock and the user's), and at
 * the far right the button that dismisses it. The table's heading carries the status icon, so a row has none.
 */
function row(thief, status, now) {
    const at = status.kind === 'fair' ? thief.goneAt : status.fairAt;
    const clock = t('thief.clock', { server: serverClock(at), local: localTime(at) });
    const tr = h(
        'tr',
        { className: status.own ? 'own' : '' },
        h('td', { className: 'level' }, h('strong', {}, levelText(thief)), yieldLine(thief)),
        whereCell(thief),
        h(
            'td',
            { className: 'time' },
            h('strong', {}, t('thief.in', { time: duration((at - now) / 1000) })),
            h('div', { className: 'muted small', title: t('thief.clock_title') }, clock),
        ),
        h('td', { className: 'dismiss-col' }, h('button', { type: 'button', className: 'dismiss', title: t('dismiss.button'), 'aria-label': t('dismiss.button'), onclick: () => dismiss(thief) }, '✕')),
    );
    tr.dataset.id = thief.id;
    tr.addEventListener('mouseenter', () => setHot(thief.id));
    tr.addEventListener('mouseleave', () => setHot(null));
    return tr;
}

/** A section of the page (`fair` or `reserved`): its heading with the status icon and the number, then its table or that it is empty. */
function renderList(kind, rows, now) {
    const box = el(kind);
    box.replaceChildren(h('h2', { className: 'list-title' }, h('img', { src: ICONS[kind], alt: '', width: 24, height: 24 }), t(`tables.${kind}`, { n: rows.length })));
    if (kind === 'reserved') box.append(h('p', { className: 'muted small' }, t('summary.rule', { hours: state.data.fairGameMs / 3_600_000, minutes: state.data.noAllianceReservedMs / 60_000 })), h('p', { className: 'muted small' }, ownLine()));
    if (rows.length === 0) return box.append(h('p', { className: 'empty' }, t(`tables.${kind}_empty`)));
    const head = [...['level', 'where', kind === 'fair' ? 'gone' : 'fair_in'].map((key) => h('th', {}, t(`table.${key}`))), h('th', { className: 'dismiss-col' })];
    const body = rows.map(({ thief, status }) => row(thief, status, now));
    box.append(h('div', { className: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ...head)), h('tbody', {}, ...body))));
}

/** A thief on the map lights up its row in the table while the pointer is on it, as a row does the thief. */
function lightsUp(node, id) {
    node.addEventListener('mouseenter', () => setHot(id));
    node.addEventListener('mouseleave', () => setHot(null));
    return node;
}

/** Lights up one thief on the map and in the table (the others fade on the map), `null` for none. A thief that is no longer listed lights nothing: the list is redrawn every few seconds under a pointer that stays. */
function setHot(id) {
    state.hot = id;
    applyHot();
}

function applyHot() {
    const nodes = [...document.querySelectorAll('[data-id]')];
    const found = state.hot !== null && nodes.some((node) => node.dataset.id === state.hot);
    el('map').classList.toggle('has-hot', found);
    for (const node of nodes) node.classList.toggle('hot', found && node.dataset.id === state.hot);
}

/** The line about whose thieves are "ours": the tag of the player's own profile, or why there is none. */
function ownLine() {
    const tag = ownTag();
    return tag ? t('summary.own', { tag }) : t('summary.own_unknown');
}

/** How long ago this site read the tracker for what is shown (the Worker keeps a view for a while), in words. */
function readText(data) {
    const ago = data.readAgoSec + (Date.now() - state.loadedAt) / 1000;
    return ago < 60 ? t('summary.read_now') : t('summary.read', { age: age(ago) });
}

/** The answer drawn: the scan's age and how many thieves (or that there is none), the two tables and the map; and the next look at the clock. */
function renderResult() {
    clearTimeout(state.fairTimer);
    clearTimeout(state.revealTimer);
    const summary = el('summary');
    summary.replaceChildren();
    const { data } = state;
    if (!data) {
        for (const id of ['fair', 'reserved', 'map']) el(id).hidden = true;
        return;
    }
    const now = serverNow();
    state.dismissed = pruneDismissed(state.dismissed, now);
    const known = data.thieves.filter((thief) => thief.goneAt > now).map((thief) => ({ thief, status: thiefStatus(thief, now, ownTag()) })); // a thief that is gone leaves the list
    checkAlert(known);
    // the next thief to turn fair game is looked at when it does (the redraw every few seconds would be late for the alert)
    const next = Math.min(...known.filter(({ status }) => status.kind === 'reserved').map(({ status }) => status.fairAt));
    if (Number.isFinite(next)) state.fairTimer = setTimeout(renderResult, Math.max(next - now, 0) + FAIR_MARGIN_MS);
    // a hidden thief's place only comes with a new answer, so the Worker is asked when the first one is due
    const due = Math.min(...known.filter(({ thief }) => thief.hidden).map(({ status }) => status.fairAt + data.revealAfterMs));
    if (Number.isFinite(due)) state.revealTimer = setTimeout(() => search({ quiet: true }), Math.max(due - now, state.askedAt + REVEAL_RETRY_MS - Date.now(), 0) + FAIR_MARGIN_MS);
    const live = known.filter(({ thief }) => !(thief.id in state.dismissed));
    const listed = live.filter(({ thief }) => withinLevels(thief, state.minLevel, state.maxLevel));
    const filtered = state.minLevel !== null || state.maxLevel !== null;
    const range = { min: state.minLevel ?? LEVEL_STEPS[0], max: state.maxLevel ?? LEVEL_STEPS.at(-1) };
    const scan = data.scanAt === null ? t('summary.scan_unknown') : t('summary.scan', { age: age((now - data.scanAt) / 1000) });
    summary.append(
        mapAgeBox(h, {
            scan,
            scanTitle: t('summary.scan_title'),
            read: readText(data),
            readTitle: t('summary.read_title'),
            tier: ageTier(data.scanAt === null ? null : (now - data.scanAt) / 1000),
            notice: data.stale ? t(`stale.${data.stale}`) : null,
        }),
        h('p', { className: 'summary' }, h('strong', {}, filtered ? t('summary.count_filtered', { n: listed.length, all: live.length, ...range }) : t('summary.count', { n: listed.length }))),
    );
    if (hiddenNote()) summary.append(h('p', { className: 'notice small' }, hiddenNote()));
    const dismissedCount = known.length - live.length;
    if (dismissedCount > 0) {
        summary.append(h('p', { className: 'muted small' }, `${t('dismiss.count', { n: dismissedCount })} · `, h('button', { type: 'button', className: 'link', onclick: showDismissed }, t('dismiss.undo'))));
    }
    renderMap(listed, known, now);
    el('fair').hidden = el('reserved').hidden = listed.length === 0;
    if (listed.length === 0) return summary.append(h('p', { className: 'empty' }, filtered && live.length > 0 ? t('empty_filtered', range) : t('empty')));
    renderList('fair', listed.filter(({ status }) => status.kind === 'fair'), now);
    renderList('reserved', listed.filter(({ status }) => status.kind === 'reserved'), now);
    applyHot();
}

// ---- the map ----------------------------------------------------------------------------------------------------

/** The player's own base: a ring with a dot in it, drawn under the thieves (it is named in the legend and by its tooltip). */
function drawBase({ svg, px, py }, me) {
    svg.append(
        s(
            'g',
            { class: 'base' },
            s('title', {}, `${t('map.base')}: ${place(me)}`),
            s('circle', { class: 'ring', cx: px(me.x), cy: py(me.y), r: 17 }),
            s('circle', { class: 'core', cx: px(me.x), cy: py(me.y), r: 6 }),
        ),
    );
}

/**
 * The thieves: a fair one is its picture centered on its place with its level in the middle, a reserved one a small dot; ours are blue, the others green
 * (fair) or grey (reserved). The dots are drawn first, so that a picture is never under one. Hovering names it and lights up its row.
 */
function drawThieves({ svg: drawing, px, py }, listed, now) {
    const dotsFirst = [...listed].sort((a, b) => Number(a.status.kind === 'fair') - Number(b.status.kind === 'fair'));
    for (const { thief, status } of dotsFirst) {
        const herbs = herbsOf(thief.level);
        const name = t('map.thief', {
            owner: ownerText(thief),
            place: place(thief),
            level: thief.level === null ? t('thief.level_unknown') : thief.level,
            power: fmtPower(thief.power),
            herbs: herbs === null ? '?' : fmt(herbs),
            status: statusText(status, now),
        });
        const shape =
            status.kind === 'fair'
                ? [
                      s('image', { href: THIEF_IMAGE, x: px(thief.x) - THIEF.w / 2, y: py(thief.y) - THIEF.h / 2, width: THIEF.w, height: THIEF.h }),
                      s('text', { x: px(thief.x), y: py(thief.y) }, thief.level === null ? '?' : String(thief.level)),
                  ]
                : [s('circle', { cx: px(thief.x), cy: py(thief.y), r: DOT_RADIUS })];
        const { id } = thief;
        drawing.append(lightsUp(s('g', { class: `thief ${status.kind}${status.own ? ' own' : ''}`, 'data-id': id }, s('title', {}, name), ...shape), id));
    }
}

/** The legend under the map: what the states of a thief look like, and the base. */
function legend(hasBase) {
    const item = (className, text) => h('span', { className: 'legend-item' }, h('i', { className: `swatch ${className}` }), text);
    const kinds = ['fair', 'reserved', 'own'].map((kind) => item(kind, t(`legend.${kind}`)));
    return h('p', { className: 'legend muted small' }, ...kinds, ...(hasBase ? [item('base', t('map.base'))] : []));
}

/**
 * A bar per alliance with how many thieves it has on the map, ours in blue. It counts every thief that is there, whatever the
 * level filter and the dismissed ones leave out of the list. Not for the view password: where each alliance's bases are,
 * the numbers would hint at where the hidden thieves are.
 */
function allianceChart(known) {
    const counts = allianceCounts(known.map(({ thief }) => thief));
    const rows = counts.map(({ tag, n }) => {
        const bar = h('i', {});
        bar.style.width = `${(100 * n) / counts[0].n}%`;
        return h('li', { className: tag && tag === ownTag() ? 'own' : '' }, h('span', { className: 'alliance' }, tag || t('alliances.none')), h('span', { className: 'track', 'aria-hidden': 'true' }, bar), h('span', { className: 'count' }, String(n)));
    });
    return h('div', { className: 'alliances' }, h('h3', {}, t('alliances.title')), h('ul', {}, ...rows));
}

/** The map of the displayed server (the ground, the player's base, then the thieves), its legend and the chart by alliance. */
function renderMap(listed, known, now) {
    const box = el('map');
    box.replaceChildren();
    const base = Number.isFinite(state.data.me?.x) ? state.data.me : null; // only the admin password gets the place of the base
    box.hidden = known.length === 0 && !base;
    if (box.hidden) return;
    const bounds = state.data.bounds ?? DEFAULT_BOUNDS;
    const map = createMap({ role: 'img', 'aria-label': t('map.label') }, t('map.royal_city'), bounds);
    if (base) drawBase(map, base);
    drawThieves(map, listed.filter(({ thief }) => !thief.hidden), now);
    box.append(h('h2', {}, t('map.title', { server: state.data.kid })), map.svg, legend(Boolean(base)), h('p', { className: 'muted small' }, t('map.hint', { min: bounds.min, last: bounds.max - 1 })));
    if (known.length > 0 && !state.data.revealAfterMs) box.append(allianceChart(known));
}

/** Greys out the levels that would leave the range empty: a lowest above the highest, a highest below the lowest. */
function disableCrossing() {
    LEVEL_STEPS.forEach((level, i) => {
        el('min-level').options[i].disabled = level > (state.maxLevel ?? LEVEL_STEPS.at(-1));
        el('max-level').options[i].disabled = level < (state.minLevel ?? LEVEL_STEPS[0]);
    });
}

/** The level filter: its texts in the page's language and, the first time, both lists (the step that leaves nothing out has no value). */
function renderLevels() {
    const [min, max] = [el('min-level'), el('max-level')];
    el('level-label').textContent = t('filter.label');
    min.setAttribute('aria-label', t('filter.min'));
    max.setAttribute('aria-label', t('filter.max'));
    if (min.options.length > 0) return; // built already: not again under an open list (the page redraws every few minutes)
    for (const [select, open, chosen] of [[min, LEVEL_STEPS[0], state.minLevel], [max, LEVEL_STEPS.at(-1), state.maxLevel]]) {
        select.append(...LEVEL_STEPS.map((level) => new Option(String(level), level === open ? '' : String(level))));
        select.value = String(chosen ?? '');
    }
    disableCrossing();
}

/** Keeps a bound of the level filter for the next visit; no bound stores nothing. */
function saveLevel(key, level) {
    if (level === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(level));
}

/** Applies the level filter's choice: the list and the map are drawn again from what is loaded, and it is kept for the next visit. */
function chooseLevel() {
    state.minLevel = parseMinLevel(el('min-level').value);
    state.maxLevel = parseMaxLevel(el('max-level').value);
    saveLevel(MIN_LEVEL_KEY, state.minLevel);
    saveLevel(MAX_LEVEL_KEY, state.maxLevel);
    disableCrossing();
    state.hot = null;
    renderResult();
}

/** Every text of the page in the chosen language (the list is drawn again too). */
function render() {
    document.title = t('header.title');
    el('title').textContent = t('header.title');
    renderLevels();
    renderAlert();
    renderNotice();
    mapUpdate.render();
    renderResult();
}

// ---- actions ----------------------------------------------------------------------------------------------------

/**
 * Loads the thieves. False where a search is running already and nothing was done. `quiet` (the look every few minutes) keeps the list as
 * it is until the answer comes, and keeps it where the answer is an error.
 */
async function search({ quiet = false } = {}) {
    if (state.busy) return false;
    state.busy = true;
    if (!quiet) {
        state.error = null;
        render();
    }
    state.askedAt = Date.now();
    const { status, body } = await api('GET', '/api/thieves/list');
    state.busy = false;
    clearTimeout(state.reloadTimer);
    if (status === 200) {
        if (state.data?.kid !== body.kid) mapUpdate.reset();
        state.data = body;
        state.loadedAt = Date.now();
        state.error = null;
        state.hot = null;
        state.reloadTimer = setTimeout(reload, body.stale === 'pending' ? PENDING_RETRY_MS : RELOAD_MS); // pending: the scan's map is not there yet
    } else if (status !== 401) {
        // a 401 is the masthead's gate (the password is missing): nothing to say here
        if (!quiet) {
            state.data = null;
            mapUpdate.stop();
        }
        state.error = body;
    }
    render();
    if (status === 200) mapUpdate.load();
    return true;
}

/** Asks for the thieves again (not while the tab is hidden: it asks again when the tab is back). A visitor whose maps are not updated automatically only gets this while a finished scan's map is still awaited (`pending`). */
function reload() {
    if (!document.hidden && (mapUpdate.automatic() || state.data?.stale === 'pending')) search({ quiet: true });
}

async function start() {
    const texts = await loadTexts();
    state.lang = texts.lang;
    t = texts.t;
    document.documentElement.lang = state.lang;
    mapUpdate = createMapUpdate({ box: el('update'), t, kid: () => state.data?.kid, freshLeft: scanGapLeft, reload: () => search({ quiet: true }) });
    for (const id of ['min-level', 'max-level']) el(id).addEventListener('change', chooseLevel);
    el('alert').addEventListener('click', toggleAlert);
    // a saved alert has no sound until the browser has had a tap, a click or a key on this page
    const unlock = () => state.alert && resumeAudio();
    for (const type of ['click', 'touchend', 'keydown']) document.addEventListener(type, unlock, { once: true });
    render();
    setInterval(() => {
        if (!state.data) return;
        renderResult();
        mapUpdate.render();
    }, REDRAW_MS);
    document.addEventListener('visibilitychange', () => {
        if (!state.data || document.hidden) return;
        mapUpdate.load();
        if (state.data.stale === 'pending' || Date.now() - state.loadedAt >= RELOAD_MS) reload();
    });
    await search();
}

start();
