// The ranking page: loads api/ranking.json, draws the table, and opens a player's details (api/players/<uid>.json) in
// the row below. Every text comes from i18n/<language>.json; the player names are put in as text, never as markup.
import { chartModel, chartSvg, nearestIndex } from './chart.js';
import { ageDays, ageHours, fmt, fmtChange, fmtMoment, fmtPower, isHttpsUrl, referenceSeconds } from './format.js';
import { LANGUAGES, pickLanguage, translate } from './i18n.js';
import { openPlayer, withOpenPlayer } from './url.js';

// ranking: the table of the API; failed: it could not be loaded; players: the details fetched so far, by uid;
// open: the uid whose details are open, or null (it stays open when the language changes)
const state = { lang: 'en', dicts: {}, ranking: null, failed: false, players: new Map(), open: openPlayer(location.search), heroes: {} };

const el = (id) => document.getElementById(id);
const t = (key, vars) => translate(state.dicts, state.lang, key, vars);

/** An element with properties (`aria-*` as attributes) and children (text or nodes; nothing for null / false). */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.includes('-')) node.setAttribute(key, value);
    else node[key] = value;
  }
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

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
  sorted,
  head: t('col.total'),
  title: t('col.total_title'),
  // an amber dot in front of the sum (so the right-aligned numbers stay aligned) where a counted squad is an older reading than
  // the player's newest one
  cell: (row) => (row.total === null ? '—' : h('span', {}, row.outdated ? h('span', { className: 'outdated-dot', title: t('col.outdated') }) : null, fmtPower(row.total))),
  tip: (row) => (row.total === null ? '' : fmt(row.total)),
  none: (row) => row.total === null,
});

const missingIcons = new Set(); // icons whose file isn't there: not asked for again

/** A small icon, `assets/icons/<name>.png`, to go in front of a text; nothing where there is no such file (yet). */
function iconOf(name) {
  if (missingIcons.has(name)) return null;
  const icon = h('img', { className: 'icon', src: `assets/icons/${name}.png`, alt: '' });
  icon.addEventListener('error', () => {
    missingIcons.add(name);
    icon.remove();
  });
  return icon;
}

/**
 * A round avatar: the picture (an `https` link only; lazy, as each is about 40 KB; no referrer, the game's picture server
 * needn't know where it is shown), or an empty circle where there is none or it can't be loaded. `className` sets the size.
 */
function avatarOf(url, className = 'avatar') {
  const blank = () => h('span', { className });
  if (!isHttpsUrl(url)) return blank();
  const picture = h('img', { className, src: url, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
  picture.addEventListener('error', () => picture.replaceWith(blank()));
  return picture;
}

/** The player's avatar and their name. */
function playerCell(row) {
  return h('span', { className: 'player' }, avatarOf(row.avatar), h('span', {}, row.name));
}

const nameColumn = () => ({ cls: 'text name', head: t('col.player'), cell: playerCell });
const rankColumn = () => ({ cls: 'rank', head: t('col.rank'), title: t('col.rank_title'), cell: (row) => row.rank ?? '' });

function memberColumns() {
  const date = state.ranking.compareDate;
  return [
    { cls: 'place', head: t('col.place'), cell: (row) => row.place ?? '—' },
    { cls: 'change', head: t('col.change'), title: date ? t('col.change_title', { date }) : '', cell: changeCell },
    nameColumn(),
    rankColumn(),
    squadColumn(0),
    squadColumn(1),
    squadColumn(2),
    totalColumn(true),
    {
      cls: 'delta',
      head: t('col.might_change'),
      title: date ? t('col.might_change_title', { date }) : '',
      cell: (row) => (row.mightUncertain ? h('span', { className: 'uncertain' }, `~${fmtChange(row.mightChange)}`) : fmtChange(row.mightChange)),
      tip: (row) => (row.mightChange === null ? '' : `${fmt(row.mightChange)}${row.mightUncertain ? ` · ${t('col.might_uncertain')}` : ''}`),
    },
  ];
}

const formerColumns = () => [
  nameColumn(),
  rankColumn(),
  squadColumn(0),
  squadColumn(1),
  squadColumn(2),
  totalColumn(),
  { cls: 'text', head: t('col.last'), cell: (row) => row.lastDate },
];

function openDetail(tr, span) {
  const cell = h('td', { colSpan: span }, h('div', { className: 'detail-box' }));
  tr.after(h('tr', { className: 'detail' }, cell));
  tr.classList.add('open');
  tr.setAttribute('aria-expanded', 'true');
  state.open = tr.dataset.uid;
  loadPlayer(tr.dataset.uid)
    .then((player) => cell.replaceChildren(detailView(player)))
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

/** The header row above the columns' heads: one cell spanning the columns of the group (the top 3 squads and their sum). */
function groupRow(columns) {
  const first = columns.findIndex((column) => column.group);
  if (first < 0) return null;
  const count = columns.filter((column) => column.group).length;
  const after = columns.length - first - count;
  return h(
    'tr',
    { className: 'grouprow' },
    first > 0 ? h('th', { className: 'groupgap', colSpan: first }) : null,
    h('th', { className: 'group', colSpan: count }, t('col.top3')),
    after > 0 ? h('th', { className: 'groupgap', colSpan: after }) : null,
  );
}

function tableOf(columns, rows) {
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
  return h('div', { className: 'scroll' }, h('table', {}, h('thead', {}, groupRow(columns), head), body));
}

// ---- a player's details ----------------------------------------------------------------------------------------

function loadPlayer(uid) {
  if (!state.players.has(uid)) {
    const request = fetch(`api/players/${uid}.json`).then((response) => {
      if (!response.ok) throw new Error(String(response.status));
      return response.json();
    });
    request.catch(() => state.players.delete(uid)); // a failed load is tried again on the next open
    state.players.set(uid, request);
  }
  return state.players.get(uid);
}

/**
 * The crosshair and the tooltip of a chart: the date and every series' value at the nearest day. The charts of one player
 * share a `group` (a Map), and hovering one of them shows the same day in all of them, since they all have the same days.
 */
function addHover(plot, model, format, group) {
  const svg = plot.querySelector('svg');
  const cursor = svg.querySelector('.cursor');
  const tooltip = h('div', { className: 'tooltip', hidden: true });
  plot.append(tooltip);
  const show = (index) => {
    const x = model.xs[index];
    cursor.setAttribute('x1', x);
    cursor.setAttribute('x2', x);
    cursor.removeAttribute('hidden');
    tooltip.replaceChildren(
      h('b', {}, model.dates[index]),
      ...model.series.map((line) =>
        h('div', {}, h('span', {}, line.label), h('span', {}, line.values[index] === null ? '—' : format(line.values[index]))),
      ),
      model.mixed[index] ? h('div', { className: 'mixed-note' }, t('detail.mixed_tip')) : null,
    );
    const percent = (x / model.width) * 100;
    tooltip.style.left = percent > 60 ? 'auto' : `${percent + 2}%`;
    tooltip.style.right = percent > 60 ? `${100 - percent + 2}%` : 'auto';
    tooltip.hidden = false;
  };
  const hide = () => {
    cursor.setAttribute('hidden', '');
    tooltip.hidden = true;
  };
  group.set(plot, { show, hide }); // a chart drawn again (a new width) takes the place of its old self
  svg.addEventListener('pointermove', (event) => {
    const rect = svg.getBoundingClientRect();
    const index = nearestIndex(model, ((event.clientX - rect.left) / rect.width) * model.width);
    if (index >= 0) for (const view of group.values()) view.show(index);
  });
  svg.addEventListener('pointerleave', () => {
    for (const view of group.values()) view.hide();
  });
}

const CHART_HEIGHT = 170; // px
const PLACE_CHART_HEIGHT = 110; // px: one line, often a flat one, needs less

/** A titled chart (with a legend for two or more series); null when there is nothing to draw. */
function chartBox({ title, dates, series, mixed, invert = false, format, tipFormat, group, height = CHART_HEIGHT }) {
  if (!series.some((line) => line.values.some((value) => value !== null))) return null;
  const plot = h('div', { className: 'plot' });
  // drawn at the width the chart has (so the text keeps its size), and again when that changes
  let drawn = 0;
  new ResizeObserver(() => {
    const width = Math.round(plot.clientWidth);
    if (width < 200 || width === drawn) return; // not laid out yet, or nothing new
    drawn = width;
    const model = chartModel({ dates, series, mixed, invert, format, width, height });
    plot.innerHTML = chartSvg(model, title); // numbers, dates and the escaped title only
    addHover(plot, model, tipFormat, group);
  }).observe(plot);
  const legend =
    series.length > 1
      ? h('div', { className: 'legend' }, ...series.map((line, index) => h('span', {}, h('i', { className: `swatch-${index + 1}` }), line.label)))
      : null;
  return h('div', { className: 'chartbox' }, h('h3', {}, title), legend, plot);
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
 * One hero of a squad: the picture `assets/heroes/<id>.png` (a tile with the id where there is none), the level, the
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
    portrait = h('img', { className: 'portrait', src: `assets/heroes/${hero.id}.png`, alt: name, loading: 'lazy', width: 44, height: 44 });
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
 * The head of a player's details: the avatar large, the name, a row of chips (the alliance rank, VIP, the sanctuary level
 * and the highest troop tier, each left out where it isn't known yet, then the link to the player's tracker page), and when they are in the data and under what names.
 */
function profileHeader(player) {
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

function detailView(player) {
  const dates = player.days.map((day) => day.date);
  const mixed = player.days.map((day) => day.mixed);
  const group = new Map(); // the charts' hover views: one crosshair for all of them
  const charts = h(
    'div',
    { className: 'charts' },
    chartBox({
      group,
      mixed,
      title: t('detail.chart_total'),
      dates,
      series: [{ key: 'total', label: t('col.total'), className: 's1', values: player.days.map((day) => day.total) }],
      format: fmtPower,
      tipFormat: fmt,
    }),
    chartBox({
      group,
      mixed,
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
  return h('div', { className: 'detail-box' }, profileHeader(player), squadCards(player), charts, note, daysTable(player));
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

/** The sticky header's height, for the CSS that sticks the table heads right below it (it changes with the font size and on phones). */
function trackHeaderHeight() {
  const header = document.querySelector('header');
  const set = () => document.documentElement.style.setProperty('--header-height', `${header.offsetHeight}px`);
  set();
  if (typeof ResizeObserver === 'function') new ResizeObserver(set).observe(header);
  else window.addEventListener('resize', set);
}

function render() {
  document.documentElement.lang = state.lang;
  const title = state.ranking?.alliance ? t('header.title', { alliance: state.ranking.alliance }) : t('header.title_plain');
  document.title = title;
  el('title').textContent = title;
  document.querySelectorAll('[data-i18n]').forEach((node) => {
    node.textContent = t(node.dataset.i18n);
  });
  el('lang').title = t('header.language');
  el('lang').value = state.lang;

  const ranking = state.ranking;
  const empty = !ranking?.date;
  el('message').textContent = state.failed ? t('msg.load_failed') : t('msg.none');
  el('message').hidden = !empty;
  el('info').hidden = empty;
  el('former').hidden = empty || ranking.former.length === 0;
  el('ranking').replaceChildren();
  if (empty) return;

  const parts = [t('info.data', { date: ranking.fetchedAt ? fmtMoment(ranking.fetchedAt, state.lang) : ranking.date })];
  if (ranking.compareDate) parts.push(t('info.compared', { date: ranking.compareDate }));
  parts.push(t('info.members', { n: ranking.members.length }));
  el('info').replaceChildren(parts.join(' · '), h('span', { className: 'rule' }, t('info.rule')));
  el('ranking').append(tableOf(memberColumns(), ranking.members));
  el('former').replaceChildren(
    h('summary', {}, t('former.title', { n: ranking.former.length })),
    h('p', { className: 'hint' }, t('former.hint', { days: ranking.historyDays })),
    tableOf(formerColumns(), ranking.former),
  );
}

// Changes the language: loads its file (one that cannot be loaded leaves the language in use) and redraws.
async function setLanguage(lang) {
  if (!state.dicts[lang]) {
    try {
      state.dicts[lang] = await (await fetch(`i18n/${lang}.json`)).json();
    } catch {
      return;
    }
  }
  state.lang = lang;
  render();
}

async function start() {
  state.dicts.en = await (await fetch('i18n/en.json')).json(); // English first: the others fall back to it
  const lang = el('lang');
  for (const [code, name] of LANGUAGES) lang.add(new Option(name, code));
  lang.onchange = () => {
    localStorage.setItem('sq_lang', lang.value);
    setLanguage(lang.value);
  };
  try {
    state.heroes = await (await fetch('heroes.json')).json();
  } catch {
    // without the names a hero is "Hero <id>"
  }
  try {
    const response = await fetch('api/ranking.json');
    if (!response.ok) throw new Error(String(response.status));
    state.ranking = await response.json();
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
  trackHeaderHeight();
  await setLanguage(pickLanguage(localStorage.getItem('sq_lang'), navigator.languages || [navigator.language]));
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
