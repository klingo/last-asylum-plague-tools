// The Territory Plan page: the territorial map of our own server in Frozen Era, drawn like the community planner's (FLOK, "Kingdom Plan", see render.js), with
// who holds each city and stronghold and what our alliance plans to take next and to give up, in steps: the plan is a list of steps (tabs, 1 to MAX_STEPS), each
// its own takes and releases on top of the steps before it (`chain` in plan.js); "Implemented" on step 1 makes it true in the hand-made owners and moves the others down.
// Every step may have a day it is planned for (a note, shown on its tab and above its plan). Before the steps' tabs is "Current" (`stepIndex` -1): the map as it is
// now with no step applied, always there, nothing to plan or remove on it (in "Set owners" mode a click still sets an owner).
// A tile under protection (the tracker's `protected_until`) has a bubble on the map and the time left above its name ("2d 6h"); the checkbox under the map hides both.
// The target zone's yellow stars (and its legend and tooltip text) show only with the view password, like the plan.
// Under the map, a table of how many cities and strongholds each alliance holds on the map shown (`tally`), in the map's colours.
// Under the map, the map history: a slider over the daily resets (03:00 CET) with a step each, and Now (replay.js: the recorded changes undone from the tracker's owners; read-only, ownership only; the tiles that changed hands in the day before a step are outlined).
// Above them, the territories a wrong alliance holds against the final plan (`targets.js`, for everybody; only a wrong holder counts, not a tile nobody holds yet).
// Under the plan, the last ownership changes (`GET /api/territory/changes`, public like the map; the Worker finds them by comparing two reads of the map, so a time is "by then", with the two scans in its tooltip).
// Changing a step keeps the later ones: each rests on the steps before it, so what a change no longer allows is marked invalid there (red, with its reason; red dot on its tab). Messages show in the column beside the map, above the plan.
//
// Who holds a tile comes from the tracker's map (`GET /api/territory/map`, the `mechs` list, kept and refreshed like the other map pages) and, for the tiles the
// tracker doesn't list, from the owners the admin set by hand (the state's `owners`): while the tracker's list is empty, that is every tile. The map is
// made by Player Watch's cron (every ten minutes, whether a page is open or not) and, early, by the button of the update box: the page never starts a scan itself. Its update box
// (`shell/map-update.js` with `follow`, for everybody) counts down to the cron's next scan, turns into a spinning wheel when it is over, and the page reads the map again when it opens, when a scan has finished
// (and, while the shown map lags behind that scan, every `RETRY_MS`). Everybody sees the map, the owners and the table under it; the plan (its card, the steps and what they mark on the map) is for the view password and up (without it the Worker sends no steps and the card is hidden); the admin password edits
// (`needs-admin`; the edit tools are hidden for everybody else and the Worker refuses their saves): in "Plan" mode a click marks a tile to be taken (or, for
// one of ours, to be released) or removes its mark, in "Set owners" mode a click gives the tile to the chosen alliance. The rules are `plan.js`, the same for
// the page and the tests: a click the rules refuse says why and changes nothing, a mark that a newer map makes invalid is shown red with its reason. Changes
// are kept in the page until "Save" (`PUT /api/territory/state`, 409 where the state was saved elsewhere meanwhile: "Undo changes" loads the saved one).
// Every text comes from i18n/<language>.json. The routes are in src/tools/territory/index.js.
import { api, authAnswer, el, h, siteConfig } from '../shell/dom.js';
import { allows } from '../shell/pages.js';
import { loadTexts } from '../shell/i18n.js';
import { errorText as errorTextOf, scanGapLeft as gapLeft, viewAgeBox } from '../shell/map-age.js';
import { createMapUpdate } from '../shell/map-update.js';
import { ALLIANCES, allianceByTag, colorOf, tagKey } from './alliances.js';
import { DAILY_LIMIT, HELD_LIMIT, TILES, tileById } from './grid.js';
import { mismatches, targetsOf } from './targets.js';
import { MAX_STEPS, addStep, candidates, chain, emptyState, evaluate, implement, ownersOf, paint, removeLastStep, setStep, tally, toggle, withDate } from './plan.js';
import { buildExport, exportFileName } from './export.js';
import { changedTiles, ownersAt, replaySteps } from './replay.js';
import { drawMap } from './render.js';
import { countdown, pendingUnlocks } from './unlocks.js';

const PROTECTION_KEY = 'tp_protection'; // localStorage: '0' while the protection timers are switched off (no entry: on)
/** How often the ages are drawn again (ms). */
const REDRAW_MS = 15_000;
/** How soon the map is read again while the one that came lags behind a finished scan (`stale: 'pending'`: the tracker still serves its copy of the old one) or another visitor was reading it (`'busy'`). The Worker asks the tracker for it no more than every 30 seconds, so it costs nothing. */
const RETRY_MS = 10_000;
/** `stepIndex` of the Current tab, and the plan it shows: nothing planned. */
const CURRENT = -1;
const NO_STEP = { take: [], release: [] };
/** How many changes the Recent changes card can show (the route gives more, for the map history). */
const CHANGES_MAX = 50;

// map: the last answer of /api/territory/map (null until loaded or where it failed); loadedAt: when it came (the browser's clock); mapError: what the Worker
// answered when the map could not be loaded; saved / draft: the state as saved and as it is being edited; me: our alliance's tag (`ourAid` is its id); kid: our server;
// showProtection: the checkbox under the map (the protection timers and bubbles; on by default, an off is kept in localStorage); changes: the recorded ownership changes (up to 2000, `changesTruncated` where there are older ones), newest first (the card shows 50, the map history all); replayAt: the map history's step shown (the reset in ms, `null` for Now, the live map); showAllChanges / showAllMismatches: "Show more" is on (else the first 10 show, the mismatches' first 5); canSeePlan: the view password or more (the plan's card shows); isAdmin: the admin password; canEdit: the admin has the editor open ("Edit plan" opens it, "Close editor" and a save close it; the page is then as everybody else sees it, and it is how the page always loads, also for the admin); mode: `plan` or `owners`; paintAid: the alliance (its id) a click gives a tile to in `owners` mode (0 for nobody); selected: the framed
// tile's id; notice: what the last click or save said (`{ text }`); saving: a save is on its way; stepIndex: the step shown (`CURRENT`, -1, for the Current tab); armed: the button (`implement` / `remove`) that was clicked once and waits for the second click; retryTimer: the next read of a map that lags behind a scan (`RETRY_MS`)
const state = {
    lang: 'en',
    map: null,
    loadedAt: 0,
    mapError: null,
    saved: emptyState(),
    draft: emptyState(),
    me: '',
    kid: null,
    canSeePlan: false,
    showProtection: localStorage.getItem(PROTECTION_KEY) !== '0', // on unless it was switched off here
    isAdmin: false,
    canEdit: false,
    mode: 'plan',
    paintAid: 0,
    selected: null,
    changes: [],
    changesTruncated: false,
    replayAt: null,
    showAllChanges: false,
    showAllMismatches: false,
    stepIndex: CURRENT,
    armed: null,
    notice: null,
    saving: false,
    busy: false,
    retryTimer: 0,
};

let t = (key) => key; // set in start(), once the texts are loaded
let mapUpdate; // the update box (shell/map-update.js), made in start()
let replayBar; // the map history's bar (index.html): { box, when, range, prev, next, now, hint }
let exportButton; // the "Export JSON" button (styled as a link) in the map card's top right corner, disabled until the map is loaded

// ---- small pieces -----------------------------------------------------------------------------------------------

/** The text for an error answer of the Worker, in the page's language. */
const errorText = (body) => errorTextOf(t, body);

/** The tracker's own clock now (the map's `serverMs` plus what has passed since it was loaded). */
const serverNow = () => (state.map ? state.map.serverMs + (Date.now() - state.loadedAt) : Date.now());
const scanGapLeft = () => gapLeft(state.map?.scanAt, serverNow());
/**
 * Whether a newer map than the one shown is due, so the update box's wheel keeps turning (it is not the Worker's countdown that says so: that restarts as soon as the next scan
 * has started, long before its map is here): the map shown is older than the kingdom's gap (a scan is made or on its way), or a scan has finished whose map the tracker doesn't serve yet (`stale: 'pending'`).
 * Only the new map, which makes the shown one young again, ends it.
 */
const newerMapDue = () => state.map?.stale === 'pending' || (state.map?.scanAt != null && scanGapLeft() <= 0);

/** Who holds each tile now: the tracker's rows, else the owners set by hand. */
/** The owners with the Royal City's holder, as the tracker's `royal_city` names it: shown on the map and the framed tile only, the plan never sees it (it can't be taken here). */
const royalTile = TILES.find((tile) => tile.kind === 'royal');
const withRoyal = (owners) => (state.map?.royal?.tag ? { ...owners, [royalTile.id]: { aid: state.map.royal.allianceId ?? null, tag: state.map.royal.tag, source: 'api' } } : owners);
/** Our alliance's id: the listed alliance of our tag, else whoever holds that tag on the map (`null` where neither is known). */
const ourAid = () => allianceByTag(state.me)?.id ?? [...(state.map?.tiles ?? []), state.map?.royal].find((row) => row?.allianceId && tagKey(row.tag) === state.me)?.allianceId ?? null;
/** The tag each alliance goes by on the map now, `{ alliance id: tag }` as a Map (the tracker's: an alliance that renamed itself shows its new one on the old changes too). */
const liveTags = () => new Map([...(state.map?.tiles ?? []), ...(state.map?.royal ? [state.map.royal] : [])].filter((row) => row.allianceId && row.tag).map((row) => [row.allianceId, row.tag]));
const baseOwners = () => ownersOf(state.map?.tiles ?? [], state.draft.owners);
/** The tracker's owners now, the Royal City's holder with them (no hand-made owner, no plan): what the map history undoes the changes from. */
const trackerOwners = () => withRoyal(ownersOf(state.map?.tiles ?? [], {}));
/** The map history's steps: the daily resets (ms) since the oldest recorded change; none until the map and the changes are here. */
const replayStepList = () => (state.map ? replaySteps(state.changes, serverNow()) : []);
/** The position of the shown step on the slider: the resets from 0, Now after the last one. */
const replayPosition = (steps) => (state.replayAt === null ? steps.length : steps.indexOf(state.replayAt));
/** The map at the step `state.replayAt`: `{ owners, highlight }`, the tiles that changed hands in the day before it outlined (the first step has no day before it in the record). */
function replayView(steps) {
    const now = trackerOwners();
    const owners = ownersAt(now, state.changes, state.replayAt);
    const before = replayPosition(steps) > 0 ? ownersAt(now, state.changes, steps[replayPosition(steps) - 1]) : owners;
    return { owners, highlight: changedTiles(before, owners) };
}
/** Every step on its foundation (plan.js `chain`). */
/** When each protection on the map ends, `{ id: ms }` (the tracker's `protected_until`): a take on such a tile is only valid in a step whose day ends after it (plan.js). */
const protectionEnds = () => Object.fromEntries((state.map?.tiles ?? []).filter((tile) => tile.protectedUntil).map((tile) => [tile.id, tile.protectedUntil * 1000]));
const currentChain = () => chain(baseOwners(), state.draft.steps, ourAid(), protectionEnds());
const apiIds = () => new Set((state.map?.tiles ?? []).map((tile) => tile.id));
const isDirty = () => JSON.stringify([state.draft.owners, state.draft.steps]) !== JSON.stringify([state.saved.owners, state.saved.steps]);
const stepMarks = (step) => step.take.length + step.release.length;
/** A day "YYYY-MM-DD" in the page's language, local, e.g. "Mon, Dec 28" (`short`: without the weekday). */
const formatDay = (day, short) => {
    const [year, month, date] = day.split('-').map(Number);
    return new Date(year, month - 1, date).toLocaleDateString(state.lang, short ? { day: 'numeric', month: 'short' } : { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
};

/** The time a protection has left as "2d 6h" (days and hours, rounded down; "<1h" in the last hour). */
function timeLeft(ms) {
    const days = Math.floor(ms / 86_400_000);
    const hours = Math.floor((ms % 86_400_000) / 3_600_000);
    if (days > 0) return t('protection.days_hours', { d: days, h: hours });
    return hours > 0 ? t('protection.hours', { h: hours }) : t('protection.soon');
}

/**
 * The protection each tile is under on the map shown, `{ id: "2d 6h" }`, by the map's own clock (the tracker's `protected_until`). Not on a tile an earlier
 * step of the plan has taken or given up: its old protection is of no interest then.
 */
function protectionTexts(owners, released) {
    const out = {};
    for (const tile of state.map?.tiles ?? []) {
        const left = tile.protectedUntil == null ? 0 : tile.protectedUntil * 1000 - serverNow();
        if (left > 0 && owners[tile.id]?.source !== 'step' && released[tile.id] === undefined) out[tile.id] = timeLeft(left);
    }
    return out;
}

/** The tiles that get the yellow star: our alliance's final ones, for the view password and up only (the other alliances' targets are shown nowhere but in the mismatch card). */
const starred = () => (state.canSeePlan ? targetsOf(ourAid()) : new Set());

/** "City Lv.4 · X: 737 · Y: 337 · SOIM · Herb +15%", as the community planner words a tile (`shield`: the time its protection has left). */
function labelOf(tile, owner, shield) {
    const parts = [tile.kind === 'royal' ? t('tile.royal') : `${t(`tile.${tile.kind}`)} ${t('tile.level', { level: tile.level })}`, `X: ${tile.x}`, `Y: ${tile.y}`];
    if (owner) parts.push(owner.tag);
    if (shield) parts.push(t('tile.protected', { time: shield }));
    if (starred().has(tile.id)) parts.push(t('tile.target')); // the target zone is part of the plan
    if (tile.kind === 'city') parts.push(t('tile.buff', { type: t(`buff.${tile.buff.type}`), bonus: tile.buff.bonus }));
    if (tile.kind === 'stronghold') parts.push(t('tile.res', { n: tile.res.toLocaleString(state.lang) }));
    return parts.join(' · ');
}

/** "Stronghold Lv.2 · 887:262" for the plan's list and the changes (the Royal City has no level). */
const shortLabel = (tile) => `${t(`tile.${tile.kind}`)}${tile.kind === 'royal' ? '' : ` ${t('tile.level', { level: tile.level })}`} · ${tile.x}:${tile.y}`;

// ---- drawing ----------------------------------------------------------------------------------------------------

/** The note above the plan: the last notice or the map's error. */
function renderMessage() {
    const node = el('message');
    node.replaceChildren();
    const text = state.mapError ? errorText(state.mapError) : (state.notice?.text ?? '');
    node.append(text);
    node.hidden = !text;
}

/** How old the map is, how much of it the tracker lists, and why the shown map is a kept one. */
function renderAge() {
    const box = el('age');
    box.replaceChildren();
    const { map } = state;
    if (!map) return;
    const now = serverNow();
    box.append(
        viewAgeBox(h, t, map, now, state.loadedAt),
        h('p', { className: 'muted small' }, map.tiles.length === 0 ? t('source.none') : t('source.rows', { n: map.tiles.length, all: TILES.filter((tile) => tile.kind !== 'royal').length })),
    );
}

/** The framed tile's line under the map: its label, who holds it and how, and what the plan says of it. */
function renderCell(shown, released, results, protection, past) {
    const node = el('cell');
    node.replaceChildren();
    const tile = state.selected && tileById(state.selected);
    if (!tile) return void node.append(t('map.select'));
    const owner = shown[tile.id];
    node.append(h('div', {}, labelOf(tile, owner))); // the protection is on the muted line below (the tooltip on the map has its time left in its label)
    if (tile.kind === 'royal') {
        if (!past && state.map?.royal?.allianceName) node.append(h('div', { className: 'muted small' }, state.map.royal.allianceName)); // the holder's name; the tag is in the title
        return;
    }
    const how = { hand: 'tile.by_hand', step: 'tile.from_step' }; // the tracker's holders need no note: it is where holders come from
    const free = released[tile.id] !== undefined ? t('tile.released_in', { n: released[tile.id] + 1 }) : t('tile.free');
    const ends = protection[tile.id] && protectionEnds()[tile.id]; // the end of the protection in the viewer's time, with the time left
    // one muted line: the protection's end, then a holder that is not the tracker's (set by hand, after a step); a tile nobody holds says so (the holder's tag is in the title)
    const details = [owner ? null : free, ends ? t('tile.protected_until', { time: protection[tile.id], when: `${formatMoment(ends)} ${zoneName()}` }) : null, owner && how[owner.source] ? t(how[owner.source], { n: (owner.step ?? 0) + 1 }) : null].filter(Boolean);
    if (details.length > 0) node.append(h('div', { className: 'muted small' }, details.join(' · ')));
    const mark = results.get(`take:${tile.id}`) ?? results.get(`release:${tile.id}`);
    if (mark) node.append(h('div', { className: 'small' }, `${t(`plan.${mark.type}`)}${mark.ok ? '' : ` · ${t(`reason.${mark.reason}`)}`}`));
}

/** The viewer's time zone as the browser names it ("CET", "GMT+1"), for the line under the changes. */
const zoneName = () => new Intl.DateTimeFormat(state.lang, { timeZoneName: 'short' }).formatToParts(new Date()).find((part) => part.type === 'timeZoneName')?.value ?? '';

/** "27 Dec, 10:12" (local), the page's language. */
const formatMoment = (ms) => new Date(ms).toLocaleString(state.lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The unlock timers (`unlocks.js`): a row for each city level (and the Royal City) not unlocked yet, the time left running down to the second; a row goes when its moment is reached, the box when none is left. Public: the unlocks are the kingdom's. */
function renderUnlocks() {
    const pending = pendingUnlocks(serverNow());
    el('unlocks-card').hidden = pending.length === 0;
    if (pending.length === 0) return;
    el('unlocks-title').textContent = t('unlocks.title');
    const zone = zoneName();
    el('unlocks').replaceChildren(
        ...pending.map((unlock) => {
            const { days, time } = countdown(unlock.atMs - serverNow());
            return h(
                'li',
                {},
                h('div', { className: 'left' }, h('div', {}, unlock.kind === 'royal' ? t('tile.royal') : t('unlocks.city', { level: unlock.level })), h('div', { className: 'muted small' }, `${formatMoment(unlock.atMs)} ${zone}`)),
                h('div', { className: 'count' }, days > 0 ? t('unlocks.days_time', { d: days, time }) : time),
            );
        }),
    );
}

const CHANGES_SHOWN = 10; // the changes the card shows until "Show more"
const MISMATCHES_SHOWN = 5; // the mismatch card shows fewer: it is a short to-do list

/** The ownership changes (`changes.js` of the Worker), newest first: who, what and by when; the tooltip has the two scans the change falls between; a click frames the tile, a second one lets go of it. */
function renderChanges() {
    el('changes-title').textContent = t('changes.title');
    el('changes-zone').textContent = t('changes.zone', { zone: zoneName() });
    el('changes-zone').hidden = state.changes.length === 0; // times to explain only where there are some
    const all = state.changes.filter((change) => tileById(change.id)).slice(0, CHANGES_MAX);
    const rows = state.showAllChanges ? all : all.slice(0, CHANGES_SHOWN);
    const more = el('changes-more');
    more.hidden = all.length <= CHANGES_SHOWN;
    more.textContent = state.showAllChanges ? t('changes.fewer') : t('changes.more', { n: all.length - CHANGES_SHOWN });
    more.onclick = () => ((state.showAllChanges = !state.showAllChanges), render());
    const live = liveTags();
    const goesBy = (aid, stored) => (aid && live.get(aid)) || stored; // the tag of the alliance on the map now, else the one stored with the change
    el('changes').replaceChildren(
        ...(rows.length === 0
            ? [h('li', { className: 'muted small' }, t('changes.none'))]
            : rows.map((change) => {
                  const tag = goesBy(change.aid, change.tag);
                  const from = change.from && goesBy(change.fromAid, change.from);
                  return h(
                      'li',
                      {},
                      h(
                          'button',
                          { type: 'button', className: 'change', 'aria-pressed': String(state.selected === change.id), title: t('changes.between', { from: formatMoment(change.since), to: formatMoment(change.at) }), onclick: () => ((state.selected = state.selected === change.id ? null : change.id), render()) },
                          h('div', {}, h('span', { className: `tag change-${change.kind}` }, t(change.kind === 'abandon' ? 'changes.kindAbandon' : 'changes.kindTake')), h('span', { className: 'swatch', style: `background:${colorOf(change.aid, tag)}` }), h('strong', {}, tag), ` · ${shortLabel(tileById(change.id))}`, ...(from ? [' ', h('span', { className: 'change-from', title: t('changes.from', { from }) }, '← ', h('strong', {}, from))] : [])),
                          h('div', { className: 'muted small' }, t('changes.by', { time: formatMoment(change.at) })),
                      ),
                  );
              })),
    );
}

/**
 * The territories a wrong alliance holds (`targets.js` `mismatches`: the final plan gives the tile to another alliance; a tile nobody holds yet is not one), on the map as it is now (the tracker's owners and the hand-made ones,
 * never a step of the plan or a day of the history), for everybody. A row is a change's row: a click frames the tile, a second one lets go of it.
 */
function renderMismatches() {
    const card = el('mismatch-card');
    card.hidden = !state.map;
    if (!state.map) return;
    const all = mismatches(baseOwners()).filter((row) => tileById(row.id));
    const rows = state.showAllMismatches ? all : all.slice(0, MISMATCHES_SHOWN);
    const more = el('mismatch-more');
    more.hidden = all.length <= MISMATCHES_SHOWN;
    more.textContent = state.showAllMismatches ? t('changes.fewer') : t('changes.more', { n: all.length - MISMATCHES_SHOWN }); // the same words as the Recent changes' link
    more.onclick = () => ((state.showAllMismatches = !state.showAllMismatches), render());
    const live = liveTags();
    const goesBy = (aid, stored) => (aid && live.get(aid)) || stored;
    const targetTag = (aid) => goesBy(aid, ALLIANCES.find((one) => one.id === aid)?.tag ?? '');
    el('mismatch-title').replaceChildren(t('mismatch.title'), ' ', h('span', { className: 'mismatch-count' }, t('mismatch.count', { n: all.length }))); // the total, quieter than the title
    el('mismatch-note').textContent = t('mismatch.note');
    el('mismatch').replaceChildren(
        ...(all.length === 0
            ? [h('li', { className: 'muted small' }, t('mismatch.none'))]
            : rows.map((row) => {
                  const tag = goesBy(row.aid, row.tag);
                  const target = targetTag(row.target);
                  return h(
                      'li',
                      {},
                      h(
                          'button',
                          { type: 'button', className: 'change', 'aria-pressed': String(state.selected === row.id), onclick: () => ((state.selected = state.selected === row.id ? null : row.id), render()) },
                          h('div', {}, h('span', { className: 'swatch', style: `background:${colorOf(row.aid, tag)}` }), h('strong', {}, tag), ` · ${shortLabel(tileById(row.id))}`),
                          h('div', { className: 'small to' }, h('span', { className: 'swatch', style: `background:${colorOf(row.target, target)}` }), t('mismatch.to', { target })),
                      ),
                  );
              })),
    );
}

/** The card under the map: how many cities and strongholds each alliance holds on the map as shown (the shown step's owners), the most territories first, in the map's colours. Two columns add what all its territories give per hour, for everybody: the Fire Crystals after the Cities, the Charcoal after the Strongholds. */
function renderAlliances(owners) {
    const box = el('alliances');
    el('alliances-title').textContent = t('alliances.title');
    box.replaceChildren();
    const rows = tally(owners);
    if (rows.length === 0) return void box.append(h('p', { className: 'muted small' }, t('alliances.none')));
    const num = (value) => h('td', { className: 'num' }, typeof value === 'number' ? value.toLocaleString(state.lang) : String(value));
    // [the tally's field, the label's key]
    const columns = [['city', 'cities'], ['crystals', 'crystals'], ['stronghold', 'strongholds'], ['charcoal', 'charcoal'], ['total', 'total']];
    box.append(
        h(
            'table',
            {},
            h('thead', {}, h('tr', {}, h('th', {}, t('alliances.alliance')), ...columns.map(([, label]) => h('th', { className: 'num' }, t(`alliances.${label}`))))),
            h('tbody', {}, ...rows.map((row) => h('tr', {}, h('td', {}, h('span', { className: 'swatch', style: `background:${colorOf(row.aid, row.tag)}` }), row.tag), ...columns.map(([field]) => num(row[field]))))),
        ),
    );
}

function onSelect(tile) {
    state.selected = state.selected === tile.id ? null : tile.id; // a second click on the framed tile lets go of it (and, for the admin, still does what a click does)
    state.notice = null;
    if (state.replayAt !== null) {
        if (state.canEdit) state.notice = { text: t('replay.read_only') }; // the history can only be looked at
    } else if (state.canEdit && tile.kind !== 'royal') {
        if (state.mode === 'owners') {
            if (apiIds().has(tile.id)) state.notice = { text: t('notice.api_owned') };
            else state.draft = paint(state.draft, tile.id, state.paintAid);
        } else if (isCurrent()) {
            state.notice = { text: t('plan.current') };
        } else {
            const link = currentChain()[state.stepIndex];
            const result = toggle(currentStep(), link.owners, ourAid(), tile.id, link.protection);
            if (result.step) changeStep(result.step);
            else state.notice = { text: t(`reason.${result.refused}`) };
        }
    }
    render();
}

const isCurrent = () => state.stepIndex === CURRENT;
const currentStep = () => state.draft.steps[state.stepIndex] ?? NO_STEP;

/** Edits the shown step. The later steps stay: each rests on this one, and what it no longer allows shows as invalid there (plan.js `chain`). */
function changeStep(step) {
    state.draft = setStep(state.draft, state.stepIndex, step);
}

/** A button's first click arms it for 4 seconds (it then asks "Sure?"), the second one does it. */
let armTimer = null;
function arm(kind) {
    clearTimeout(armTimer);
    state.armed = kind;
    armTimer = setTimeout(() => ((state.armed = null), render()), 4000);
    render();
}
function disarm() {
    clearTimeout(armTimer);
    state.armed = null;
}

/** Opens or closes the editor (admin only): closed, the page is the view-only one, with an "Edit plan" button apart from the map. */
function setEditing(on) {
    state.canEdit = state.isAdmin && on;
    state.selected = null;
    state.notice = null;
    disarm();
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
        const chip = (aid, text, color) =>
            h(
                'button',
                { type: 'button', 'aria-pressed': String(state.paintAid === aid), onclick: () => ((state.paintAid = aid), render()) },
                color ? h('span', { className: 'swatch', style: `background:${color}` }) : null,
                text,
            );
        bar.append(
            h(
                'div',
                { className: 'group palette' },
                h('span', { className: 'label' }, t('palette.label')),
                ...ALLIANCES.map((alliance) => chip(alliance.id, alliance.tag, alliance.color)),
                chip(0, t('palette.nobody'), null),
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
            h('button', { type: 'button', disabled: stepMarks(currentStep()) === 0, onclick: clearPlan }, t('actions.clear')),
            h('button', { type: 'button', disabled: dirty || state.saving, onclick: () => setEditing(false) }, t('actions.close')),
            dirty ? h('span', { className: 'dirty' }, t('actions.unsaved')) : null,
        ),
    );
}

/** The step tabs (everybody) and, for the admin with the editor open, adding a step, "Implemented" on step 1 and removing the last step. */
function renderSteps(links) {
    const bar = el('steps');
    bar.replaceChildren();
    const { steps } = state.draft;
    bar.append(h('button', { type: 'button', className: 'tab', 'aria-pressed': String(isCurrent()), onclick: () => selectStep(CURRENT) }, t('steps.current')));
    links.forEach((link, i) => {
        const broken = link.evaluation.actions.some((action) => !action.ok);
        bar.append(
            h(
                'button',
                { type: 'button', className: 'tab', 'aria-pressed': String(i === state.stepIndex), onclick: () => selectStep(i) },
                t('steps.tab', { n: i + 1 }),
                steps[i].date ? h('span', { className: 'when' }, formatDay(steps[i].date, true)) : null,
                broken ? h('span', { className: 'dot', title: t('steps.broken') }) : null,
            ),
        );
    });
    if (!state.canEdit) return;
    if (steps.length < MAX_STEPS) bar.append(h('button', { type: 'button', className: 'tab', title: t('steps.add'), 'aria-label': t('steps.add'), onclick: addNewStep }, '+'));
    bar.append(h('span', { className: 'gap' }));
    if (state.stepIndex === 0 && stepMarks(steps[0]) > 0) {
        const sure = state.armed === 'implement';
        bar.append(
            h(
                'button',
                { type: 'button', className: sure ? 'sure' : '', title: t('steps.implemented_title'), disabled: state.saving, onclick: () => (sure ? runImplemented() : arm('implement')) },
                t(sure ? 'steps.sure' : 'steps.implemented'),
            ),
        );
    }
    if (state.stepIndex === steps.length - 1 && steps.length > 1) {
        const sure = state.armed === 'remove';
        bar.append(h('button', { type: 'button', className: sure ? 'sure' : '', onclick: () => (stepMarks(currentStep()) > 0 && !sure ? arm('remove') : removeStep()) }, t(sure ? 'steps.sure' : 'steps.remove')));
    }
}

/** The day the shown step is planned for: an input for the admin with the editor open, text for everybody else (nothing where there is none). */
function renderStepDate() {
    const box = el('step-date');
    box.replaceChildren();
    box.hidden = true;
    if (isCurrent()) return; // no day on Current
    const { date } = currentStep();
    if (state.canEdit) {
        const input = h('input', { type: 'date', value: date ?? '', onchange: () => setDate(input.value) });
        box.append(h('label', {}, t('steps.date_label'), input));
        if (date) box.append(h('button', { type: 'button', title: t('steps.date_clear'), 'aria-label': t('steps.date_clear'), onclick: () => setDate('') }, '✕'));
    } else if (date) box.append(h('span', { className: 'muted' }, t('steps.date_view', { date: formatDay(date) })));
    box.hidden = box.childElementCount === 0;
}

function setDate(day) {
    state.draft = setStep(state.draft, state.stepIndex, withDate(currentStep(), day));
    render();
}

function selectStep(index) {
    state.stepIndex = index;
    state.notice = null;
    disarm();
    render();
}

function addNewStep() {
    state.draft = addStep(state.draft);
    selectStep(state.draft.steps.length - 1);
}

function removeStep() {
    state.draft = removeLastStep(state.draft);
    selectStep(state.draft.steps.length - 1);
}

/** "Implemented": step 1 is done in the game; its takes and releases go into the hand-made owners, the other steps move down. Saved at once, the editor stays open. */
async function runImplemented() {
    disarm();
    const next = implement(state.draft, baseOwners(), ourAid(), protectionEnds());
    if (await persist(next)) selectStep(state.draft.steps.length - 1);
}

function renderPlan(evaluation) {
    const { actions, held, after, taken } = evaluation;
    const stat = (label, value, full, wide) => h('div', { className: `stat${full ? ' full' : ''}${wide ? ' wide' : ''}` }, h('span', {}, label), h('strong', {}, value));
    const heldText = (kind) => t('stats.held_value', { now: held[kind], after: after[kind], max: HELD_LIMIT[kind] });
    const stats = [stat(t('stats.cities'), heldText('city'), after.city >= HELD_LIMIT.city), stat(t('stats.strongholds'), heldText('stronghold'), after.stronghold >= HELD_LIMIT.stronghold)];
    if (!isCurrent()) stats.push(stat(t('stats.taken'), t('stats.taken_value', { cities: taken.city, citiesMax: DAILY_LIMIT.city, strongholds: taken.stronghold, strongholdsMax: DAILY_LIMIT.stronghold }), false, true));
    el('stats').replaceChildren(...stats);
    const box = el('plan');
    box.replaceChildren();
    if (isCurrent()) {
        box.append(h('p', { className: 'muted' }, t('plan.current')));
        return;
    }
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

/** "Mon, 28 Dec, 03:00" (local), the page's language: the selected step of the map history. */
const formatStep = (ms) => new Date(ms).toLocaleString(state.lang, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The map history's bar: the slider (one position per reset, Now last), its buttons, the selected moment as the headline and the hint. The nodes stay (index.html): only their values move, so a slider being dragged isn't rebuilt under the finger. */
function renderReplay(steps) {
    const { box, when, range, prev, next, now, hint } = replayBar;
    box.hidden = steps.length === 0;
    if (steps.length === 0) return;
    const position = replayPosition(steps);
    range.max = String(steps.length);
    range.value = String(position);
    prev.disabled = position === 0;
    next.disabled = now.disabled = position === steps.length;
    const label = state.replayAt === null ? t('replay.now') : formatStep(state.replayAt);
    box.classList.toggle('past', state.replayAt !== null);
    when.textContent = label; // the selected day, as the headline of the bar
    range.setAttribute('aria-valuetext', label);
    hint.textContent = [t('replay.hint'), state.changesTruncated ? t('replay.truncated') : null].filter(Boolean).join(' ');
    hint.style.visibility = state.replayAt === null ? 'hidden' : 'visible'; // only hidden at Now: the bar keeps its height
}

/** Moves the map history to a position of the slider (the resets from 0; the last position, or beyond, is Now). */
function goToStep(position) {
    const steps = replayStepList();
    state.replayAt = position >= steps.length ? null : steps[Math.max(0, position)];
    state.notice = null;
    render();
}

/** Everything the page shows, from the state. */
function render() {
    document.title = t('header.title');
    el('title').textContent = t('header.title');
    el('map-title').textContent = t('map.title');
    el('plan-title').textContent = t('plan.title');
    el('rules').textContent = t('rules.note');
    el('plan-card').hidden = !state.canSeePlan;
    el('legend').textContent = t('map.legend');
    el('legend').hidden = !state.canSeePlan; // it explains the star of the target zone
    exportButton.disabled = !state.map;
    const steps = replayStepList();
    if (state.replayAt !== null && !steps.includes(state.replayAt)) state.replayAt = null; // that step is gone: back to Now
    const past = state.replayAt === null ? null : replayView(steps);
    const links = currentChain();
    state.stepIndex = Math.min(state.stepIndex, links.length - 1);
    const { owners, released, evaluation, protection: shielded } = isCurrent() ? { owners: baseOwners(), released: {}, evaluation: evaluate(NO_STEP, baseOwners(), ourAid()), protection: {} } : links[state.stepIndex];
    const step = currentStep();
    const results = new Map(evaluation.actions.map((action) => [`${action.type}:${action.id}`, action]));
    const editingPlan = state.canEdit && state.mode === 'plan';
    const protection = state.showProtection && !past ? protectionTexts(owners, released) : {}; // the history is ownership only
    const shown = past ? past.owners : withRoyal(owners);
    el('map').replaceChildren(
        drawMap(
            {
                owners: shown,
                released: past ? {} : released, // the plan is not drawn on the history
                ourAid: ourAid(),
                take: past ? [] : step.take,
                release: past ? [] : step.release,
                results: past ? new Map() : results,
                candidates: editingPlan && !past ? new Set(candidates(step, owners, ourAid(), shielded)) : null,
                highlight: past?.highlight,
                protection,
                target: starred(),
                selected: state.selected,
                label: (tile, owner) => labelOf(tile, owner, protection[tile.id]),
                onSelect,
            },
            { aria: t('map.label'), north: t('map.north') },
        ),
    );
    renderMessage();
    renderAge();
    renderToolbar();
    renderEditBar();
    renderSteps(links);
    renderStepDate();
    renderReplay(steps);
    renderCell(shown, past ? {} : released, past ? new Map() : results, protection, Boolean(past));
    renderAlliances(past ? past.owners : owners);
    renderUnlocks();
    renderMismatches();
    renderChanges();
    renderPlan(evaluation);
    mapUpdate.render();
}

// ---- actions ----------------------------------------------------------------------------------------------------

function removeMark(action) {
    const list = action.type === 'take' ? 'take' : 'release';
    const step = currentStep();
    state.notice = null;
    changeStep({ ...step, [list]: step[list].filter((id) => id !== action.id) });
    render();
}

function clearPlan() {
    state.notice = null;
    changeStep({ ...currentStep(), take: [], release: [] }); // the day stays
    render();
}

/** Loads the saved state; what is being edited is dropped. */
async function loadState() {
    const { status, body } = await api('GET', '/api/territory/state');
    if (status === 200) {
        state.saved = body.state;
        state.draft = structuredClone(body.state);
        state.me = tagKey(body.alliance);
        state.paintAid ||= ourAid() ?? 0;
        state.notice = null;
        state.stepIndex = Math.min(state.stepIndex, body.state.steps.length - 1);
    } else if (status !== 401) state.notice = { text: errorText(body) };
    render();
}

/** Saves a document (409 where it was saved elsewhere meanwhile). True where it was kept; the page then shows what the Worker kept. */
async function persist(doc) {
    state.saving = true;
    render();
    const { status, body } = await api('PUT', '/api/territory/state', { state: doc });
    state.saving = false;
    if (status === 200) {
        state.saved = body.state;
        state.draft = structuredClone(body.state);
        state.notice = null;
    } else state.notice = { text: errorText(body) };
    render();
    return status === 200;
}

async function save() {
    if (!(await persist(state.draft))) return;
    state.canEdit = false; // a saved plan closes the editor
    state.selected = null;
    render();
}

/**
 * Downloads the current situation as a JSON file (`export.js` has the format): the map and the hand-made owners, never a plan step, with the protection
 * times whether or not the timers are drawn. Public, like the map.
 */
function downloadExport() {
    const now = serverNow();
    const text = JSON.stringify(buildExport({ map: state.map, handOwners: state.draft.owners, now }), null, 2);
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const link = h('a', { href: url, download: exportFileName(now, state.map.kid) });
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}

/** Loads the last ownership changes (public, like the map). */
async function loadChanges() {
    const { status, body } = await api('GET', '/api/territory/changes');
    if (status === 200) {
        state.changes = body.changes;
        state.changesTruncated = Boolean(body.truncated);
        render();
    }
}

/**
 * Loads the map. False where a load is running already and nothing was done. A failure keeps the map that was shown (the plan and the hand-made owners
 * still work without one), and says why.
 */
async function loadMap() {
    if (state.busy) return false;
    state.busy = true;
    clearTimeout(state.retryTimer);
    const { status, body } = await api('GET', '/api/territory/map');
    state.busy = false;
    if (status === 200) {
        state.map = body;
        state.loadedAt = Date.now();
        state.mapError = null;
        if (body.stale === 'pending' || body.stale === 'busy') state.retryTimer = setTimeout(loadMap, RETRY_MS);
    } else if (status !== 401) state.mapError = body; // a 401 is the masthead's gate: nothing to say here
    render();
    if (status === 200) {
        mapUpdate.load();
        loadChanges(); // a map read is the moment the changes appear
    }
    return true;
}

async function start() {
    const texts = await loadTexts();
    state.lang = texts.lang;
    t = texts.t;
    document.documentElement.lang = state.lang;
    const [auth, site] = await Promise.all([authAnswer(), siteConfig()]);
    state.isAdmin = auth.body.level === 'admin';
    state.canSeePlan = allows(auth.body.level ?? 'public', 'view');
    state.kid = Number.isInteger(Number(site.server)) && Number(site.server) > 0 ? Number(site.server) : null;
    const showProtection = h('input', { type: 'checkbox', checked: state.showProtection, onchange: () => {
            state.showProtection = showProtection.checked;
            if (state.showProtection) localStorage.removeItem(PROTECTION_KEY);
            else localStorage.setItem(PROTECTION_KEY, '0');
            render();
        } });
    replayBar = Object.fromEntries(['box', 'when', 'range', 'prev', 'next', 'now', 'hint'].map((part) => [part, el(part === 'box' ? 'replay' : `replay-${part}`)]));
    replayBar.range.setAttribute('aria-label', t('replay.title'));
    replayBar.range.oninput = () => goToStep(Number(replayBar.range.value));
    for (const [part, key, arrow] of [['prev', 'replay.prev', '◀'], ['next', 'replay.next', '▶']]) {
        replayBar[part].textContent = arrow;
        replayBar[part].setAttribute('aria-label', t(key));
        replayBar[part].title = t(key);
    }
    replayBar.prev.onclick = () => goToStep(replayPosition(replayStepList()) - 1);
    replayBar.next.onclick = () => goToStep(replayPosition(replayStepList()) + 1);
    replayBar.now.textContent = t('replay.now');
    replayBar.now.onclick = () => goToStep(Infinity);
    exportButton = el('export');
    exportButton.textContent = t('options.export');
    exportButton.onclick = downloadExport;
    el('options').append(h('label', {}, showProtection, t('options.protection')));
    mapUpdate = createMapUpdate({ box: el('update'), t, kid: () => state.kid, freshLeft: scanGapLeft, reload: loadMap, waiting: newerMapDue, follow: true });
    render();
    setInterval(renderUnlocks, 1000); // the unlock timers run down to the second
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
