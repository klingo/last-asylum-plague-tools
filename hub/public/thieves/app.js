// The Thief Hunt page: loads the thieves of the player's own home server from /api/thieves/list (the Worker knows the server: the kingdom of
// the player's own profile, there is none to pick) and draws them on the map and in a table, the one that disappears first on top (the order the
// Worker gives). The server's rule is shown on every thief: one of another alliance is fair game only once less than three hours are left of it.
// Which alliance is ours comes with the answer: the tag of the player's own refreshed profile (`me.tag`, from the Plunder Watch), so nothing here
// names an alliance; only the admin password also gets the place of the base (`me.x`, `me.y`), which is then drawn. The countdowns are worked out
// from the Worker's server clock and redrawn every few seconds, the list is asked for again every few minutes (the Worker keeps a view half an
// hour), and the state of the server's map scan is shown as on the caravans page (shell/map-update.js). Every text comes from
// i18n/<language>.json; names go in as text, never as markup. The password (the page needs the action one) and the language are the
// masthead's (shell/nav.js). The routes are in src/tools/thieves/index.js.
import { api, h } from '../shell/dom.js';
import { loadTexts } from '../shell/i18n.js';
import { KINGDOM_GAP_MS } from '../caravans/servers.js';
import { ageTier, mapAgeBox } from '../shell/map-age.js';
import { createMapUpdate } from '../shell/map-update.js';
import { DEFAULT_BOUNDS, createMap, s } from '../shell/map.js';
import { LEVEL_STEPS, durationParts, fmtPower, parseMaxLevel, serverClock, thiefId, thiefStatus, withinLevel } from './format.js';

const MAX_LEVEL_KEY = 'tw_maxlevel';
// How often the countdowns are redrawn, and so how soon a thief that is gone leaves the list; and how often the list is asked for again.
const REDRAW_MS = 15_000;
const RELOAD_MS = 2 * 60_000;
// How soon the list is asked for again while a scan that just finished is not in the map yet (the tracker reuses its answers for about 30 seconds).
const PENDING_RETRY_MS = 35_000;
// A thief on the map: its picture (220 by 250), centered on its place, drawn this wide and high in game squares.
const THIEF_IMAGE = '/assets/icons/map/thief-leader.png';
const THIEF = { w: 44, h: 50 };
// data: the last answer of the Worker (null until loaded); loadedAt: when it came (the browser's clock), to tell how much of the
// Worker's server clock has passed since; busy: a search is running; error: what the Worker answered with when the last search failed
// (kept as it is, so the notice changes language with the page); hot: the id of the thief whose row the pointer is on (lit up on the
// map); reloadTimer: the next look at the Worker; maxLevel: the level filter (thieves above it are left out; null: all), kept in localStorage
const state = { maxLevel: parseMaxLevel(localStorage.getItem(MAX_LEVEL_KEY)), lang: 'en', data: null, loadedAt: 0, busy: false, error: null, hot: null, reloadTimer: 0 };

const el = (id) => document.getElementById(id);
let t = (key) => key; // set in start(), once the texts are loaded
let mapUpdate; // the map update's status line (shell/map-update.js), made in start()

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

/** The alliance tag of the player's own profile, '' where there is none yet (nobody is "our own" then). */
const ownTag = () => state.data?.me?.tag ?? '';

/** The notice above the list: the last search's error, in the page's language. */
function renderNotice() {
    const node = el('message');
    node.textContent = state.error ? errorText(state.error) : '';
    node.hidden = !state.error;
}

// ---- the list ---------------------------------------------------------------------------------------------------

/** What the status column says of a thief. */
function statusText(status, now) {
    if (status.kind === 'reserved') return t('status.reserved', { time: duration((status.fairAt - now) / 1000) });
    return t(`status.${status.kind}`);
}

/** One thief: its level (and power), owner, place, when it disappears (in how long, and the time of day on the server's clock and the user's) and where it stands under the rule. */
function row(thief, status, now) {
    const clock = t('thief.clock', { server: serverClock(thief.goneAt), local: localTime(thief.goneAt) });
    const tr = h(
        'tr',
        { className: status.kind },
        h(
            'td',
            { className: 'level' },
            h('strong', {}, thief.level === null ? t('thief.level_unknown') : t('thief.level', { level: thief.level })),
            h('div', { className: 'muted small' }, fmtPower(thief.power)),
        ),
        h('td', {}, h('span', { className: 'name' }, thief.owner), thief.tag ? h('span', { className: 'tag' }, ` [${thief.tag}]`) : null),
        h('td', { className: 'place' }, place(thief)),
        h(
            'td',
            { className: 'gone' },
            h('strong', {}, t('thief.in', { time: duration((thief.goneAt - now) / 1000) })),
            h('div', { className: 'muted small', title: t('thief.clock_title') }, clock),
        ),
        h('td', { className: `status ${status.kind}` }, statusText(status, now)),
    );
    tr.dataset.id = thiefId(thief);
    tr.addEventListener('mouseenter', () => setHot(thiefId(thief)));
    tr.addEventListener('mouseleave', () => setHot(null));
    return tr;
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

/** The answer drawn: how many thieves, the rule and whose they are, how old the scan is, the map and the table (or that there is none). */
function renderResult() {
    const box = el('result');
    box.replaceChildren();
    const { data } = state;
    if (!data) return;
    const now = serverNow();
    const present = data.thieves.filter((thief) => thief.goneAt > now); // a thief that is gone leaves the list
    const rows = present.filter((thief) => withinLevel(thief, state.maxLevel));
    const scan = data.scanAt === null ? t('summary.scan_unknown') : t('summary.scan', { age: age((now - data.scanAt) / 1000) });
    box.append(
        mapAgeBox(h, {
            scan,
            scanTitle: t('summary.scan_title'),
            read: readText(data),
            readTitle: t('summary.read_title'),
            tier: ageTier(data.scanAt === null ? null : (now - data.scanAt) / 1000),
            notice: data.stale ? t(`stale.${data.stale === 'pending' && !mapUpdate.automatic() ? 'pending_reload' : data.stale}`) : null, // (a page that doesn't update itself can't ask again)
        }),
        h('p', { className: 'summary' }, h('strong', {}, state.maxLevel === null ? t('summary.count', { n: rows.length }) : t('summary.count_filtered', { n: rows.length, all: present.length, max: state.maxLevel }))),
        h('p', { className: 'muted small' }, t('summary.rule', { hours: data.fairGameMs / 3_600_000 })),
        h('p', { className: 'muted small' }, ownLine()),
    );
    const listed = rows.map((thief) => ({ thief, status: thiefStatus(thief, now, ownTag(), data.fairGameMs) }));
    renderMap(listed, now);
    if (rows.length === 0) return box.append(h('p', { className: 'empty' }, state.maxLevel !== null && present.length > 0 ? t('empty_filtered', { max: state.maxLevel }) : t('empty')));
    const head = ['level', 'owner', 'position', 'gone', 'status'].map((key) => h('th', {}, t(`table.${key}`)));
    const body = listed.map(({ thief, status }) => row(thief, status, now));
    box.append(h('div', { className: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ...head)), h('tbody', {}, ...body))));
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

/** The thieves: the picture of a thief centered on its place, its level beside it; the picture is faded while the thief is reserved. Hovering names it and lights up its row. */
function drawThieves({ svg: drawing, px, py }, listed, now) {
    for (const { thief, status } of listed) {
        const name = t('map.thief', {
            owner: thief.owner,
            tag: thief.tag ? ` [${thief.tag}]` : '',
            place: place(thief),
            level: thief.level === null ? t('thief.level_unknown') : thief.level,
            power: fmtPower(thief.power),
            status: statusText(status, now),
        });
        const picture = s('image', { href: THIEF_IMAGE, x: px(thief.x) - THIEF.w / 2, y: py(thief.y) - THIEF.h / 2, width: THIEF.w, height: THIEF.h });
        const level = s('text', { x: px(thief.x) + THIEF.w / 2, y: py(thief.y) - THIEF.h / 2 + 8 }, thief.level === null ? '?' : String(thief.level));
        drawing.append(lightsUp(s('g', { class: `thief ${status.kind}`, 'data-id': thiefId(thief) }, s('title', {}, name), picture, level), thiefId(thief)));
    }
}

/** The legend under the map: what the three states of a thief look like, and the base. */
function legend(hasBase) {
    const item = (className, text) => h('span', { className: 'legend-item' }, h('i', { className: `swatch ${className}` }), text);
    const kinds = ['fair', 'reserved', 'own'].map((kind) => item(kind, t(`legend.${kind}`)));
    return h('p', { className: 'legend muted small' }, ...kinds, ...(hasBase ? [item('base', t('map.base'))] : []));
}

/** The map of the displayed server: the ground, the player's base, then the thieves. */
function renderMap(listed, now) {
    const box = el('map');
    box.replaceChildren();
    const base = Number.isFinite(state.data.me?.x) ? state.data.me : null; // only the admin password gets the place of the base
    box.hidden = listed.length === 0 && !base;
    if (box.hidden) return;
    const bounds = state.data.bounds ?? DEFAULT_BOUNDS;
    const map = createMap({ role: 'img', 'aria-label': t('map.label') }, t('map.royal_city'), bounds);
    if (base) drawBase(map, base);
    drawThieves(map, listed, now);
    box.append(h('h2', {}, t('map.title', { server: state.data.kid })), map.svg, legend(Boolean(base)), h('p', { className: 'muted small' }, t('map.hint', { min: bounds.min, last: bounds.max - 1 })));
}

/** The level filter's choices in the page's language: all levels, or up to one of `LEVEL_STEPS`. */
function renderLevels() {
    el('max-label').textContent = t('filter.label');
    if (el('max-level').dataset.lang === state.lang) return; // built already: not again under an open list (the page redraws every few minutes)
    el('max-level').dataset.lang = state.lang;
    const choices = [new Option(t('filter.all_levels'), ''), ...LEVEL_STEPS.map((level) => new Option(t('filter.up_to', { level }), String(level)))];
    el('max-level').replaceChildren(...choices);
    el('max-level').value = state.maxLevel === null ? '' : String(state.maxLevel);
}

/** Applies the level filter's choice: the list and the map are drawn again from what is loaded, and it is kept for the next visit. */
function chooseLevel() {
    state.maxLevel = parseMaxLevel(el('max-level').value);
    if (state.maxLevel === null) localStorage.removeItem(MAX_LEVEL_KEY);
    else localStorage.setItem(MAX_LEVEL_KEY, String(state.maxLevel));
    state.hot = null;
    renderResult();
}

/** Every text of the page in the chosen language (the list is drawn again too). */
function render() {
    document.title = t('header.title');
    el('title').textContent = t('header.title');
    renderLevels();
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

/** Asks for the thieves again (not while the tab is hidden: it asks again when the tab is back; not for a visitor whose maps are not updated automatically). */
function reload() {
    if (!document.hidden && mapUpdate.automatic()) search({ quiet: true });
}

async function start() {
    const texts = await loadTexts();
    state.lang = texts.lang;
    t = texts.t;
    document.documentElement.lang = state.lang;
    mapUpdate = createMapUpdate({ box: el('update'), t, kid: () => state.data?.kid, freshLeft: scanGapLeft, reload: () => search({ quiet: true }) });
    el('max-level').addEventListener('change', chooseLevel);
    render();
    setInterval(() => {
        if (!state.data) return;
        renderResult();
        mapUpdate.render();
    }, REDRAW_MS);
    document.addEventListener('visibilitychange', () => {
        if (!state.data || document.hidden) return;
        mapUpdate.load();
        if (Date.now() - state.loadedAt >= RELOAD_MS) reload();
    });
    await search();
}

start();
