// The Player Watch page: loads the list from /api/playerwatch/state and shows the watched players, each with the last reading the Worker has of them (their
// place, shield, alliance and power, and how old the tracker's scan is that it comes from), in a table and on the map of the home server: a red dot for an
// unshielded player, a blue one for a shielded one. Telling Discord and Telegram is the Worker's, the page only shows what it sees and, for the admin password,
// edits the list: add a player (by name, looked up once, or by id; from then on the Worker follows the id, so a rename doesn't lose them), remove one, switch the
// watch on or off, and send a test message to the channels (how many are set up comes with the answer, never the secrets). Every text comes from
// i18n/<language>.json; names go in as text, never as markup. The password (the page needs the view one) and the language are the masthead's (shell/nav.js).
// The routes are in src/tools/playerwatch/index.js.
import { api, h } from '../shell/dom.js';
import { ageParts, fmtPower } from '../shell/format.js';
import { loadTexts } from '../shell/i18n.js';
import { ageTier, mapAgeBox } from '../shell/map-age.js';
import { DEFAULT_BOUNDS, createMap, s } from '../shell/map.js';
import { mapPlayers, placeText, scanAgeSec, sortRows } from './format.js';

// How often the Worker is asked for the state again (it changes with every scan, about every ten minutes), and how often the ages are redrawn.
const RELOAD_MS = 60_000;
const REDRAW_MS = 30_000;
// data: the last answer of the Worker (null until loaded); loadedAt: when it came (the browser's clock), to tell how much of the Worker's clock has passed since;
// busy: a switch or a test is on its way
const state = { lang: 'en', data: null, loadedAt: 0, busy: false };
let t = (key) => key; // set in start(), once the texts are loaded

const el = (id) => document.getElementById(id);

// ---- small pieces -----------------------------------------------------------------------------------------------

/** The text of an error the Worker named (`{ error }`). */
const errorText = (body) => (body?.error ? t(`error.${body.error}`) : t('error.generic', { error: '?' }));

/** The Worker's clock now: its clock when the answer came, plus the time that has passed here since. */
const workerNow = () => state.data.now + (Date.now() - state.loadedAt);

const age = (seconds) => {
    const { unit, n } = ageParts(seconds);
    return t(`age.${unit}`, { n });
};

/** How old the reading's scan is as words ("3 min"), or that it isn't known. */
const scanText = (scanAt) => {
    const seconds = scanAgeSec(scanAt, workerNow());
    return seconds === null ? t('scan.unknown') : t('scan.age', { age: age(seconds) });
};

/** The notice above the page (a failed load or switch), or with `id` 'add-message' the one under the add form. */
function setNotice(text, id = 'message') {
    const node = el(id);
    node.textContent = text;
    node.hidden = !text;
}

/** The same as words for a row: "3 min ago". */
const agoText = (scanAt) => {
    const seconds = scanAgeSec(scanAt, workerNow());
    return seconds === null ? t('scan.unknown_reading') : t('scan.ago', { age: age(seconds) });
};

const shieldText = (reading) => t(reading.shielded ? 'shield.on' : 'shield.off');

/** A row lights up its dot on the map and the dot its row, while the pointer is on one of them. */
function lightsUp(node, uid) {
    const others = (on) => document.querySelectorAll(`[data-uid="${uid}"]`).forEach((other) => other.classList.toggle('hot', on));
    node.addEventListener('mouseenter', () => others(true));
    node.addEventListener('mouseleave', () => others(false));
    return node;
}

// ---- the state --------------------------------------------------------------------------------------------------

/** The age of the map at the top, the switch (the admin's) and what the watch does. */
function renderStatus() {
    const { data } = state;
    const seconds = scanAgeSec(data.scanAt, workerNow());
    const toggle = h('button', { type: 'button', className: 'needs-admin' }, t(data.active ? 'status.switch_off' : 'status.switch_on'));
    toggle.disabled = state.busy;
    toggle.addEventListener('click', () => setActive(!data.active));
    el('status').replaceChildren(
        h(
            'div',
            { className: 'bar' },
            mapAgeBox(h, { scan: scanText(data.scanAt), scanTitle: t('scan.title'), read: '', readTitle: '', tier: ageTier(seconds) }),
            h('span', { className: 'switch' }, h('span', { className: data.active ? 'state-on' : 'state-off' }, t(data.active ? 'status.on' : 'status.off')), toggle),
        ),
        h('p', { className: 'hint muted small' }, t(data.active ? 'status.hint_on' : 'status.hint_off')),
    );
}

/** Remove: the first click asks again for a few seconds, the second one removes. */
function removeButton(player) {
    const button = h('button', { type: 'button', className: 'remove' }, t('row.remove'));
    let timer = null;
    button.addEventListener('click', async () => {
        if (!timer) {
            button.textContent = t('row.remove_confirm');
            button.classList.add('sure');
            timer = setTimeout(() => {
                timer = null;
                button.textContent = t('row.remove');
                button.classList.remove('sure');
            }, 4000);
            return;
        }
        clearTimeout(timer);
        button.disabled = true;
        const { status, body } = await api('DELETE', `/api/playerwatch/players/${player.uid}`);
        if (status === 200) accept(body);
        else {
            setNotice(errorText(body));
            await load();
        }
    });
    return button;
}

function row(player) {
    const { reading } = player;
    const home = state.data.kid;
    const cells = reading
        ? [
              h('td', {}, h('span', { className: 'name' }, reading.nick), reading.tag ? h('span', { className: 'tag' }, ` [${reading.tag}]`) : null),
              h('td', { className: 'where' }, h('span', { className: reading.kid !== null && reading.kid !== home ? 'other' : '' }, placeText(reading, home))),
              h('td', {}, h('span', { className: `shield ${reading.shielded ? 'shielded' : 'unshielded'}` }, shieldText(reading))),
              h('td', { className: 'number' }, fmtPower(reading.power)),
              h('td', { title: t('scan.title') }, agoText(reading.scanAt)),
          ]
        : [h('td', {}, h('span', { className: 'name' }, player.name)), h('td', { className: 'muted', colSpan: 4 }, t('row.waiting'))];
    return lightsUp(
        h('tr', { className: reading ? (reading.shielded ? 'shielded' : 'unshielded') : '', 'data-uid': player.uid }, ...cells, h('td', { className: 'remove-col needs-admin' }, removeButton(player))),
        player.uid,
    );
}

function renderPlayers() {
    const { players } = state.data;
    const box = el('players');
    if (!players.length) return box.replaceChildren(h('p', { className: 'empty' }, t('empty')));
    const head = ['player', 'place', 'shield', 'power', 'scan'].map((key) => h('th', {}, t(`table.${key}`)));
    box.replaceChildren(
        h('p', { className: 'summary' }, h('strong', {}, t('summary.count', { n: players.length, max: state.data.max }))),
        h('div', { className: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ...head, h('th', { className: 'needs-admin' }))), h('tbody', {}, ...sortRows(players).map(row)))),
    );
}

/** The map of the home server with a dot per player: red unshielded, blue shielded; the ones in another kingdom are only counted. */
function renderMap() {
    const { data } = state;
    const box = el('map');
    const { dots, others } = mapPlayers(data.players, data.kid);
    box.hidden = data.players.length === 0;
    if (box.hidden) return;
    const { svg, px, py } = createMap({ role: 'img', 'aria-label': t('map.label') }, t('map.royal_city'), data.bounds ?? DEFAULT_BOUNDS);
    for (const { uid, reading } of dots) {
        const label = t('map.player', { name: reading.nick, tag: reading.tag ? ` [${reading.tag}]` : '', place: placeText(reading, data.kid), power: fmtPower(reading.power), shield: shieldText(reading) });
        const dot = s(
            'g',
            { class: `player ${reading.shielded ? 'shielded' : 'unshielded'}`, 'data-uid': uid },
            s('title', {}, label),
            s('circle', { cx: px(reading.x), cy: py(reading.y), r: 11 }),
            // the name goes to the left of a dot near the right edge, so it isn't cut off
            s('text', { x: px(reading.x) + (reading.x > 800 ? -16 : 16), y: py(reading.y) - 14, 'text-anchor': reading.x > 800 ? 'end' : 'start' }, reading.nick),
        );
        lightsUp(dot, uid);
        svg.append(dot);
    }
    // replaceChildren would write a null as the text "null": the part that may be missing is filtered out
    box.replaceChildren(...[
        h('h2', {}, t('map.title', { server: data.kid })),
        svg,
        h('div', { className: 'legend muted small' }, ...['unshielded', 'shielded'].map((key) => h('span', { className: 'legend-item' }, h('i', { className: `swatch ${key}` }), t(`legend.${key}`)))),
        others ? h('p', { className: 'note muted small' }, t('map.others', { n: others })) : null,
    ].filter(Boolean));
}

/** Where the alerts go (the admin only: how many Discord webhooks and Telegram chats the Worker has), and the test button. */
function renderChannels() {
    const { channels } = state.data;
    if (!channels) return el('channels').replaceChildren();
    const parts = [];
    if (channels.webhooks) parts.push(t('channels.discord', { n: channels.webhooks }));
    if (channels.telegram) parts.push(t('channels.telegram', { n: channels.telegram }));
    if (channels.greeting) parts.push(t('channels.greeting'));
    const test = h('button', { type: 'button' }, t('channels.test'));
    test.disabled = state.busy || !(channels.webhooks || channels.telegram);
    test.addEventListener('click', sendTest);
    el('channels').replaceChildren(
        h('p', {}, h('strong', {}, t('channels.title')), ' ', parts.length ? parts.join(' · ') : h('span', { className: 'muted' }, t('channels.none'))),
        test,
        h('p', { id: 'test-message', className: 'muted small', hidden: true }),
    );
}

function render() {
    document.title = t('header.title');
    el('title').textContent = t('header.title');
    el('query').placeholder = t('add.placeholder');
    el('add-submit').textContent = t('add.submit');
    if (!state.data) return;
    el('add-hint').textContent = t('add.hint', { server: state.data.kid });
    renderStatus();
    renderPlayers();
    renderMap();
    renderChannels();
}

/** Takes a state the Worker sent in and draws it. */
function accept(data) {
    state.data = data;
    state.loadedAt = Date.now();
    setNotice('');
    render();
}

// ---- talking to the Worker --------------------------------------------------------------------------------------

async function load() {
    const { status, body } = await api('GET', '/api/playerwatch/state');
    if (status === 200) accept(body);
    else if (status !== 401) setNotice(errorText(body));
}

async function setActive(active) {
    state.busy = true;
    renderStatus();
    const { status, body } = await api('PUT', '/api/playerwatch/active', { active });
    state.busy = false;
    if (status === 200) accept(body);
    else {
        setNotice(errorText(body));
        renderStatus();
    }
}

async function sendTest() {
    state.busy = true;
    renderChannels();
    const { status, body } = await api('POST', '/api/playerwatch/test');
    state.busy = false;
    renderChannels();
    const note = el('test-message');
    note.textContent = status === 200 ? t('channels.sent', { sent: body.sent, channels: body.channels }) : errorText(body);
    note.hidden = false;
}

async function add(event) {
    event.preventDefault();
    const query = el('query').value.trim();
    if (!query) return;
    const button = el('add-submit');
    button.disabled = true;
    setNotice('', 'add-message');
    const { status, body } = await api('POST', '/api/playerwatch/players', { query });
    button.disabled = false;
    if (status === 200) {
        el('query').value = '';
        accept(body);
    } else if (status !== 401) setNotice(errorText(body), 'add-message');
}

async function start() {
    const texts = await loadTexts();
    state.lang = texts.lang;
    t = texts.t;
    document.documentElement.lang = state.lang;
    el('add').addEventListener('submit', add);
    render();
    await load();
    setInterval(() => {
        if (!document.hidden) load();
    }, RELOAD_MS);
    setInterval(() => {
        if (state.data && !document.hidden) {
            renderStatus();
            renderPlayers();
        }
    }, REDRAW_MS);
}

start();
