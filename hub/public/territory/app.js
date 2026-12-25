// The Territory Plan page: the territorial map of our own server in Frozen Era, drawn like the community planner's (FLOK, "Kingdom Plan", see render.js), with
// who holds each city and stronghold and what our alliance plans to take next and to give up.
//
// Who holds a tile comes from the tracker's map (`GET /api/territory/map`, the `mechs` list, kept and refreshed like the other map pages) and, for the tiles the
// tracker doesn't list, from the owners the admin set by hand (the state's `owners`): while the tracker's list is empty, that is every tile. The map is
// only ever updated by the button of the update box (`shell/map-update.js` with `manualOnly`): the page never starts a scan by itself and reads the map
// again only when it opens and when a scan has finished. Everybody with the view password sees the map, the owners and the plan; the admin password edits
// (`needs-admin`; the edit tools are hidden for everybody else and the Worker refuses their saves): in "Plan" mode a click marks a tile to be taken (or, for
// one of ours, to be released) or removes its mark, in "Set owners" mode a click gives the tile to the chosen alliance. The rules are `plan.js`, the same for
// the page and the tests: a click the rules refuse says why and changes nothing, a mark that a newer map makes invalid is shown red with its reason. Changes
// are kept in the page until "Save" (`PUT /api/territory/state`, 409 where the state was saved elsewhere meanwhile: "Undo changes" loads the saved one).
// Every text comes from i18n/<language>.json. The routes are in src/tools/territory/index.js.
import { api, authAnswer, h, siteConfig } from '../shell/dom.js';
import { loadTexts } from '../shell/i18n.js';
import { KINGDOM_GAP_MS } from '../caravans/servers.js';
import { ageTier, mapAgeBox } from '../shell/map-age.js';
import { createMapUpdate } from '../shell/map-update.js';
import { ALLIANCES, tagKey } from './alliances.js';
import { DAILY_LIMIT, HELD_LIMIT, TILES, tileById } from './grid.js';
import { candidates, emptyState, evaluate, ownersOf, paint, toggle } from './plan.js';
import { drawMap } from './render.js';

/** How often the ages are drawn again (ms). */
const REDRAW_MS = 15_000;

// map: the last answer of /api/territory/map (null until loaded or where it failed); loadedAt: when it came (the browser's clock); mapError: what the Worker
// answered when the map could not be loaded; saved / draft: the state as saved and as it is being edited; me: our alliance's tag; kid: our server;
// isAdmin: the admin password; canEdit: the admin has the editor open ("Edit plan" opens it, "Close editor" and a save close it; the page is then as everybody else sees it); mode: `plan` or `owners`; paintTag: the alliance a click gives a tile to in `owners` mode ('' for nobody); selected: the framed
// tile's id; notice: what the last click or save said (`{ text }`); saving: a save is on its way
const state = {
    lang: 'en',
    map: null,
    loadedAt: 0,
    mapError: null,
    saved: emptyState(),
    draft: emptyState(),
    me: '',
    kid: null,
    isAdmin: false,
    canEdit: false,
    mode: 'plan',
    paintTag: '',
    selected: null,
    notice: null,
    saving: false,
    busy: false,
};

const el = (id) => document.getElementById(id);
let t = (key) => key; // set in start(), once the texts are loaded
let mapUpdate; // the update box (shell/map-update.js), made in start()

// ---- small pieces -----------------------------------------------------------------------------------------------

/** The text for an error answer of the Worker, in the page's language. */
function errorText(body) {
    const code = body?.error ?? 'generic';
    const text = t(`error.${code}`);
    return text === `error.${code}` ? t('error.generic', { error: code }) : text;
}

const age = (seconds) => {
    const secs = Math.max(0, seconds);
    if (secs >= 86400) return t('age.day', { n: Math.floor(secs / 86400) });
    if (secs >= 3600) return t('age.hour', { n: Math.floor(secs / 3600) });
    return t('age.min', { n: Math.max(1, Math.floor(secs / 60)) });
};

/** The tracker's own clock now (the map's `serverMs` plus what has passed since it was loaded). */
const serverNow = () => (state.map ? state.map.serverMs + (Date.now() - state.loadedAt) : Date.now());
const scanGapLeft = () => (state.map?.scanAt == null ? 0 : Math.max(0, (state.map.scanAt + KINGDOM_GAP_MS - serverNow()) / 1000));

/** Who holds each tile now: the tracker's rows, else the owners set by hand. */
const currentOwners = () => ownersOf(state.map?.tiles ?? [], state.draft.owners);
const apiIds = () => new Set((state.map?.tiles ?? []).map((tile) => tile.id));
const isDirty = () => JSON.stringify([state.draft.owners, state.draft.take, state.draft.release]) !== JSON.stringify([state.saved.owners, state.saved.take, state.saved.release]);

/** "City Lv.4 · X: 737 · Y: 337 · SOIM · Herb +15%", as the community planner words a tile. */
function labelOf(tile, owner) {
    const parts = [tile.kind === 'royal' ? t('tile.royal') : `${t(`tile.${tile.kind}`)} ${t('tile.level', { level: tile.level })}`, `X: ${tile.x}`, `Y: ${tile.y}`];
    if (owner) parts.push(owner.tag);
    if (tile.kind === 'city') parts.push(t('tile.buff', { type: t(`buff.${tile.buff.type}`), bonus: tile.buff.bonus }));
    if (tile.kind === 'stronghold') parts.push(t('tile.res', { n: tile.res.toLocaleString(state.lang) }));
    return parts.join(' · ');
}

/** "Stronghold Lv.2 · 887:262" for the plan's list. */
const shortLabel = (tile) => `${t(`tile.${tile.kind}`)} ${t('tile.level', { level: tile.level })} · ${tile.x}:${tile.y}`;

// ---- drawing ----------------------------------------------------------------------------------------------------

function renderMessage() {
    const node = el('message');
    const text = state.mapError ? errorText(state.mapError) : (state.notice?.text ?? '');
    node.textContent = text;
    node.hidden = !text;
}

/** How old the map is, how much of it the tracker lists, and why the shown map is a kept one. */
function renderAge() {
    const box = el('age');
    box.replaceChildren();
    const { map } = state;
    if (!map) return;
    const now = serverNow();
    const scan = map.scanAt === null ? t('summary.scan_unknown') : t('summary.scan', { age: age((now - map.scanAt) / 1000) });
    const ago = map.readAgoSec + (Date.now() - state.loadedAt) / 1000;
    box.append(
        mapAgeBox(h, {
            scan,
            scanTitle: t('summary.scan_title'),
            read: ago < 60 ? t('summary.read_now') : t('summary.read', { age: age(ago) }),
            readTitle: t('summary.read_title'),
            tier: ageTier(map.scanAt === null ? null : (now - map.scanAt) / 1000),
            notice: map.stale ? t(`stale.${map.stale}`) : null,
        }),
        h('p', { className: 'muted small' }, map.tiles.length === 0 ? t('source.none') : t('source.rows', { n: map.tiles.length, all: TILES.filter((tile) => tile.kind !== 'royal').length })),
    );
}

/** The framed tile's line under the map: its label, who holds it and how, and what the plan says of it. */
function renderCell(owners, results) {
    const node = el('cell');
    node.replaceChildren();
    const tile = state.selected && tileById(state.selected);
    if (!tile) return void node.append(t('map.select'));
    const owner = owners[tile.id];
    node.append(h('div', {}, labelOf(tile, owner)));
    if (tile.kind === 'royal') return;
    node.append(h('div', { className: 'muted small' }, owner ? t(owner.source === 'api' ? 'tile.from_api' : 'tile.by_hand', { tag: owner.tag }) : t('tile.free')));
    const mark = results.get(`take:${tile.id}`) ?? results.get(`release:${tile.id}`);
    if (mark) node.append(h('div', { className: 'small' }, `${t(`plan.${mark.type}`)}${mark.ok ? '' : ` · ${t(`reason.${mark.reason}`)}`}`));
}

function onSelect(tile) {
    state.selected = state.selected === tile.id ? null : tile.id; // a second click on the framed tile lets go of it (and, for the admin, still does what a click does)
    state.notice = null;
    if (state.canEdit && tile.kind !== 'royal') {
        if (state.mode === 'owners') {
            if (apiIds().has(tile.id)) state.notice = { text: t('notice.api_owned') };
            else state.draft = paint(state.draft, tile.id, state.paintTag);
        } else {
            const result = toggle(state.draft, currentOwners(), state.me, tile.id);
            if (result.state) state.draft = result.state;
            else state.notice = { text: t(`reason.${result.refused}`) };
        }
    }
    render();
}

/** Opens or closes the editor (admin only): closed, the page is the view-only one, with an "Edit plan" button apart from the map. */
function setEditing(on) {
    state.canEdit = state.isAdmin && on;
    state.selected = null;
    state.notice = null;
    render();
}

/** The button that opens the editor again, beside the plan (the admin's only, while the editor is closed). */
function renderEditBar() {
    const bar = el('edit-bar');
    bar.replaceChildren();
    bar.hidden = !state.isAdmin || state.canEdit;
    if (!bar.hidden) bar.append(h('button', { type: 'button', onclick: () => setEditing(true) }, t('actions.edit')));
}

function renderToolbar() {
    const bar = el('toolbar');
    bar.replaceChildren();
    bar.hidden = !state.canEdit;
    if (!state.canEdit) return;
    const mode = (name) =>
        h('button', { type: 'button', 'aria-pressed': String(state.mode === name), onclick: () => ((state.mode = name), (state.notice = null), render()) }, t(`mode.${name}`));
    bar.append(h('div', { className: 'group' }, h('span', { className: 'label' }, t('mode.label')), mode('plan'), mode('owners')));
    if (state.mode === 'owners') {
        const chip = (tag, text, color) =>
            h(
                'button',
                { type: 'button', 'aria-pressed': String(state.paintTag === tag), onclick: () => ((state.paintTag = tag), render()) },
                color ? h('span', { className: 'swatch', style: `background:${color}` }) : null,
                text,
            );
        bar.append(
            h(
                'div',
                { className: 'group palette' },
                h('span', { className: 'label' }, t('palette.label')),
                ...ALLIANCES.map((alliance) => chip(alliance.tag, alliance.tag, alliance.color)),
                chip('', t('palette.nobody'), null),
            ),
        );
    }
    const dirty = isDirty();
    bar.append(
        h(
            'div',
            { className: 'group' },
            h('button', { type: 'button', disabled: !dirty || state.saving, onclick: save }, t('actions.save')),
            h('button', { type: 'button', disabled: !dirty || state.saving, onclick: loadState }, t('actions.undo')),
            h('button', { type: 'button', disabled: state.draft.take.length + state.draft.release.length === 0, onclick: clearPlan }, t('actions.clear')),
            h('button', { type: 'button', disabled: dirty || state.saving, onclick: () => setEditing(false) }, t('actions.close')),
            dirty ? h('span', { className: 'dirty' }, t('actions.unsaved')) : null,
        ),
    );
}

function renderPlan(evaluation) {
    const { actions, held, after, taken } = evaluation;
    const stat = (label, value, full) => h('div', { className: `stat${full ? ' full' : ''}` }, h('span', {}, label), h('strong', {}, value));
    const heldText = (kind) => t('stats.held_value', { now: held[kind], after: after[kind], max: HELD_LIMIT[kind] });
    el('stats').replaceChildren(
        stat(t('stats.cities'), heldText('city'), after.city >= HELD_LIMIT.city),
        stat(t('stats.strongholds'), heldText('stronghold'), after.stronghold >= HELD_LIMIT.stronghold),
        stat(t('stats.taken'), t('stats.taken_value', { cities: taken.city, citiesMax: DAILY_LIMIT.city, strongholds: taken.stronghold, strongholdsMax: DAILY_LIMIT.stronghold }), false),
    );
    const box = el('plan');
    box.replaceChildren();
    if (actions.length === 0) {
        box.append(h('p', { className: 'muted' }, state.canEdit ? t('plan.empty') : state.isAdmin ? t('plan.nothing') : t('plan.read_only')));
        return;
    }
    box.append(
        h(
            'ul',
            { className: 'actions' },
            ...actions.map((action) => {
                const tile = tileById(action.id);
                const why = [];
                if (!action.ok) why.push(t(`reason.${action.reason}`));
                if (action.releaseFirst) why.push(t('plan.release_first', { id: action.releaseFirst }));
                if (action.via) why.push(t('plan.via', { id: action.via }));
                return h(
                    'li',
                    { className: action.ok ? '' : 'invalid' },
                    h('span', { className: `tag ${action.ok ? action.type : 'invalid'}` }, t(`plan.${action.type}`)),
                    h('span', { className: 'what' }, shortLabel(tile)),
                    state.canEdit ? h('button', { type: 'button', title: t('actions.remove'), 'aria-label': `${t('actions.remove')}: ${shortLabel(tile)}`, onclick: () => removeMark(action) }, '✕') : null,
                    why.length ? h('span', { className: 'why' }, why.join(' · ')) : null,
                );
            }),
        ),
    );
    if (!state.isAdmin) box.append(h('p', { className: 'muted small' }, t('plan.read_only')));
}

/** Everything the page shows, from the state. */
function render() {
    document.title = t('header.title');
    el('title').textContent = t('header.title');
    el('map-title').textContent = t('map.title');
    el('plan-title').textContent = t('plan.title');
    el('rules').textContent = t('rules.note');
    const owners = currentOwners();
    const evaluation = evaluate(state.draft, owners, state.me);
    const results = new Map(evaluation.actions.map((action) => [`${action.type}:${action.id}`, action]));
    const editingPlan = state.canEdit && state.mode === 'plan';
    el('map').replaceChildren(
        drawMap(
            {
                owners,
                ourTag: state.me,
                take: state.draft.take,
                release: state.draft.release,
                results,
                candidates: editingPlan ? new Set(candidates(state.draft, owners, state.me)) : null,
                selected: state.selected,
                label: labelOf,
                onSelect,
            },
            { aria: t('map.label'), north: t('map.north') },
        ),
    );
    renderMessage();
    renderAge();
    renderToolbar();
    renderEditBar();
    renderCell(owners, results);
    renderPlan(evaluation);
    mapUpdate.render();
}

// ---- actions ----------------------------------------------------------------------------------------------------

function removeMark(action) {
    const list = action.type === 'take' ? 'take' : 'release';
    state.draft = { ...state.draft, [list]: state.draft[list].filter((id) => id !== action.id) };
    state.notice = null;
    render();
}

function clearPlan() {
    state.draft = { ...state.draft, take: [], release: [] };
    state.notice = null;
    render();
}

/** Loads the saved state; what is being edited is dropped. */
async function loadState() {
    const { status, body } = await api('GET', '/api/territory/state');
    if (status === 200) {
        state.saved = body.state;
        state.draft = structuredClone(body.state);
        state.me = tagKey(body.alliance);
        state.paintTag ||= state.me;
        state.notice = null;
    } else if (status !== 401) state.notice = { text: errorText(body) };
    render();
}

async function save() {
    state.saving = true;
    render();
    const { status, body } = await api('PUT', '/api/territory/state', { state: state.draft });
    state.saving = false;
    if (status === 200) {
        state.saved = body.state;
        state.draft = structuredClone(body.state);
        state.notice = null;
        state.canEdit = false; // a saved plan closes the editor
        state.selected = null;
    } else state.notice = { text: errorText(body) };
    render();
}

/**
 * Loads the map. False where a load is running already and nothing was done. A failure keeps the map that was shown (the plan and the hand-made owners
 * still work without one), and says why.
 */
async function loadMap() {
    if (state.busy) return false;
    state.busy = true;
    const { status, body } = await api('GET', '/api/territory/map');
    state.busy = false;
    if (status === 200) {
        state.map = body;
        state.loadedAt = Date.now();
        state.mapError = null;
    } else if (status !== 401) state.mapError = body; // a 401 is the masthead's gate: nothing to say here
    render();
    if (status === 200) mapUpdate.load();
    return true;
}

async function start() {
    const texts = await loadTexts();
    state.lang = texts.lang;
    t = texts.t;
    document.documentElement.lang = state.lang;
    const [auth, site] = await Promise.all([authAnswer(), siteConfig()]);
    state.isAdmin = auth.body.level === 'admin';
    state.canEdit = state.isAdmin;
    state.kid = Number.isInteger(Number(site.server)) && Number(site.server) > 0 ? Number(site.server) : null;
    mapUpdate = createMapUpdate({ box: el('update'), t, kid: () => state.kid, freshLeft: scanGapLeft, reload: loadMap, manualOnly: true });
    render();
    setInterval(() => {
        renderAge();
        mapUpdate.render();
    }, REDRAW_MS);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && state.map) mapUpdate.load();
    });
    await Promise.all([loadState(), loadMap()]);
}

start();
