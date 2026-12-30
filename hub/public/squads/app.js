// The ranking page: loads the players' files from /api/squads/data, builds the ranking from them (ranking.js), draws the
// table, and opens a player's details in the row below. Every text comes from i18n/<language>.json; the player names are put
// in as text, never as markup. The language is the masthead's (shell/nav.js). On a phone in portrait the tables have only
// the columns marked `phone`, so that the ranking fits the screen (and a screenshot of it).
import { ageDays, ageHours, fmt, fmtChange, fmtMoment, fmtPower, referenceSeconds } from './format.js';
import { PLACE_CHART_HEIGHT, chartBox } from '../shell/chart-box.js';
import { avatarOf, h } from '../shell/dom.js';
import { loadTexts } from '../shell/i18n.js';
import { BOARDS, playerRanks, rankText } from '../shell/ranks.js';
import { SHOW_WORLD_RANKS } from './config.js';
import { rankingFrom } from './ranking.js';
import { sortRows } from './table.js';
import { openPlayer, withOpenPlayer } from '../shell/url.js';

// ranking: the table; failed: the data could not be loaded; players: every player's details, by uid;
// open: the uid whose details are open, or null (it stays open when the language changes); world: the answer of
// /api/ranks/latest as a promise (null where there is none), the details wait for it; sortBy: what the list is sorted by
// instead of Σ Top 3 (a key of `sortRows`, shown as the fourth column), null by default and not kept between visits
const state = { lang: 'en', ranking: null, failed: false, players: new Map(), open: openPlayer(location.search), heroes: {}, world: Promise.resolve(null), sortBy: null };

const el = (id) => document.getElementById(id);

/** A phone in portrait; style.css has its rules under the same width. */
const PHONE = matchMedia('(max-width: 640px)');
let t = (key) => key; // set in start(), once the texts are loaded

const isStale = (seenAt) =>
  seenAt !== null && seenAt !== undefined && ageDays(seenAt, referenceSeconds(state.ranking)) > state.ranking.staleDays;

// ---- the tables ------------------------------------------------------------------------------------------------

function changeCell(row) {
  const date = state.ranking.compareDate;
  if (row.change === null) return '';
  if (row.change === 'new') return h('span', { className: 'new', title: t('change.new_title', { date }) }, t('change.new'));
  if (row.change === 0) return h('span', { title: t('change.same', { date }) }, '=');
  const up = row.change > 0;
  const n = Math.abs(row.change);
  return h('span', { className: up ? 'up' : 'down', title: t(up ? 'change.up' : 'change.down', { n, date }) }, `${up ? '▲' : '▼'}${n}`);
}

/** The index-th strongest squad of the players (not a squad number): 1st, 2nd, 3rd; the hover names the squad it is. */
function squadColumn(index) {
  const heads = [t('col.nth.first'), t('col.nth.second'), t('col.nth.third')];
  return {
    cls: 'squad',
    group: true,
    head: heads[index],
    title: t('col.squad_title'),
    cell: (row) => (row.squads[index] === null ? '—' : fmtPower(row.squads[index])),
    tip: (row) => (row.squads[index] === null ? '' : t('col.squad_tip', { n: row.squadNumbers[index], might: fmt(row.squads[index]) })),
    none: (row) => row.squads[index] === null,
  };
}

/** The sum of the three strongest squads; `sorted`: the list is in the order of this column. */
const totalColumn = (sorted = false) => ({
  cls: 'total',
  group: true,
  phone: true,
  sorted,
  head: t('col.total'),
  title: t('col.total_title'),
  // an amber dot in front of the sum (so the right-aligned numbers stay aligned) where a counted squad is an older reading than
  // the player's newest one: the sum is then the one of the last day they were all recent, or there is none
  cell: (row) => {
    const dot = row.outdated ? h('span', { className: 'outdated-dot', title: row.heldDate ? t('col.outdated', { date: row.heldDate }) : t('col.outdated_none') }) : null;
    return h('span', {}, dot, row.total === null ? '—' : fmtPower(row.total));
  },
  tip: (row) => (row.total === null ? '' : fmt(row.total)),
  none: (row) => row.total === null,
});

const missingIcons = new Set(); // icons whose file isn't there: not asked for again

/** A small icon, `/assets/icons/<name>.png`, to go in front of a text; where there is no such file (yet) `fallback`, a short text, or nothing. */
function iconOf(name, fallback = null) {
  const stand = () => (fallback === null ? null : h('span', { className: 'icon icon-text' }, fallback));
  if (missingIcons.has(name)) return stand();
  const icon = h('img', { className: 'icon', src: `/assets/icons/${name}.png`, alt: '' });
  icon.addEventListener('error', () => {
    missingIcons.add(name);
    const instead = stand();
    if (instead) icon.replaceWith(instead);
    else icon.remove();
  });
  return icon;
}

/** The player's avatar and their name. */
function playerCell(row) {
  return h('span', { className: 'player' }, avatarOf(row.avatar), h('span', {}, row.name));
}

const nameColumn = () => ({ cls: 'text name', phone: true, head: t('col.player'), cell: playerCell });
// on a phone only the rank itself (R4), without the office an officer holds with it (R4 · Recruiter)
const rankColumn = () => ({ cls: 'rank', phone: true, head: t('col.rank'), title: t('col.rank_title'), cell: (row) => (PHONE.matches ? row.rank?.split(' ')[0] : row.rank) ?? '' });

// what the fourth column shows when the list is sorted by the player's tier, sanctuary level or VIP (the rank has its own column)
const SORT_VALUES = {
  level: (row) => row.level,
  troopTier: (row) => (row.troopTier == null ? null : `T${row.troopTier}`),
  vip: (row) => row.vip,
};

/** The fourth column: the rank, or what the list is sorted by instead of Σ Top 3 (`sorted`: the list is in its order, not so in the former members'). */
function fourthColumn(sorted) {
  const key = state.sortBy;
  if (key === null) return rankColumn();
  if (key === 'rank') return { ...rankColumn(), sorted };
  const value = SORT_VALUES[key];
  return { cls: 'rank', phone: true, sorted, head: t(`col.${key}`), title: t(`col.${key}_title`), cell: (row) => value(row) ?? '—', none: (row) => value(row) == null };
}

function memberColumns() {
  const date = state.ranking.compareDate;
  return [
    { cls: 'place', phone: true, head: t('col.place'), title: t('col.place_title'), cell: (row) => row.place ?? '—' },
    { cls: 'change', phone: true, head: t('col.change'), title: date ? t('col.change_title', { date }) : '', cell: changeCell },
    nameColumn(),
    fourthColumn(true),
    squadColumn(0),
    squadColumn(1),
    squadColumn(2),
    totalColumn(state.sortBy === null),
    {
      cls: 'delta',
      head: t('col.might_change'),
      title: date ? t('col.might_change_title', { date }) : '',
      cell: (row) => fmtChange(row.mightChange),
      tip: (row) => (row.mightChange === null ? '' : fmt(row.mightChange)),
    },
  ];
}

const formerColumns = () => [
  nameColumn(),
  fourthColumn(false),
  squadColumn(0),
  squadColumn(1),
  squadColumn(2),
  totalColumn(),
  { cls: 'text', phone: true, head: t('col.last'), cell: (row) => row.lastDate },
];

function openDetail(tr, span) {
  const cell = h('td', { colSpan: span }, h('div', { className: 'detail-box' }));
  tr.after(h('tr', { className: 'detail' }, cell));
  tr.classList.add('open');
  tr.setAttribute('aria-expanded', 'true');
  state.open = tr.dataset.uid;
  Promise.all([loadPlayer(tr.dataset.uid), state.world])
    .then(([player, world]) => cell.replaceChildren(detailView(player, world)))
    .catch(() => cell.replaceChildren(h('div', { className: 'detail-box' }, t('detail.load_failed'))));
}

function closeDetail(tr) {
  if (tr.nextElementSibling?.classList.contains('detail')) tr.nextElementSibling.remove();
  tr.classList.remove('open');
  tr.setAttribute('aria-expanded', 'false');
  if (state.open === tr.dataset.uid) state.open = null;
}

function rowOf(columns, row) {
  const tr = h('tr', { className: `row${isStale(row.seenAt) ? ' stale' : ''}`, tabIndex: 0, 'aria-expanded': 'false' });
  tr.dataset.uid = String(row.uid);
  for (const column of columns) {
    const text = column.cell(row);
    tr.append(h('td', { className: `${column.cls}${column.none?.(row) ? ' none' : ''}`, title: column.tip?.(row) || undefined }, text));
  }
  const toggle = () => {
    if (tr.classList.contains('open')) {
      closeDetail(tr);
    } else {
      const top = tr.getBoundingClientRect().top;
      document.querySelectorAll('tr.row.open').forEach(closeDetail); // one player at a time
      openDetail(tr, columns.length);
      window.scrollBy(0, tr.getBoundingClientRect().top - top); // closing details above moved this row: keep it where it was
    }
    syncUrl();
  };
  tr.addEventListener('click', toggle);
  tr.addEventListener('keydown', (event) => {
    if (event.target === tr && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      toggle();
    }
  });
  return tr;
}

/** The header row above the columns' heads: one cell spanning the columns of the group (the top 3 squads and their sum); `bar`, a node, goes into the empty cell before it, so it sticks with the row. */
function groupRow(columns, bar) {
  const first = columns.findIndex((column) => column.group);
  const count = columns.filter((column) => column.group).length;
  if (count < 2) return null;
  const after = columns.length - first - count;
  return h(
    'tr',
    { className: 'grouprow' },
    first > 0 ? h('th', { className: 'groupgap', colSpan: first }, bar) : null,
    h('th', { className: 'group', colSpan: count }, t('col.top3')),
    after > 0 ? h('th', { className: 'groupgap', colSpan: after }) : null,
  );
}

function tableOf(all, rows, bar = null) {
  const columns = PHONE.matches ? all.filter((column) => column.phone) : all;
  const head = h(
    'tr',
    {},
    ...columns.map((column) =>
      h(
        'th',
        { className: `${column.cls}${column.sorted ? ' sorted' : ''}`, title: column.title || undefined, 'aria-sort': column.sorted ? 'descending' : undefined },
        column.head,
      ),
    ),
  );
  const body = h('tbody', {}, ...rows.map((row) => rowOf(columns, row)));
  for (const tr of body.querySelectorAll('tr.row')) {
    if (state.open === tr.dataset.uid) openDetail(tr, columns.length);
  }
  return h('div', { className: 'scroll' }, h('table', {}, h('thead', {}, groupRow(columns, bar), head), body));
}

// ---- a player's details ----------------------------------------------------------------------------------------

function loadPlayer(uid) {
  const player = state.players.get(String(uid));
  return player ? Promise.resolve(player) : Promise.reject(new Error(`unknown player ${uid}`));
}

/** How long ago the tracker saw a squad, as the tracker's own page says it: in hours for the first day, then in days. Counted
 *  up to now, not to the fetch: the page may be opened hours after the data was taken. */
function ageText(seenAt) {
  const now = Math.max(Date.now() / 1000, referenceSeconds(state.ranking));
  const hours = ageHours(seenAt, now);
  if (hours < 1) return t('detail.under_hour');
  return hours < 24 ? t('detail.hours_ago', { n: hours }) : t('detail.ago', { n: ageDays(seenAt, now) });
}

/** A hero's name in the language of the page (English where the game lacks it there), else "Hero <id>". */
function heroName(id) {
  const names = state.heroes[id];
  return names?.[state.lang] ?? names?.en ?? t('detail.hero', { id });
}

/**
 * One hero of a squad: the picture `/assets/heroes/<id>.png` (a tile with the id where there is none), the level, the
 * awakening level where there is one, and the stars (the tracker counts five per star: 50 is the ten stars its own page
 * shows). The frame's colour is the hero's quality.
 */
function heroTile(hero) {
  const stars = Math.round(hero.star / 5);
  const name = heroName(hero.id);
  const vars = { name, lv: hero.lv, stars, awaken: hero.awaken };
  const title = hero.awaken > 0 ? t('detail.hero_tip_awakened', vars) : t('detail.hero_tip', vars);
  // until there is a picture the tile says who the hero is: the name, else the id
  const blank = () => h('span', { className: 'portrait blank' }, state.heroes[hero.id] ? name : String(hero.id));
  let portrait = blank();
  if (Number.isInteger(hero.id)) {
    portrait = h('img', { className: 'portrait', src: `/assets/heroes/${hero.id}.png`, alt: name, loading: 'lazy', width: 44, height: 44 });
    portrait.addEventListener('error', () => portrait.replaceWith(blank()));
  }
  return h(
    'div',
    { className: `hero q${hero.q}`, title },
    h('div', { className: 'frame' }, portrait, h('span', { className: 'lv' }, String(hero.lv)), hero.awaken > 0 ? h('span', { className: 'awaken' }, String(hero.awaken)) : null),
    h('span', { className: 'stars' }, `★${stars}`),
  );
}

/** A squad as a card: its number, might, whether it is in the Top 3, its heroes, its maximum soldiers (with the icon of their tier) and last sighting. */
function squadCard(slot, fallbackTier) {
  const tier = slot.troopTier ?? fallbackTier; // an older squad has no tier of its own: the player's highest stands in
  return h(
    'div',
    { className: `squad-card${slot.counted ? '' : ' out'}` },
    h(
      'div',
      { className: 'squad-head' },
      h('span', { className: 'squad-no' }, String(slot.slot)),
      h('strong', {}, t('detail.squad', { n: slot.slot })),
      slot.counted ? h('span', { className: 'pill', title: t('detail.top3_title') }, t('detail.top3')) : null,
      h('span', { className: 'squad-might', title: fmt(slot.power) }, h('small', {}, t('detail.might')), fmtPower(slot.power)),
    ),
    h('div', { className: 'heroes' }, ...slot.heroes.map(heroTile)),
    h(
      'div',
      { className: 'squad-foot' },
      h('span', { title: t('detail.soldiers_title') }, tier == null ? null : iconOf(`soldiers/t${tier}`), `${t('detail.soldiers')} `, h('b', {}, slot.soldier_load === null ? '—' : fmt(slot.soldier_load))),
      h(
        'span',
        { title: slot.outdated ? t('detail.outdated') : t('detail.seen_title'), className: `${isStale(slot.seen_at) ? 'faint' : ''}${slot.outdated ? ' outdated' : ''}`.trim() },
        slot.outdated ? h('span', { className: 'outdated-dot' }) : null,
        `${t('detail.seen')} `,
        slot.seen_at === null ? '—' : ageText(slot.seen_at),
      ),
    ),
  );
}

function squadCards(player) {
  if (player.slots.length === 0) return h('p', { className: 'hint' }, t('detail.no_slots'));
  return h('div', { className: 'squads' }, ...player.slots.map((slot) => squadCard(slot, player.troopTier)));
}

function daysTable(player) {
  const head = h(
    'tr',
    {},
    h('th', { className: 'text' }, ''),
    h('th', {}, t('col.place')),
    h('th', {}, t('col.nth.first')),
    h('th', {}, t('col.nth.second')),
    h('th', {}, t('col.nth.third')),
    h('th', {}, t('col.total')),
  );
  const rows = [...player.days].reverse().map((day) =>
    day.member
      ? h(
          'tr',
          {},
          h('td', { className: 'text' }, day.date),
          h('td', {}, day.place ?? '—'),
          ...day.squads.map((power) => h('td', { title: power === null ? '' : fmt(power) }, fmtPower(power))),
          h('td', { title: day.total === null ? '' : fmt(day.total) }, day.mixed ? h('span', { className: 'outdated-dot', title: t('detail.mixed_tip') }) : null, fmtPower(day.total)),
        )
      : h('tr', {}, h('td', { className: 'text' }, day.date), h('td', { className: 'faint text', colSpan: 5 }, t('detail.away'))),
  );
  return h('details', { className: 'days' }, h('summary', {}, t('detail.days')), h('table', {}, h('thead', {}, head), h('tbody', {}, ...rows)));
}

const TRACKER_PLAYER_URL = 'https://lastasylumtracker.com/player/'; // + the player's id: their page on the tracker

const DEFAULT_CASTLE = 'skins/castle_7'; // the sanctuary's icon for a player whose castle skin isn't known (yet)

/** The chip that opens the player's page on the tracker in a new tab (no referrer: the tracker needn't know where it came from). */
function trackerChip(uid) {
  return h(
    'a',
    { className: 'chip link', href: `${TRACKER_PLAYER_URL}${uid}`, target: '_blank', rel: 'noopener noreferrer', title: t('detail.profile_title') },
    iconOf('tracker'),
    t('detail.profile'),
  );
}

/**
 * The player's place in the world on each board of the server's top 100 they are in, as chips that open the world ranks page;
 * one chip saying so where they are on none. Nothing before the first sweep (or where the ranks could not be loaded).
 */
function worldChips(uid, world) {
  if (!world || !Number.isInteger(uid)) return null;
  const ranks = playerRanks(world, uid);
  const chips = BOARDS.filter((board) => ranks[board]).map((board) => {
    const row = ranks[board];
    const title = t(row.exact ? 'world.chip_title' : 'world.chip_title_lower', { server: row.serverRank });
    return h('a', { className: 'chip link', href: `/ranks/?player=${uid}`, title }, t('world.chip', { board: t(`world.board.${board}`), rank: rankText(row.worldRank, row.exact) }));
  });
  return h('div', { className: 'chips' }, ...(chips.length ? chips : [h('span', { className: 'chip', title: t('world.none_title') }, t('world.none'))]));
}

/**
 * The head of a player's details: the avatar large, the name, a row of chips (the alliance rank, VIP, the sanctuary level
 * and the highest troop tier, each left out where it isn't known yet, then the link to the player's tracker page), and when they are in the data and under what names.
 */
function profileHeader(player, world) {
  const chip = (text, title, icon) => h('span', { className: 'chip', title: title || undefined }, icon ? iconOf(icon) : null, text);
  const chips = [
    player.rank ? chip(player.rank, t('col.rank_title')) : null,
    player.vip != null ? chip(t('detail.vip', { n: player.vip }), undefined, 'vip') : null,
    player.level != null ? chip(t('detail.sanctuary', { n: player.level }), undefined, player.skinId != null ? `skins/skin_${player.skinId}` : DEFAULT_CASTLE) : null,
    player.troopTier != null ? chip(t('detail.troops', { n: player.troopTier }), t('detail.troops_title'), `soldiers/t${player.troopTier}`) : null,
    Number.isInteger(player.uid) ? trackerChip(player.uid) : null,
  ].filter(Boolean);
  return h(
    'div',
    { className: 'profile' },
    avatarOf(player.avatar, 'avatar big'),
    h(
      'div',
      { className: 'profile-text' },
      h('h2', { className: 'profile-name' }, player.name),
      chips.length ? h('div', { className: 'chips' }, ...chips) : null,
      worldChips(player.uid, world),
      h(
        'p',
        { className: 'meta' },
        h('span', {}, t('detail.since', { date: player.firstDate })),
        player.member ? null : h('span', {}, t('detail.left', { date: player.lastDate })),
        player.names.length ? h('span', {}, t('detail.names', { names: player.names.join(', ') })) : null,
      ),
    ),
  );
}

function detailView(player, world) {
  const dates = player.days.map((day) => day.date);
  const mixed = player.days.map((day) => day.mixed);
  const group = new Map(); // the charts' hover views: one crosshair for all of them
  const charts = h(
    'div',
    { className: 'charts' },
    chartBox({
      group,
      mixed,
      mixedNote: t('detail.mixed_tip'),
      title: t('detail.chart_total'),
      dates,
      series: [{ key: 'total', label: t('col.total'), className: 's1', values: player.days.map((day) => day.total) }],
      format: fmtPower,
      tipFormat: fmt,
    }),
    chartBox({
      group,
      mixed,
      mixedNote: t('detail.mixed_tip'),
      title: t('detail.chart_squads'),
      dates,
      series: [t('detail.strongest.first'), t('detail.strongest.second'), t('detail.strongest.third')].map((label, index) => ({
        key: `squad${index + 1}`,
        label,
        className: `s${index + 1}`,
        endLabel: [t('col.nth.first'), t('col.nth.second'), t('col.nth.third')][index],
        values: player.days.map((day) => day.squads[index]),
      })),
      format: fmtPower,
      tipFormat: fmt,
    }),
    chartBox({
      group,
      mixed,
      mixedNote: t('detail.mixed_tip'),
      height: PLACE_CHART_HEIGHT,
      title: t('detail.chart_place'),
      dates,
      invert: true,
      series: [{ key: 'place', label: t('detail.chart_place'), className: 's1', values: player.days.map((day) => day.place) }],
      format: String,
      tipFormat: String,
    }),
  );
  // what is the case now (the squads) first, then how it came to be (the charts, the days)
  const note = mixed.some(Boolean) ? h('p', { className: 'hint' }, t('detail.mixed_hint')) : null;
  return h('div', { className: 'detail-box' }, profileHeader(player, world), squadCards(player), charts, note, daysTable(player));
}

// ---- the page --------------------------------------------------------------------------------------------------

/** Puts the player whose details are open into the address, in place (no new entry in the browser's history). */
function syncUrl() {
  try {
    history.replaceState(null, '', withOpenPlayer(location.href, state.open));
  } catch {
    // an address that can't be changed (a sandboxed frame): the page works the same without it
  }
}

// the sort buttons: Σ Top 3 (the default, a glyph) and the four values to sort by, each a picture (the rank's a letter until its picture is there)
const SORT_OPTIONS = [
  { key: null, glyph: 'Σ' },
  { key: 'rank', icon: 'rank', glyph: 'R' },
  { key: 'level', icon: DEFAULT_CASTLE },
  { key: 'troopTier', icon: 'soldiers/t10' },
  { key: 'vip', icon: 'vip' },
];

/** The single choice of what the list is sorted by; a click on the one that is on goes back to Σ Top 3. */
function sortBar() {
  const buttons = SORT_OPTIONS.map(({ key, icon, glyph }) => {
    const name = t(`sort.${key ?? 'total'}`);
    const on = state.sortBy === key;
    const title = on ? (key === null ? t('sort.current', { name }) : t('sort.off', { name })) : t('sort.on', { name });
    const button = h(
      'button',
      { type: 'button', className: 'sort-button', title, 'aria-label': title, 'aria-pressed': String(on) },
      icon ? iconOf(icon, glyph) : h('span', { className: 'icon icon-text' }, glyph),
    );
    button.dataset.sort = key ?? 'total';
    button.addEventListener('click', () => {
      state.sortBy = on ? null : key;
      render();
      document.querySelector(`.sortbar-group [data-sort="${button.dataset.sort}"]`)?.focus(); // the bar was rebuilt: the keyboard stays on its button
    });
    return button;
  });
  const bar = h('div', { className: 'sortbar-group', 'aria-label': t('sort.group') }, h('span', { className: 'sort-label' }, t('sort.label')), ...buttons);
  bar.setAttribute('role', 'group');
  return bar;
}

function render() {
  document.documentElement.lang = state.lang;
  const title = state.ranking?.alliance ? t('header.title', { alliance: state.ranking.alliance }) : t('header.title_plain');
  document.title = title;
  el('title').textContent = title;
  document.querySelectorAll('[data-i18n]').forEach((node) => {
    node.textContent = t(node.dataset.i18n);
  });

  const ranking = state.ranking;
  const empty = !ranking?.date;
  el('message').textContent = state.failed ? t('msg.load_failed') : t('msg.none');
  el('message').hidden = !empty;
  el('info').hidden = empty;
  el('former').hidden = empty || ranking.former.length === 0;
  el('sortbar').replaceChildren();
  el('ranking').replaceChildren();
  if (empty) return;
  // The sort buttons stick with the table's group row, where the heads stick (not on a phone, whose table has no group row and
  // scrolls sideways): there they stay above the table.
  const bar = sortBar();
  if (PHONE.matches) el('sortbar').append(bar);

  const parts = [t('info.data', { date: ranking.fetchedAt ? fmtMoment(ranking.fetchedAt, state.lang) : ranking.date })];
  if (ranking.compareDate) parts.push(t('info.compared', { date: ranking.compareDate }));
  parts.push(t('info.members', { n: ranking.members.length }));
  el('info').replaceChildren(parts.join(' · '), h('span', { className: 'rule' }, t('info.rule')));
  el('ranking').append(tableOf(memberColumns(), state.sortBy === null ? ranking.members : sortRows(ranking.members, state.sortBy), PHONE.matches ? null : bar));
  el('former').replaceChildren(
    h('summary', {}, t('former.title', { n: ranking.former.length })),
    h('p', { className: 'hint' }, t('former.hint', { days: ranking.historyDays })),
    tableOf(formerColumns(), ranking.former),
  );
}

async function start() {
  const texts = await loadTexts();
  state.lang = texts.lang;
  t = texts.t;
  try {
    state.heroes = await (await fetch('/assets/heroes.json')).json();
  } catch {
    // without the names a hero is "Hero <id>"
  }
  // the world ranks are not needed for the table: the details wait for them, the page does not (none while they are off)
  if (SHOW_WORLD_RANKS) {
    state.world = fetch('/api/ranks/latest')
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
  }
  try {
    const response = await fetch('/api/squads/data');
    if (!response.ok) throw new Error(String(response.status));
    const { ranking, players } = rankingFrom(await response.json());
    state.ranking = ranking;
    state.players = players;
  } catch {
    state.failed = true;
  }
  if (state.ranking) {
    // an address may name a player who is gone (or was never there): they are dropped from it
    const known = new Set([...state.ranking.members, ...state.ranking.former].map((row) => String(row.uid)));
    if (!known.has(state.open)) state.open = null;
    // a player who left is in the folded list: unfold it, so that the details named by the address are in view
    el('former').open = state.ranking.former.some((row) => String(row.uid) === state.open);
    syncUrl();
  }
  render();
  PHONE.addEventListener('change', render); // turned the phone: the other set of columns
  // Scrolled to the open player's row, and again once their details are in: until then the page is too short for the row
  // to reach the top, so the first scroll stops short of it.
  const row = document.querySelector('tr.row.open');
  if (row) {
    row.scrollIntoView({ block: 'start' });
    await loadPlayer(state.open).catch(() => {});
    await new Promise((resolve) => requestAnimationFrame(resolve));
    row.scrollIntoView({ block: 'start' });
  }
}

start();
