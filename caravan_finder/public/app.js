// The Pumpkin Caravan Finder page: asks for the token, then for a server number, loads that server's caravans from
// /api/caravans and draws them (soonest to arrive first, the order the Worker gives). The countdowns are worked out from
// the Worker's server clock and redrawn every few seconds without asking again. Next to them is the status of the
// server's map update (/api/update, polled) with a link to the tracker's own "Update Map" button: this page never starts an
// update, it notices when one has ended and loads the caravans again. Every text comes from i18n/<language>.json; names go
// in as text, never as markup. The Worker's routes are in src/index.js.
import { MAP_SIZE, ageParts, durationParts, mapUrl, parseServer, positionAt, searchWithServer, serverClock, serverFromSearch, updateKind } from './format.js';
import { LANGUAGES, pickLanguage, translate } from './i18n.js';

const TOKEN_KEY = 'cf_token';
const LANG_KEY = 'cf_lang';
const KID_KEY = 'cf_kid';
// The servers with a bubble of their own; any other number goes in the small field next to them.
const SHORTCUT_SERVERS = [98, 100, 107, 110, 113, 118, 125];
// How often the countdowns are redrawn, and so how soon an arrived caravan leaves the list.
const REDRAW_MS = 15_000;
// How often the map update's status is read: while a job runs or waits, otherwise, and after a failure.
const UPDATE_BUSY_MS = 3_000;
const UPDATE_IDLE_MS = 10_000;
const UPDATE_FAILED_MS = 30_000;
// The texts of the update's states (the same as the tracker's own page tells).
const UPDATE_TEXT = {
    ready: 'update.ready',
    cooldown: 'update.cooldown',
    pro: 'update.pro',
    running: 'update.running',
    queued: 'update.queued',
    paused: 'update.paused',
    outage: 'update.outage',
};
// data: the last answer of the Worker (null until loaded); loadedAt: when it came (the browser's clock), to tell how much
// of the Worker's server clock has passed since; busy: a search is running; error: what the Worker answered with when the
// last search failed (kept as it is, so the notice changes language with the page); hot: the id of the caravan whose table row
// the pointer is on (lit up on the map); update: the last status of the map update (with `fetchedAt`), null where it could
// not be read (undefined: not read yet, as after a switch to another server); sawJob: an update was running or waiting at the last look; updateTimer: the next look at the status; server: the
// selected server (a number), also in the address as ?server=
const state = { lang: 'en', dicts: {}, data: null, loadedAt: 0, busy: false, error: null, hot: null, update: null, sawJob: false, updateTimer: 0, server: null };

const el = (id) => document.getElementById(id);
const t = (key, vars) => translate(state.dicts, state.lang, key, vars);

/** An element with properties and children (text or nodes; nothing for null / false). */
function h(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        node[key] = value;
    }
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
    return node;
}

// ---- the server -------------------------------------------------------------------------------------------------

/** One call of the Worker: `{ status, body }`; a 401 forgets the token and shows the login again; no answer is `status: 0`. */
async function api(path) {
    let response;
    try {
        response = await fetch(path, { headers: { Authorization: `Bearer ${localStorage.getItem(TOKEN_KEY) ?? ''}` } });
    } catch {
        return { status: 0, body: { error: 'network' } };
    }
    const answer = { status: response.status, body: await response.json().catch(() => ({})) };
    if (answer.status === 401) {
        localStorage.removeItem(TOKEN_KEY);
        showLogin(false);
    }
    return answer;
}

/** The text of an error the Worker named (`{ error }`). */
const errorText = (body) => (body?.error ? t(`error.${body.error}`) : t('error.generic', { error: '?' }));

// ---- small pieces -----------------------------------------------------------------------------------------------

/** A time in seconds in words: 2 min 50 s. */
const duration = (seconds) => durationParts(seconds).map(([unit, n]) => t(`duration.${unit}`, { n })).join(' ');

const age = (seconds) => {
    const { unit, n } = ageParts(seconds);
    return t(`age.${unit}`, { n });
};

/** A moment's time of day in the user's own time zone and language. */
const localTime = (ms) => new Intl.DateTimeFormat(state.lang, { timeStyle: 'short' }).format(new Date(ms));

/** The server's clock now: its clock when the answer came, plus the time that has passed here since. */
const serverNow = () => state.data.serverMs + (Date.now() - state.loadedAt);

/** The notice above the list: the last search's error, in the page's language. */
function renderNotice() {
    const node = el('message');
    node.textContent = state.error ? errorText(state.error) : '';
    node.hidden = !state.error;
}

// ---- the list ---------------------------------------------------------------------------------------------------

const place = ({ x, y }) => t('caravan.place', { x, y });

/** One caravan: its number on the map, when it arrives (in how long, and the time of day on the server's clock and the user's), who, where it probably is now, where it goes. */
function row(caravan, number, now) {
    const here = positionAt(caravan, now); // where it probably is now: the same estimate as its dot on the map
    const clock = t('caravan.clock', { server: serverClock(caravan.arrivesAt), local: localTime(caravan.arrivesAt) });
    const tr = h(
        'tr',
        {},
        h('td', { className: 'number' }, String(number)),
        h(
            'td',
            { className: 'arrives' },
            h('strong', {}, t('caravan.in', { time: duration((caravan.arrivesAt - now) / 1000) })),
            h('div', { className: 'muted small', title: t('caravan.clock_title') }, clock),
        ),
        h('td', {}, h('span', { className: 'name' }, caravan.nick), caravan.tag ? h('span', { className: 'tag' }, ` [${caravan.tag}]`) : null),
        h('td', { className: 'place' }, place({ x: Math.round(here.x), y: Math.round(here.y) })),
        h('td', { className: 'place to' }, place(caravan.to)),
    );
    tr.dataset.id = caravan.id;
    tr.addEventListener('mouseenter', () => setHot(caravan.id));
    tr.addEventListener('mouseleave', () => setHot(null));
    return tr;
}

/**
 * Lights up one caravan on the map (its dot, line and ring; the others fade) and in the table, `null` for none. A caravan that
 * is no longer listed lights nothing and fades nothing: the list is redrawn every few seconds under a pointer that stays.
 */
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

/** The answer drawn: how many caravans, what is searched for, how old the scan is, and the table (or that there is none). */
function renderResult() {
    const box = el('result');
    box.replaceChildren();
    const { data } = state;
    if (!data) return;
    const now = serverNow();
    const rows = data.caravans.filter((caravan) => caravan.arrivesAt > now); // an arrived one leaves the list
    const scan = data.scanAt === null ? t('summary.scan_unknown') : t('summary.scan', { age: age((now - data.scanAt) / 1000) });
    box.append(
        h('p', { className: 'summary' }, h('strong', {}, t('summary.count', { n: rows.length })), ' ', h('span', { className: 'muted' }, t('summary.filter', { total: data.total }))),
        h('p', { className: 'muted small', title: t('summary.scan_title') }, scan),
    );
    renderMap(rows, now);
    if (rows.length === 0) return box.append(h('p', { className: 'empty' }, t('empty')));
    const head = ['number', 'arrives', 'owner', 'now', 'to'].map((key) => h('th', { title: key === 'now' ? t('table.now_title') : undefined }, t(`table.${key}`)));
    const body = rows.map((caravan, i) => row(caravan, i + 1, now));
    box.append(h('div', { className: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ...head)), h('tbody', {}, ...body))));
    applyHot();
}

// ---- the map ----------------------------------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';
// The grid lines and their labels, in game coordinates; the drawing leaves room for the labels around the square.
const GRID = [0, 250, 500, 750, 1000];
const MARGIN = { left: 70, top: 30, right: 30, bottom: 50 };
// The dark brown square in the middle of the map, in game coordinates: top left X 448 : Y 552, bottom right X 552 : Y 448.
const CENTER = { left: 448, top: 552, right: 552, bottom: 448 };

/** An SVG element with attributes and children (text or nodes). */
function s(tag, attrs = {}, ...children) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    node.append(...children);
    return node;
}

/** A game coordinate on the drawing: x to the right, y upwards (y = 1000 is the top edge, y = 0 the bottom one). */
const px = (x) => x;
const py = (y) => MAP_SIZE - y;

/**
 * The caravans on a square map of the game's world (top left X 0 : Y 1000, bottom right X 1000 : Y 0): a dot where each one
 * probably is now (`positionAt`), a line from it to its destination, a ring on the destination, and its number from the
 * table. Hovering a dot names the owner.
 */
function renderMap(rows, now) {
    const box = el('map');
    box.replaceChildren();
    box.hidden = rows.length === 0;
    if (rows.length === 0) return;
    const width = MARGIN.left + MAP_SIZE + MARGIN.right;
    const height = MARGIN.top + MAP_SIZE + MARGIN.bottom;
    const drawing = s('svg', { viewBox: `${-MARGIN.left} ${-MARGIN.top} ${width} ${height}`, role: 'img', 'aria-label': t('map.label') });
    // the ground first (green, with the brown square), then the grid over it, then the caravans
    drawing.append(s('rect', { class: 'frame', x: 0, y: 0, width: MAP_SIZE, height: MAP_SIZE }));
    drawing.append(s('rect', { class: 'center', x: px(CENTER.left), y: py(CENTER.top), width: CENTER.right - CENTER.left, height: CENTER.top - CENTER.bottom }));
    for (const value of GRID) {
        drawing.append(s('line', { class: 'grid', x1: px(value), y1: 0, x2: px(value), y2: MAP_SIZE }));
        drawing.append(s('line', { class: 'grid', x1: 0, y1: py(value), x2: MAP_SIZE, y2: py(value) }));
        drawing.append(s('text', { class: 'axis', x: px(value), y: MAP_SIZE + 34, 'text-anchor': 'middle' }, String(value)));
        drawing.append(s('text', { class: 'axis', x: -12, y: py(value) + 8, 'text-anchor': 'end' }, String(value)));
    }
    const places = rows.map((caravan) => positionAt(caravan, now));
    rows.forEach((caravan, i) => {
        const { x, y } = places[i];
        const id = caravan.id;
        drawing.append(s('line', { class: 'route', 'data-id': id, x1: px(x), y1: py(y), x2: px(caravan.to.x), y2: py(caravan.to.y) }));
        drawing.append(s('circle', { class: 'target', 'data-id': id, cx: px(caravan.to.x), cy: py(caravan.to.y), r: 14 }));
    });
    rows.forEach((caravan, i) => {
        const { x, y } = places[i];
        const name = t('map.caravan', { number: i + 1, name: caravan.nick, tag: caravan.tag ? ` [${caravan.tag}]` : '', from: place(caravan.from), to: place(caravan.to) });
        drawing.append(s('g', { class: 'caravan', 'data-id': caravan.id }, s('title', {}, name), s('circle', { cx: px(x), cy: py(y), r: 11 }), s('text', { x: px(x) + 16, y: py(y) - 14 }, String(i + 1))));
    });
    box.append(h('h2', {}, t('map.title')), drawing, h('p', { className: 'muted small' }, t('map.hint')));
}

/** Every text of the page in the chosen language (the list is drawn again too). */
function render() {
    document.title = t('header.title');
    el('title').textContent = t('header.title');
    el('lang').title = t('header.language');
    el('login-label').textContent = t('login.label');
    el('login-submit').textContent = t('login.submit');
    el('kid-label').textContent = t('find.label');
    el('find-submit').textContent = state.busy ? t('find.loading') : t('find.submit');
    el('servers').title = t('find.shortcuts');
    markServer();
    renderNotice();
    renderUpdate();
    renderResult();
}

// ---- the map update ---------------------------------------------------------------------------------------------

/** The update's status line, and, while it can be started, the link to the tracker's own button (opened in a new tab). */
function renderUpdate() {
    const box = el('update');
    box.replaceChildren();
    box.hidden = !state.data;
    if (!state.data) return;
    const label = h('span', { className: 'muted' }, `${t('update.label')}:`);
    const { update } = state;
    if (update === undefined) return box.append(label, h('span', { className: 'muted' }, '…')); // being read
    if (!update) return box.append(label, h('span', { className: 'muted' }, t('update.unavailable')));
    const left = Math.max(0, update.cooldownSec - (Date.now() - update.fetchedAt) / 1000);
    const kind = updateKind(update, left);
    const key = kind === 'queued' && update.queuePosition === null ? 'update.queued_plain' : UPDATE_TEXT[kind];
    const vars = { pct: update.job?.progressPct ?? 0, position: update.queuePosition, length: update.queueLength, time: duration(left) };
    box.append(label, h('strong', { className: `state-${kind}` }, t(key, vars)));
    const url = mapUrl(state.data.kid);
    if ((kind === 'ready' || kind === 'pro') && url) {
        box.append(h('a', { className: 'button-link', href: url, target: '_blank', rel: 'noopener noreferrer', title: t('update.link_title') }, t('update.link')));
    }
}

/**
 * Reads the status of the displayed server's map update and looks again soon (quicker while a job runs or waits; not while
 * the tab is hidden). When a job that was seen has ended, the map is new: the caravans are loaded again, skipping the Worker's
 * one-minute reuse. Nothing here starts an update.
 */
async function loadUpdate() {
    clearTimeout(state.updateTimer);
    const kid = state.data?.kid;
    if (!kid) return;
    const later = (ms) => {
        clearTimeout(state.updateTimer);
        state.updateTimer = setTimeout(loadUpdate, ms);
    };
    if (document.hidden) return later(UPDATE_IDLE_MS);
    const { status, body } = await api(`/api/update?kid=${kid}`);
    if (state.data?.kid !== kid) return; // another server was looked up meanwhile: its own look follows
    if (status !== 200) {
        state.update = null;
        renderUpdate();
        return status === 401 ? undefined : later(UPDATE_FAILED_MS);
    }
    state.update = { ...body, fetchedAt: Date.now() };
    const kind = updateKind(state.update);
    const active = kind === 'running' || kind === 'queued';
    renderUpdate();
    if (active) state.sawJob = true;
    else if (state.sawJob) {
        state.sawJob = false;
        if (await search(String(kid), { nocache: true })) return; // its own look at the status follows
    }
    later(active ? UPDATE_BUSY_MS : UPDATE_IDLE_MS);
}

// ---- actions ----------------------------------------------------------------------------------------------------

function showLogin(wrong) {
    el('app').hidden = true;
    el('login').hidden = false;
    const message = el('login-message');
    message.textContent = wrong ? t('login.wrong') : '';
    message.hidden = !wrong;
}

function showApp() {
    el('login').hidden = true;
    el('app').hidden = false;
}

/** The shortcut bubbles, once. */
function buildServers() {
    for (const server of SHORTCUT_SERVERS) {
        const bubble = h('button', { type: 'button', className: 'server-pick' }, String(server));
        bubble.addEventListener('click', () => select(server));
        el('servers').append(bubble);
    }
}

/** Shows which server is selected: its bubble filled, or the field outlined where it is another number. */
function markServer() {
    for (const bubble of el('servers').children) bubble.setAttribute('aria-pressed', String(Number(bubble.textContent) === state.server));
    el('kid').classList.toggle('selected', state.server !== null && !SHORTCUT_SERVERS.includes(state.server));
}

/** Looks for the caravans of the server in the field. */
async function find(event) {
    event?.preventDefault();
    const server = parseServer(el('kid').value);
    if (server !== null) await select(server);
}

/** Selects a server, from a bubble or the field (the field shows only a number that has no bubble), and looks for its caravans. */
async function select(server) {
    if (state.busy) return false;
    el('kid').value = SHORTCUT_SERVERS.includes(server) ? '' : String(server);
    return search(String(server));
}

/**
 * Loads the caravans of a server (`nocache`: the Worker asks the tracker again, for the look after a map update). False where
 * a search is running already and nothing was done.
 */
async function search(kid, { nocache = false } = {}) {
    if (state.busy) return false;
    state.server = parseServer(kid);
    localStorage.setItem(KID_KEY, kid);
    // the address names the server, so a bookmark or a shared link opens it (no history entry per server)
    history.replaceState(null, '', `${location.pathname}${searchWithServer(location.search, kid)}${location.hash}`);
    state.busy = true;
    el('find-submit').disabled = true;
    state.error = null;
    render();
    const { status, body } = await api(`/api/caravans?kid=${encodeURIComponent(kid)}${nocache ? '&nocache=1' : ''}`);
    state.busy = false;
    el('find-submit').disabled = false;
    if (status === 200) {
        if (state.data?.kid !== body.kid) {
            state.update = undefined; // another server: its update status is read anew
            state.sawJob = false;
        }
        state.data = body;
        state.loadedAt = Date.now();
        state.hot = null;
    } else if (status !== 401) {
        state.data = null;
        state.error = body;
        clearTimeout(state.updateTimer);
    }
    render();
    if (status === 200) loadUpdate();
    return true;
}

async function enter() {
    showApp();
    // the address names the server (`?server=127`), else the last one looked up
    const server = serverFromSearch(location.search) ?? parseServer(localStorage.getItem(KID_KEY));
    if (server !== null) await select(server);
}

async function login(event) {
    event.preventDefault();
    localStorage.setItem(TOKEN_KEY, el('token').value);
    el('token').value = '';
    const { status } = await api('/api/ping');
    if (status === 200) await enter();
    else if (status !== 401) {
        localStorage.removeItem(TOKEN_KEY);
        showLogin(false);
        el('login-message').textContent = t('error.network');
        el('login-message').hidden = false;
    } else showLogin(true);
}

async function setLanguage(lang) {
    if (!state.dicts[lang]) {
        try {
            state.dicts[lang] = await (await fetch(`i18n/${lang}.json`)).json();
        } catch {
            return;
        }
    }
    state.lang = lang;
    document.documentElement.lang = lang;
    render();
}

async function start() {
    state.dicts.en = await (await fetch('i18n/en.json')).json(); // English first: the others fall back to it
    const lang = el('lang');
    for (const [code, name] of LANGUAGES) lang.add(new Option(name, code));
    lang.onchange = () => {
        localStorage.setItem(LANG_KEY, lang.value);
        setLanguage(lang.value);
    };
    el('login').addEventListener('submit', login);
    el('find').addEventListener('submit', find);
    buildServers();
    const preferred = pickLanguage(localStorage.getItem(LANG_KEY), navigator.languages || [navigator.language]);
    lang.value = preferred;
    await setLanguage(preferred);
    setInterval(() => {
        if (!state.data) return;
        renderResult();
        renderUpdate();
    }, REDRAW_MS);
    document.addEventListener('visibilitychange', () => state.data && !document.hidden && loadUpdate());
    if (localStorage.getItem(TOKEN_KEY)) await enter();
    else showLogin(false);
}

start();
