// The Pumpkin Caravan Finder page: takes a server number (a bubble, the field, or `?server=` in the address), loads that server's caravans from
// /api/caravans and draws them (soonest to arrive first, the order the Worker gives). The countdowns are worked out from
// the Worker's server clock and redrawn every few seconds without asking again. Next to them is the status of the
// server's map update (/api/update, polled) with a link to the tracker's own "Update Map" button: this page never starts an
// update, it notices when one has ended and loads the caravans again. Every text comes from i18n/<language>.json; names go
// in as text, never as markup. The Worker's routes are in src/index.js.
// Our own server (`SERVER` in wrangler.toml, read from /api/config: `state.home`) has a page of its own, visitors.html (the same script, `VISITORS`): no server to pick, and its map shows the
// players who are from another server (/api/foreigners) as dots (blue if shielded, red if not) and in the table, not the caravans, and on it the
// alliance hives (a dashed box with the tag). The two pages link to each other in the header.
import { DEFAULT_BOUNDS, ageParts, durationParts, fmtPower, mapUrl, parseServer, positionAt, searchWithServer, serverClock, serverFromSearch, updateKind } from './format.js';
import { LANGUAGES, pickLanguage, translate } from './i18n.js';

const LANG_KEY = 'cf_lang';
const KID_KEY = 'cf_kid';
// The servers with a bubble of their own; any other number goes in the small field next to them.
const SHORTCUT_SERVERS = [98, 100, 107, 110, 113, 118, 125];
// The visitors page (the <body>'s data-page) is about our own server, whose map shows the players from other servers instead of the caravans.
const VISITORS = document.body.dataset.page === 'visitors';
// How often the countdowns are redrawn, and so how soon an arrived caravan leaves the list.
const REDRAW_MS = 15_000;
// How often the map update's status is read: while a job runs or waits, otherwise, and after a failure.
const UPDATE_BUSY_MS = 3_000;
const UPDATE_IDLE_MS = 30_000;
const UPDATE_FAILED_MS = 30_000;
// After the "Update on the site" link is clicked, poll at UPDATE_BUSY_MS for this long (the user is expected to press the
// real button about now), then back off to UPDATE_IDLE_MS.
const LINK_GRACE_MS = 2 * 60_000;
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
// not be read (undefined: not read yet, as after a switch to another server); sawJob: an update was running or waiting at
// the last look; updateTimer: the next look at the status; linkClickedAt: when "Update on the site" was last clicked
// (polls faster for a while after); server: the selected server (a number), also in the address as ?server=; home: our own server
// (wrangler.toml's SERVER, null where /api/config could not be read)
const state = { lang: 'en', dicts: {}, home: null, data: null, loadedAt: 0, busy: false, error: null, hot: null, update: null, sawJob: false, updateTimer: 0, linkClickedAt: 0, server: null };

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

/** One call of the Worker: `{ status, body }`; no answer is `status: 0`. */
async function api(path) {
    let response;
    try {
        response = await fetch(path);
    } catch {
        return { status: 0, body: { error: 'network' } };
    }
    return { status: response.status, body: await response.json().catch(() => ({})) };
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

/** One player from another server: their number on the map, name and alliance, home server, place and power. */
function foreignerRow(player, number) {
    const tr = h(
        'tr',
        {},
        h('td', { className: player.shielded ? 'number shielded' : 'number unshielded', title: t(player.shielded ? 'shield.on' : 'shield.off') }, String(number)),
        h('td', {}, h('span', { className: 'name' }, player.nick), player.tag ? h('span', { className: 'tag' }, ` [${player.tag}]`) : null),
        h('td', { className: 'place' }, String(player.home)),
        h('td', { className: 'place' }, place(player)),
        h('td', { className: 'place' }, fmtPower(player.power)),
    );
    tr.dataset.id = player.id;
    tr.addEventListener('mouseenter', () => setHot(player.id));
    tr.addEventListener('mouseleave', () => setHot(null));
    return tr;
}

/** A dot on the map lights up its row in the table (and the rest of its caravan) while the pointer is on it, as a row does the dot. */
function lightsUp(node, id) {
    node.addEventListener('mouseenter', () => setHot(id));
    node.addEventListener('mouseleave', () => setHot(null));
    return node;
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

/**
 * The answer drawn: how many caravans (or, on the visitors page, players from another server), what is searched for, how old the scan is,
 * the map and the table (or that there is none).
 */
function renderResult() {
    const box = el('result');
    box.replaceChildren();
    const { data } = state;
    if (!data) return;
    const foreign = Array.isArray(data.players);
    const now = serverNow();
    const rows = foreign ? data.players : data.caravans.filter((caravan) => caravan.arrivesAt > now); // an arrived caravan leaves the list
    const scan = data.scanAt === null ? t('summary.scan_unknown') : t('summary.scan', { age: age((now - data.scanAt) / 1000) });
    const count = foreign ? t('summary.foreign_count', { n: rows.length }) : t('summary.count', { n: rows.length });
    const filter = foreign ? t('summary.foreign_filter', { server: data.kid, total: data.total }) : t('summary.filter', { total: data.total });
    box.append(
        h('p', { className: 'summary' }, h('strong', {}, count), ' ', h('span', { className: 'muted' }, filter)),
        h('p', { className: 'muted small', title: t('summary.scan_title') }, scan),
    );
    renderMap(rows, now, foreign);
    if (rows.length === 0) return box.append(h('p', { className: 'empty' }, t(foreign ? 'empty_foreign' : 'empty')));
    const columns = foreign ? ['number', 'player', 'home', 'position', 'power'] : ['number', 'arrives', 'owner', 'now', 'to'];
    const head = columns.map((key) => h('th', { title: key === 'now' ? t('table.now_title') : undefined }, t(`table.${key}`)));
    const body = rows.map((item, i) => (foreign ? foreignerRow(item, i + 1) : row(item, i + 1, now)));
    box.append(h('div', { className: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ...head)), h('tbody', {}, ...body))));
    applyHot();
}

// ---- the map ----------------------------------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';
// The grid lines and their labels, in game coordinates; the drawing leaves room for the labels around the square.
const GRID = [0, 200, 400, 600, 800, 1000];
const MARGIN = { left: 70, top: 30, right: 30, bottom: 50 };
// The dark brown square in the middle of the map, in game coordinates: top left X 448 : Y 552, bottom right X 552 : Y 448.
const CENTER = { left: 448, top: 552, right: 552, bottom: 448 };
// The even darker brown square in the very middle, 20 by 20: top left X 490 : Y 510, bottom right X 510 : Y 490.
const CENTER_CORE = { left: 490, top: 510, right: 510, bottom: 490 };
// Two dark translucent layers over the ground, one inside the other (game coordinates, the same range on both axes): on 200 to 800 and on
// 400 to 600. They add up, so the inner square is the darker one.
const ZONES = [
    { className: 'zone-wide', from: 200, to: 800 },
    { className: 'zone-inner', from: 400, to: 600 },
];

/** An SVG element with attributes and children (text or nodes). */
function s(tag, attrs = {}, ...children) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    node.append(...children);
    return node;
}

// The border line of the map being drawn (the answer's `bounds.max`, set by `renderMap`): the world is 0 to `world` both ways.
let world = DEFAULT_BOUNDS.max;
/** A game coordinate on the drawing: x to the right, y upwards (y = `world` is the top edge, y = 0 the bottom one). */
const px = (x) => x;
const py = (y) => world - y;

/**
 * The square map of the game's world (top left X 0 : Y `world`, bottom right X `world` : Y 0): the border line around it, the playable
 * ground inside (`bounds.min` to `bounds.max - 1`) in green, the two layers, the brown square with its darker core, the grid.
 */
function drawGround(drawing, { min, max }) {
    drawing.append(s('rect', { class: 'frame', x: 0, y: 0, width: world, height: world }));
    drawing.append(s('rect', { class: 'ground', x: px(min), y: py(max - 1), width: max - 1 - min, height: max - 1 - min }));
    for (const { className, from, to } of ZONES) {
        drawing.append(s('rect', { class: className, x: px(from), y: py(to), width: to - from, height: to - from }));
    }
    drawing.append(s('rect', { class: 'center', x: px(CENTER.left), y: py(CENTER.top), width: CENTER.right - CENTER.left, height: CENTER.top - CENTER.bottom }));
    drawing.append(s('rect', { class: 'center-core', x: px(CENTER_CORE.left), y: py(CENTER_CORE.top), width: CENTER_CORE.right - CENTER_CORE.left, height: CENTER_CORE.top - CENTER_CORE.bottom }));
    for (const value of GRID.filter((v) => v <= world)) {
        drawing.append(s('line', { class: 'grid', x1: px(value), y1: 0, x2: px(value), y2: world }));
        drawing.append(s('line', { class: 'grid', x1: 0, y1: py(value), x2: world, y2: py(value) }));
        drawing.append(s('text', { class: 'axis', x: px(value), y: world + 34, 'text-anchor': 'middle' }, String(value)));
        drawing.append(s('text', { class: 'axis', x: -12, y: py(value) + 8, 'text-anchor': 'end' }, String(value)));
    }
}

/**
 * The caravans: a dot where each one probably is now (`positionAt`), a line from it to its destination, a ring on the destination,
 * and its number from the table. Hovering a dot names the owner and lights up its row.
 */
function drawCaravans(drawing, rows, now) {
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
        drawing.append(lightsUp(s('g', { class: 'caravan', 'data-id': caravan.id }, s('title', {}, name), s('circle', { cx: px(x), cy: py(y), r: 11 }), s('text', { x: px(x) + 16, y: py(y) - 14 }, String(i + 1))), caravan.id));
    });
}

/** The alliance hives: a dashed box around the players of the base (x, y its middle, w, h its size), the alliance tag above it. Hovering names the alliance. */
function drawHives(drawing, hives) {
    for (const hive of hives) {
        const title = t('map.hive', { tag: hive.tag, name: hive.name, players: hive.players, w: hive.w, h: hive.h, place: place(hive) });
        drawing.append(
            s('g', { class: 'hive' }, s('title', {}, title), s('rect', { x: px(hive.x) - hive.w / 2, y: py(hive.y) - hive.h / 2, width: hive.w, height: hive.h, rx: 4 }),
                s('text', { x: px(hive.x), y: py(hive.y) - hive.h / 2 - 8, 'text-anchor': 'middle' }, hive.tag || hive.name)),
        );
    }
}

/** The players from another server: a dot each at their place (blue if shielded, red if not), with its number from the table. Hovering a dot names the player and lights up their row. */
function drawForeigners(drawing, rows) {
    rows.forEach((player, i) => {
        const name = t('map.foreign', { number: i + 1, name: player.nick, tag: player.tag ? ` [${player.tag}]` : '', home: player.home, place: place(player), power: fmtPower(player.power), shield: t(player.shielded ? 'shield.on' : 'shield.off') });
        const dot = s('g', { class: `caravan foreigner ${player.shielded ? 'shielded' : 'unshielded'}`, 'data-id': player.id }, s('title', {}, name), s('circle', { cx: px(player.x), cy: py(player.y), r: 11 }), s('text', { x: px(player.x) + 16, y: py(player.y) - 14 }, String(i + 1)));
        drawing.append(lightsUp(dot, player.id));
    });
}

/** The map of the displayed server: the ground, then the caravans (or, on the visitors page, the players from other servers). */
function renderMap(rows, now, foreign) {
    const box = el('map');
    box.replaceChildren();
    const hives = foreign ? state.data.hives ?? [] : []; // the alliance hives of the map (the visitors page only)
    box.hidden = rows.length === 0 && hives.length === 0;
    if (box.hidden) return;
    const bounds = state.data.bounds ?? DEFAULT_BOUNDS;
    world = bounds.max;
    const width = MARGIN.left + world + MARGIN.right;
    const height = MARGIN.top + world + MARGIN.bottom;
    const drawing = s('svg', { viewBox: `${-MARGIN.left} ${-MARGIN.top} ${width} ${height}`, role: 'img', 'aria-label': t(foreign ? 'map.foreign_label' : 'map.label') });
    drawGround(drawing, bounds);
    if (foreign) {
        drawHives(drawing, hives);
        drawForeigners(drawing, rows);
    } else drawCaravans(drawing, rows, now);
    box.append(h('h2', {}, t('map.title', { server: state.data.kid })), drawing, h('p', { className: 'muted small' }, t(foreign ? 'map.foreign_hint' : 'map.hint', { min: bounds.min, last: bounds.max - 1 })));
    if (hives.length) box.append(h('p', { className: 'muted small' }, t('map.hive_hint', state.data.hiveRule)));
}

/** Every text of the page in the chosen language (the list is drawn again too). */
function render() {
    const title = VISITORS ? t('header.visitors_title', { server: state.home ?? '?' }) : t('header.title');
    document.title = title;
    el('title').textContent = title;
    el('home').textContent = t('header.home');
    el('lang').title = t('header.language');
    el('nav').setAttribute('aria-label', t('nav.label'));
    el('nav-caravans').textContent = t('nav.caravans');
    el('nav-visitors').textContent = t('nav.visitors', { server: state.home ?? '?' });
    if (!VISITORS) {
        el('kid-label').textContent = t('find.label');
        el('find-submit').textContent = state.busy ? t('find.loading') : t('find.submit');
        el('servers').title = t('find.shortcuts');
        markServer();
    }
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
        const link = h('a', { className: 'button-link', href: url, target: '_blank', rel: 'noopener noreferrer', title: t('update.link_title') }, t('update.link'));
        link.addEventListener('click', () => {
            state.linkClickedAt = Date.now();
            loadUpdate(); // polls faster right away instead of waiting out the current idle gap
        });
        box.append(link);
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
        return later(UPDATE_FAILED_MS);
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
    const inGrace = Date.now() - state.linkClickedAt < LINK_GRACE_MS;
    later(active || inGrace ? UPDATE_BUSY_MS : UPDATE_IDLE_MS);
}

// ---- actions ----------------------------------------------------------------------------------------------------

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

/** Looks at the map of the server in the field. */
async function find(event) {
    event?.preventDefault();
    const server = parseServer(el('kid').value);
    if (server !== null) await select(server);
}

/** Selects a server, from a bubble or the field (the field shows only a number that has no bubble), and looks at its map. */
async function select(server) {
    if (state.busy) return false;
    if (!VISITORS) el('kid').value = SHORTCUT_SERVERS.includes(server) ? '' : String(server);
    return search(String(server));
}

/** Locks the search button while a search runs (the visitors page has none). */
function lockForm(locked) {
    const submit = el('find-submit');
    if (submit) submit.disabled = locked;
}

/**
 * Loads the caravans of a server, or on the visitors page the players from other servers (`nocache`: the Worker asks the tracker again, for the look after a map update). False where
 * a search is running already and nothing was done. Only the caravans page keeps the server in the address and as the last one looked up.
 */
async function search(kid, { nocache = false } = {}) {
    if (state.busy) return false;
    state.server = parseServer(kid);
    if (!VISITORS) {
        localStorage.setItem(KID_KEY, kid);
        // the address names the server, so a bookmark or a shared link opens it (no history entry per server)
        history.replaceState(null, '', `${location.pathname}${searchWithServer(location.search, kid)}${location.hash}`);
    }
    state.busy = true;
    lockForm(true);
    state.error = null;
    render();
    const view = VISITORS ? 'foreigners' : 'caravans';
    const { status, body } = await api(`/api/${view}?kid=${encodeURIComponent(kid)}${nocache ? '&nocache=1' : ''}`);
    state.busy = false;
    lockForm(false);
    if (status === 200) {
        if (state.data?.kid !== body.kid) {
            state.update = undefined; // another server: its update status is read anew
            state.sawJob = false;
        }
        state.data = body;
        state.loadedAt = Date.now();
        state.hot = null;
    } else {
        state.data = null;
        state.error = body;
        clearTimeout(state.updateTimer);
    }
    render();
    if (status === 200) loadUpdate();
    return true;
}

async function enter() {
    // the visitors page is our own server (none while the config is unreadable: the notice says so); the caravans page: the address names the server (`?server=125`), else the last one looked up
    // (our own server, which an earlier version remembered as the last one, is not a default of the caravans page: it has its own page)
    const last = parseServer(localStorage.getItem(KID_KEY));
    const server = VISITORS ? state.home : serverFromSearch(location.search) ?? (last === state.home ? null : last);
    if (server !== null) await select(server);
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
    localStorage.removeItem('cf_token'); // the access token of an earlier version, no longer used: not kept in the browser
    state.dicts.en = await (await fetch('i18n/en.json')).json(); // English first: the others fall back to it
    const config = await api('/api/config'); // our own server, from wrangler.toml
    if (config.status === 200) state.home = config.body.homeServer;
    else state.error = config.body;
    const lang = el('lang');
    for (const [code, name] of LANGUAGES) lang.add(new Option(name, code));
    lang.onchange = () => {
        localStorage.setItem(LANG_KEY, lang.value);
        setLanguage(lang.value);
    };
    if (!VISITORS) {
        el('find').addEventListener('submit', find);
        buildServers();
    }
    const preferred = pickLanguage(localStorage.getItem(LANG_KEY), navigator.languages || [navigator.language]);
    lang.value = preferred;
    await setLanguage(preferred);
    setInterval(() => {
        if (!state.data) return;
        renderResult();
        renderUpdate();
    }, REDRAW_MS);
    document.addEventListener('visibilitychange', () => state.data && !document.hidden && loadUpdate());
    await enter();
}

start();
