// The Pumpkin Caravans and Visitors pages: takes a server number (a bubble, or `?server=` in the address; only the offered servers, servers.js:
// any other is told so without asking the Worker), loads that server's caravans from
// /api/caravans/list and draws them (soonest to arrive first, the order the Worker gives), the Golden Trains (alliance caravans, `trains`) apart from them
// in a table of their own, numbered G1, G2 ..., and on the map with their own picture. The countdowns are worked out from
// the Worker's server clock and redrawn every few seconds without asking again. Next to them is the status of the
// server's map update (/api/caravans/update, polled; shell/map-update.js), with a button that starts a scan for whoever has the action password;
// when a scan has ended the caravans are loaded again. Every text comes from i18n/<language>.json; names go
// in as text, never as markup. The language is the masthead's (shell/nav.js). The routes are in src/tools/caravans/index.js.
// Our own server (the kingdom of the player's own profile, else `SERVER` in wrangler.toml; read from /api/config: `state.home`) has a page of its own, visitors.html (the same script, `VISITORS`): no server to pick, and its map shows the
// players who are from another server (/api/caravans/foreigners) as dots (blue if shielded, red if not) and in the table, not the caravans, and on it the
// alliance hives (a dashed box with the tag).
import { api, h } from '../shell/dom.js';
import { loadTexts } from '../shell/i18n.js';
import { DEFAULT_BOUNDS, createMap, s } from '../shell/map.js';
import { ageTier, mapAgeBox } from '../shell/map-age.js';
import { createMapUpdate } from '../shell/map-update.js';
import { ageParts, durationParts, fmtPower, parseServer, positionAt, searchWithServer, serverClock, serverFromSearch } from './format.js';
import { KINGDOM_GAP_MS, SHORTCUT_SERVERS, offered } from './servers.js';

const KID_KEY = 'cf_kid';
// The visitors page (the <body>'s data-page) is about our own server, whose map shows the players from other servers instead of the caravans.
const VISITORS = document.body.dataset.page === 'visitors';
// How soon the map is asked for again while a scan that just finished is not in it yet (the tracker reuses its answers for about 30 seconds).
const PENDING_RETRY_MS = 35_000;
// How often the countdowns are redrawn, and so how soon an arrived caravan leaves the list.
const REDRAW_MS = 15_000;
// data: the last answer of the Worker (null until loaded); loadedAt: when it came (the browser's clock), to tell how much
// of the Worker's server clock has passed since; busy: a search is running; error: what the Worker answered with when the
// last search failed (kept as it is, so the notice changes language with the page); hot: the id of the caravan whose table row
// the pointer is on (lit up on the map); server: the selected server (a number), also in the address as ?server=; home: our own server
// (wrangler.toml's SERVER, null where /api/config could not be read)
const state = { lang: 'en', home: null, data: null, loadedAt: 0, busy: false, error: null, hot: null, server: null };

const el = (id) => document.getElementById(id);
let t = (key) => key; // set in start(), once the texts are loaded
let mapUpdate; // the map update's status line (shell/map-update.js), made in start()

// ---- the server -------------------------------------------------------------------------------------------------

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

/** Seconds until the tracker takes a new scan of the displayed server: it refuses one while the map was scanned less than five minutes ago, by anybody. */
const scanGapLeft = () => (state.data?.scanAt == null ? 0 : Math.max(0, (state.data.scanAt + KINGDOM_GAP_MS - serverNow()) / 1000));

/** The notice above the list: the last search's error, in the page's language. */
function renderNotice() {
    const node = el('message');
    node.textContent = state.error ? errorText(state.error) : '';
    node.hidden = !state.error;
}

// ---- the list ---------------------------------------------------------------------------------------------------

const place = ({ x, y }) => t('caravan.place', { x, y });

/**
 * One caravan: its number on the map, when it arrives (in how long, and the time of day on the server's clock and the user's), who, where it probably is now, where it goes.
 * A Golden Train (`train`) also says how often it was plundered.
 */
function row(caravan, number, now, train = false) {
    const here = positionAt(caravan, now); // where it probably is now: the same estimate as its dot on the map
    const clock = t('caravan.clock', { server: serverClock(caravan.arrivesAt), local: localTime(caravan.arrivesAt) });
    const tr = h(
        'tr',
        {},
        h('td', { className: train ? 'number train' : 'number' }, String(number)),
        h(
            'td',
            { className: 'arrives' },
            h('strong', {}, t('caravan.in', { time: duration((caravan.arrivesAt - now) / 1000) })),
            h('div', { className: 'muted small', title: t('caravan.clock_title') }, clock),
        ),
        h('td', {}, h('span', { className: 'name' }, caravan.nick), caravan.tag ? h('span', { className: 'tag' }, ` [${caravan.tag}]`) : null),
        ...(train ? [h('td', { className: 'plundered' }, String(caravan.plundered))] : []),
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

/** How long ago this site read the tracker for what is shown (the Worker keeps a view for a while), in words. */
function readText(data) {
    const ago = data.readAgoSec + (Date.now() - state.loadedAt) / 1000;
    return ago < 60 ? t('summary.read_now') : t('summary.read', { age: age(ago) });
}

/** A table of `columns` (the keys of `table.*`) with the `body` rows. */
function table(columns, body) {
    const head = columns.map((key) => h('th', { title: key === 'now' ? t('table.now_title') : undefined }, t(`table.${key}`)));
    return h('div', { className: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ...head)), h('tbody', {}, ...body)));
}

/**
 * The answer drawn: how many caravans (or, on the visitors page, players from another server), what is searched for, how old the scan is,
 * the map and the table (or that there is none), then the Golden Trains with a table of their own.
 */
function renderResult() {
    const box = el('result');
    box.replaceChildren();
    const { data } = state;
    if (!data) return;
    const foreign = Array.isArray(data.players);
    const now = serverNow();
    const rows = foreign ? data.players : data.caravans.filter((caravan) => caravan.arrivesAt > now); // an arrived caravan leaves the list
    const trains = foreign ? [] : (data.trains ?? []).filter((train) => train.arrivesAt > now); // a view kept from before the trains were listed has none
    const scan = data.scanAt === null ? t('summary.scan_unknown') : t('summary.scan', { age: age((now - data.scanAt) / 1000) });
    const count = foreign ? t('summary.foreign_count', { n: rows.length }) : t('summary.count', { n: rows.length });
    const filter = foreign ? t('summary.foreign_filter', { server: data.kid, total: data.total }) : t('summary.filter', { total: data.total });
    box.append(
        mapAgeBox(h, {
            scan,
            scanTitle: t('summary.scan_title'),
            read: readText(data),
            readTitle: t('summary.read_title'),
            tier: ageTier(data.scanAt === null ? null : (now - data.scanAt) / 1000),
            notice: data.stale ? t(`stale.${data.stale === 'pending' && !mapUpdate.automatic() ? 'pending_reload' : data.stale}`) : null, // (a page that doesn't update itself can't ask again)
        }),
        h('p', { className: 'summary' }, h('strong', {}, count)),
        h('p', { className: 'muted small' }, filter),
    );
    renderMap(rows, trains, now, foreign);
    if (rows.length === 0) box.append(h('p', { className: 'empty' }, t(foreign ? 'empty_foreign' : 'empty')));
    else {
        const columns = foreign ? ['number', 'player', 'home', 'position', 'power'] : ['number', 'arrives', 'owner', 'now', 'to'];
        box.append(table(columns, rows.map((item, i) => (foreign ? foreignerRow(item, i + 1) : row(item, i + 1, now)))));
    }
    if (trains.length > 0) {
        box.append(
            h('p', { className: 'summary train-summary' }, h('strong', {}, t('summary.train_count', { n: trains.length }))),
            h('p', { className: 'muted small' }, t('summary.train_filter')),
            table(['number', 'arrives', 'owner', 'plundered', 'now', 'to'], trains.map((train, i) => row(train, `G${i + 1}`, now, true))),
        );
    }
    applyHot();
}

// ---- the map ----------------------------------------------------------------------------------------------------

// A caravan on the map: its picture centered on where it is, drawn this wide and high in game squares (the cart's is 160 by 136, the Golden Train's 160 by 94).
const CARTS = {
    caravan: { href: '/assets/icons/map/cart_6.png', w: 56, h: 48 },
    train: { href: '/assets/icons/map/train_gold.png', w: 64, h: 38 },
};

/** The picture of a caravan (`kind`: `caravan` or `train`) at (x, y), mirrored about its middle where it travels to the right (both pictures face left). */
function cart(caravan, kind, x, y, px, py) {
    const { href, w, h: height } = CARTS[kind];
    const picture = s('image', { href, x: px(x) - w / 2, y: py(y) - height / 2, width: w, height });
    return s('g', caravan.to.x > x ? { transform: `translate(${2 * px(x)} 0) scale(-1 1)` } : {}, picture);
}

/**
 * The caravans and the Golden Trains (numbered G1, G2 ... as in their table, in gold): a cart or train where each one probably is now (`positionAt`; facing the way
 * it travels), a line from it to its destination, a ring on the destination, and its number from the table. Hovering one names the owner and lights up its row.
 */
function drawCaravans({ svg: drawing, px, py }, rows, trains, now) {
    const items = [
        ...rows.map((caravan, i) => ({ caravan, kind: 'caravan', number: String(i + 1) })),
        ...trains.map((caravan, i) => ({ caravan, kind: 'train', number: `G${i + 1}` })),
    ].map((item) => ({ ...item, at: positionAt(item.caravan, now) }));
    for (const { caravan, kind, at } of items) {
        const id = caravan.id;
        drawing.append(s('line', { class: `route ${kind}`, 'data-id': id, x1: px(at.x), y1: py(at.y), x2: px(caravan.to.x), y2: py(caravan.to.y) }));
        drawing.append(s('circle', { class: `target ${kind}`, 'data-id': id, cx: px(caravan.to.x), cy: py(caravan.to.y), r: 14 }));
    }
    for (const { caravan, kind, number, at } of items) {
        const name = t('map.caravan', { number, name: caravan.nick, tag: caravan.tag ? ` [${caravan.tag}]` : '', from: place(caravan.from), to: place(caravan.to) });
        const { w, h: height } = CARTS[kind];
        const label = s('text', { x: px(at.x) + w / 2, y: py(at.y) - height / 2 }, number);
        drawing.append(lightsUp(s('g', { class: `caravan ${kind}`, 'data-id': caravan.id }, s('title', {}, name), cart(caravan, kind, at.x, at.y, px, py), label), caravan.id));
    }
}

/** The alliance hives: a dashed box around the players of the base (x, y its middle, w, h its size), the alliance tag above it. Hovering names the alliance. */
function drawHives({ svg: drawing, px, py }, hives) {
    for (const hive of hives) {
        const title = t('map.hive', { tag: hive.tag, name: hive.name, players: hive.players, w: hive.w, h: hive.h, place: place(hive) });
        drawing.append(
            s('g', { class: 'hive' }, s('title', {}, title), s('rect', { x: px(hive.x) - hive.w / 2, y: py(hive.y) - hive.h / 2, width: hive.w, height: hive.h, rx: 4 }),
                s('text', { x: px(hive.x), y: py(hive.y) - hive.h / 2 - 8, 'text-anchor': 'middle' }, hive.tag || hive.name)),
        );
    }
}

/** The players from another server: a dot each at their place (blue if shielded, red if not), with its number from the table. Hovering a dot names the player and lights up their row. */
function drawForeigners({ svg: drawing, px, py }, rows) {
    rows.forEach((player, i) => {
        const name = t('map.foreign', { number: i + 1, name: player.nick, tag: player.tag ? ` [${player.tag}]` : '', home: player.home, place: place(player), power: fmtPower(player.power), shield: t(player.shielded ? 'shield.on' : 'shield.off') });
        const dot = s('g', { class: `caravan foreigner ${player.shielded ? 'shielded' : 'unshielded'}`, 'data-id': player.id }, s('title', {}, name), s('circle', { cx: px(player.x), cy: py(player.y), r: 11 }), s('text', { x: px(player.x) + 16, y: py(player.y) - 14 }, String(i + 1)));
        drawing.append(lightsUp(dot, player.id));
    });
}

/** The map of the displayed server: the ground, then the caravans and trains (or, on the visitors page, the players from other servers). */
function renderMap(rows, trains, now, foreign) {
    const box = el('map');
    box.replaceChildren();
    const hives = foreign ? state.data.hives ?? [] : []; // the alliance hives of the map (the visitors page only)
    box.hidden = rows.length === 0 && trains.length === 0 && hives.length === 0;
    if (box.hidden) return;
    const bounds = state.data.bounds ?? DEFAULT_BOUNDS;
    const map = createMap({ role: 'img', 'aria-label': t(foreign ? 'map.foreign_label' : 'map.label') }, t('map.royal_city'), bounds);
    if (foreign) {
        drawHives(map, hives);
        drawForeigners(map, rows);
    } else drawCaravans(map, rows, trains, now);
    box.append(h('h2', {}, t('map.title', { server: state.data.kid })), map.svg, h('p', { className: 'muted small' }, t(foreign ? 'map.foreign_hint' : 'map.hint', { min: bounds.min, last: bounds.max - 1 })));
    if (trains.length) box.append(h('p', { className: 'muted small' }, t('map.train_hint')));
    if (hives.length) box.append(h('p', { className: 'muted small' }, t('map.hive_hint', state.data.hiveRule)));
}

/** Every text of the page in the chosen language (the list is drawn again too). */
function render() {
    const title = VISITORS ? t('header.visitors_title') : t('header.title');
    document.title = title;
    el('title').textContent = title;
    if (!VISITORS) {
        el('kid-label').textContent = t('find.label');
        el('servers').title = t('find.shortcuts');
        markServer();
    }
    renderNotice();
    mapUpdate.render();
    renderResult();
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

/** Shows which server is selected: its bubble filled. */
function markServer() {
    for (const bubble of el('servers').children) bubble.setAttribute('aria-pressed', String(Number(bubble.textContent) === state.server));
}

/** Selects a server, from a bubble or the address, and looks at its map. */
async function select(server) {
    if (state.busy) return false;
    return search(String(server));
}

/**
 * Loads the caravans of a server, or on the visitors page the players from other servers. A server that is not offered (servers.js) is
 * told so and nothing is asked: the Worker would refuse it too, but this way no request is made at all. False where a search is running
 * already and nothing was done. Only the caravans page keeps the server in the address and as the last one looked up.
 */
async function search(kid) {
    if (state.busy) return false;
    state.server = parseServer(kid);
    const view = VISITORS ? 'foreigners' : 'list';
    if (!offered(view, state.server, state.home)) {
        state.data = null;
        state.error = { error: 'server_not_offered' };
        mapUpdate.stop();
        render();
        return true;
    }
    if (!VISITORS) {
        localStorage.setItem(KID_KEY, kid);
        // the address names the server, so a bookmark or a shared link opens it (no history entry per server)
        history.replaceState(null, '', `${location.pathname}${searchWithServer(location.search, kid)}${location.hash}`);
    }
    state.busy = true;
    state.error = null;
    render();
    const { status, body } = await api('GET', `/api/caravans/${view}?kid=${encodeURIComponent(kid)}`);
    state.busy = false;
    clearTimeout(state.retryTimer);
    if (status === 200) {
        if (state.data?.kid !== body.kid) mapUpdate.reset();
        state.data = body;
        state.loadedAt = Date.now();
        state.hot = null;
        if (body.stale === 'pending' && mapUpdate.automatic()) state.retryTimer = setTimeout(() => search(String(kid)), PENDING_RETRY_MS); // the scan's map is not there yet
    } else {
        state.data = null;
        state.error = body;
        mapUpdate.stop();
    }
    render();
    if (status === 200) mapUpdate.load();
    return true;
}

async function enter() {
    // the visitors page is our own server (none while the config is unreadable: the notice says so); the caravans page: the address names the server (`?server=125`), else the last one looked up
    // (a server that is not offered, such as one an earlier version remembered, is not a default and is left out; one the address names is told so)
    const remembered = parseServer(localStorage.getItem(KID_KEY));
    const last = SHORTCUT_SERVERS.includes(remembered) ? remembered : null;
    const server = VISITORS ? state.home : serverFromSearch(location.search) ?? last;
    if (server !== null) await select(server);
}

async function start() {
    const texts = await loadTexts();
    state.lang = texts.lang;
    t = texts.t;
    document.documentElement.lang = state.lang;
    mapUpdate = createMapUpdate({ box: el('update'), t, kid: () => state.data?.kid, freshLeft: scanGapLeft, reload: (kid) => search(String(kid)), manualStart: !VISITORS });
    const config = await api('GET', '/api/config'); // our own server, from wrangler.toml
    if (config.status === 200) state.home = config.body.homeServer;
    else state.error = config.body;
    if (!VISITORS) buildServers();
    render();
    setInterval(() => {
        if (!state.data) return;
        renderResult();
        mapUpdate.render();
    }, REDRAW_MS);
    document.addEventListener('visibilitychange', () => state.data && !document.hidden && mapUpdate.load());
    await enter();
}

start();
