// The Arena Compare page: asks for the token, loads the list from /api/list and draws two things from it: where I stand among
// the players (the overview) and, for the player that is open, their teams and Raven against mine. The comparison maths is compare.js (the Worker uses it too); every text comes from i18n/<language>.json;
// player names go in as text, never as markup. The Worker's routes are in src/index.js.
import { HERO_FIELDS, METRICS, metricsOf, standing, teamsAgainst, heroFields } from './compare.js';
import { GEAR_PIECES, avatarSrc, decodeGear, fmt, fmtPower, gearPicture, gearSlotPicture, openPlayerFrom, playerUrl, rarityName, signed, stars } from './format.js';
import { LANGUAGES, pickLanguage, translate } from './i18n.js';

const TOKEN_KEY = 'ac_token';
const LANG_KEY = 'ac_lang';
const POWER_METRICS = new Set(['power', 'ravenPower']); // shown short (189.6M)
// data: the last list of the Worker; sort: the overview's order of the other players; open: the uid of the player in detail
const state = { lang: 'en', dicts: {}, heroes: {}, data: null, sort: { key: 'power', dir: -1 }, open: null, busy: false, cooldownTimer: null };

const el = (id) => document.getElementById(id);
const t = (key, vars) => translate(state.dicts, state.lang, key, vars);

/** An element with properties (`aria-*` and `data-*` as attributes) and children (text or nodes; nothing for null / false). */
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

// ---- the server -------------------------------------------------------------------------------------------------

/** One call of the Worker: `{ status, body }`; a 401 forgets the token and shows the login again; no answer is `status: 0`. */
async function api(method, path, body) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: { Authorization: `Bearer ${localStorage.getItem(TOKEN_KEY) ?? ''}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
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

const errorText = (body) => (body?.error ? t(`error.${body.error}`) : t('error.generic', { error: '?' }));

// ---- small pieces -----------------------------------------------------------------------------------------------

const when = (iso) => new Intl.DateTimeFormat(state.lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

/** The notice above the page, or with `id` 'add-message' the one under the add form. */
function setNotice(text, id = 'message') {
  const node = el(id);
  node.textContent = text;
  node.hidden = !text;
}

/** A hero's name in the page's language (the game's own text from heroes.json), else "Hero <id>". */
const heroName = (id) => state.heroes[id]?.[state.lang] ?? state.heroes[id]?.en ?? t('hero.unknown', { id });

/** A hero's portrait (`assets/heroes/<id>.png`, added by the user) with the name; a tile with the name's first letters where there is no picture. */
function heroLabel(id, extra = null) {
  const name = heroName(id);
  const picture = h('img', { className: 'portrait', src: `assets/heroes/${id}.png`, alt: '', loading: 'lazy' });
  picture.addEventListener('error', () => picture.replaceWith(h('span', { className: 'portrait blank' }, name.slice(0, 2))));
  return h('div', { className: 'hero' }, picture, h('span', {}, name, extra));
}

/** A round avatar (an `https` link only; lazy, no referrer), the tracker's default head where there is none. */
function avatarOf(url) {
  const picture = h('img', { className: 'avatar', src: avatarSrc(url), alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
  picture.addEventListener('error', () => picture.replaceWith(h('span', { className: 'avatar' })));
  return picture;
}

/** The player's name as a link to their page on the tracker (a new tab), plain text without a valid id. */
function nameLink(player) {
  const href = playerUrl(player.uid);
  const name = player.name ?? player.uid;
  const link = href ? h('a', { className: 'name-link', href, target: '_blank', rel: 'noopener noreferrer' }, name) : h('span', {}, name);
  link.addEventListener('click', (event) => event.stopPropagation());
  return link;
}

/** A small line chart of numbers in a row: an inline SVG; nothing to draw for fewer than two points. */
function sparkline(values) {
  const points = values.filter((v) => v !== null && v !== undefined);
  if (points.length < 2) return h('span', { className: 'muted-cell' }, '–');
  const [w, hgt, pad] = [90, 24, 3];
  const min = Math.min(...points);
  const span = Math.max(...points) - min || 1;
  const xy = points.map((v, i) => [pad + (i * (w - 2 * pad)) / (points.length - 1), hgt - pad - ((v - min) / span) * (hgt - 2 * pad)]);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
  svg.setAttribute('class', 'spark');
  const line = document.createElementNS(svg.namespaceURI, 'polyline');
  line.setAttribute('points', xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '));
  const end = document.createElementNS(svg.namespaceURI, 'circle');
  end.setAttribute('cx', xy.at(-1)[0].toFixed(1));
  end.setAttribute('cy', xy.at(-1)[1].toFixed(1));
  end.setAttribute('r', '2');
  svg.append(line, end);
  return svg;
}

/** A metric's value as text: short for powers, apostrophe thousands otherwise, an em dash for none. */
const metricText = (key, value) => (value === null || value === undefined ? '—' : POWER_METRICS.has(key) ? fmtPower(value) : fmt(value));

/** A gear piece's picture (its rarity and slot), the rarity's name as text where there is none; the full name is on the cell. */
function gearIcon(tier, slot) {
  const src = gearPicture(tier, slot);
  if (!src) return h('small', {}, rarityName(tier) ?? `T${tier}`);
  const icon = h('img', { className: 'gear-icon', src, alt: '', loading: 'lazy' });
  icon.addEventListener('error', () => icon.replaceWith(h('small', {}, rarityName(tier))));
  return icon;
}

/** 'UR Armor, Lv. 42' for a gear score and slot: the hover text of a gear cell. */
function gearLabel(score, slot) {
  const { tier, lv } = decodeGear(score);
  return t('gear.label', { rarity: rarityName(tier) ?? `T${tier}`, piece: t(`gear.${GEAR_PIECES[slot - 1]}`), lv });
}

/** A hero field's value as a cell's content: stars in whole stars, gear as its picture and level, powers short. */
function fieldContent(field, value) {
  if (value === null || value === undefined) return '—';
  if (field === 'star') return stars(value);
  if (field === 'power') return fmtPower(value);
  if (field.startsWith('g')) {
    const { tier, lv } = decodeGear(value);
    return [gearIcon(tier, Number(field.slice(1))), String(lv)];
  }
  return String(value);
}

/** The label of a hero field's column: Lv., Stars, Awak., Power, S1 to S5, and the four gear slots as pictures (the name on hover). */
function fieldHead(field) {
  const slot = field.slice(1);
  if (/^s\d$/.test(field)) return h('th', { title: t('field.skill', { n: slot }) }, t('field.s', { n: slot }));
  if (/^g\d$/.test(field)) {
    const name = t(`gear.${GEAR_PIECES[slot - 1]}`);
    const picture = h('img', { className: 'gear-icon', src: gearSlotPicture(Number(slot)), alt: name });
    picture.addEventListener('error', () => picture.replaceWith(name));
    return h('th', { title: name }, picture);
  }
  return h('th', {}, t(`field.${field}`));
}

const playerSnap = (player) => player?.latest?.snap ?? null;
const hasTeams = (snap) => Boolean(snap && snap.teams.some((team) => team.heroes.length));

// ---- the overview ------------------------------------------------------------------------------------------------

/** The others' rows in the chosen order: a missing value last, ties by name. */
function sortedOthers(rows) {
  const { key, dir } = state.sort;
  return rows
    .filter((row) => !row.player.isMe)
    .sort((a, b) => {
      const [x, y] = [a.m[key], b.m[key]];
      if (x === null && y === null) return String(a.player.name).localeCompare(String(b.player.name));
      if (x === null) return 1;
      if (y === null) return -1;
      return x === y ? String(a.player.name).localeCompare(String(b.player.name)) : (x - y) * dir;
    });
}

function setSort(key) {
  state.sort = state.sort.key === key ? { key, dir: -state.sort.dir } : { key, dir: -1 };
  renderOverview();
}

function toggleOpen(uid) {
  state.open = state.open === uid ? null : uid;
  history.replaceState(null, '', state.open ? `?player=${state.open}` : location.pathname);
  renderOverview();
  renderDetail();
}

/** What is wrong with a player's data, as a line under the name: none for a good one. */
function statusNote(player) {
  if (!player.latest) return h('small', { className: 'warn-cell' }, t('overview.no_data'));
  if (player.failed_at) return h('small', { className: 'warn-cell', title: t('overview.failed') }, t('overview.failed'));
  if (!hasTeams(player.latest.snap)) return h('small', { className: 'muted-cell' }, t('overview.no_teams'));
  return null;
}

/** A number cell with the change over the week beneath it (hover: also the change over a day). */
function metricCell(row, key) {
  const { player, m } = row;
  const week = player.change7?.[key];
  const day = player.change1?.[key];
  const text = (n) => (n === null || n === undefined ? '–' : signed(n, POWER_METRICS.has(key)));
  const delta = week ? h('span', { className: `delta ${week > 0 ? 'up' : 'down'}` }, signed(week, POWER_METRICS.has(key))) : null;
  return h('td', { title: [t('overview.since_day', { n: text(day) }), t('overview.since_week', { n: text(week) })].join('\n') }, metricText(key, m[key]), delta);
}

function playerRow(row) {
  const { player } = row;
  const tr = h('tr', { className: `player${player.isMe ? ' me' : ''}${state.open === player.uid ? ' open' : ''}` });
  const who = h(
    'div',
    { className: 'who' },
    avatarOf(player.avatar_url),
    h('div', {}, h('div', { className: 'name', title: player.latest ? t('overview.day', { day: player.latest.day }) : '' }, player.isMe ? `${t('overview.me')} · ` : null, nameLink(player), player.tag ? h('span', { className: 'tag' }, ` [${player.tag}]`) : null), statusNote(player)),
  );
  tr.append(h('td', {}, who), ...METRICS.map((key) => metricCell(row, key)), h('td', {}, sparkline(player.trend.map((day) => day.power))));
  if (!player.isMe) tr.addEventListener('click', () => toggleOpen(player.uid));
  return tr;
}

function renderOverview() {
  const rows = state.data.players.map((player) => ({ player, m: metricsOf(playerSnap(player)) }));
  const me = rows.find((row) => row.player.isMe);
  const others = sortedOthers(rows);
  const head = h(
    'tr',
    {},
    h('th', {}, t('overview.player')),
    ...METRICS.map((key) =>
      h('th', { className: `sortable${state.sort.key === key ? ' sorted' : ''}`, title: t(`tip.${key}`), onclick: () => setSort(key) }, t(`col.${key}`), state.sort.key === key ? (state.sort.dir < 0 ? ' ▼' : ' ▲') : null),
    ),
    h('th', {}, t('col.trend')),
  );
  const body = [...(me ? [playerRow(me)] : []), ...others.map(playerRow)];
  const foot = [];
  if (me) {
    const place = standing(me.m, others.map((row) => row.m));
    const line = (label, className, cell) => h('tr', { className: 'foot' }, h('td', {}, label), ...METRICS.map((key) => h('td', { className: className(key) }, cell(place[key], key))), h('td', {}));
    foot.push(
      line(t('overview.rank'), () => 'mine-rank', (p) => (p.rank === null ? '—' : t('overview.rank_value', { rank: p.rank, of: p.of }))),
      line(t('overview.best'), () => '', (p, key) => metricText(key, p.best)),
      line(t('overview.median'), () => '', (p, key) => metricText(key, p.median === null ? null : Math.round(p.median))),
    );
  }
  el('overview').replaceChildren(
    h('h2', {}, t('overview.title')),
    h('div', { className: 'scroll' }, h('table', {}, h('thead', {}, head), h('tbody', {}, ...body, ...foot))),
    h('p', { className: 'muted hint' }, t('overview.hint')),
  );
  el('empty').hidden = state.data.players.some((player) => player.latest);
  el('empty').textContent = t('empty');
}

// ---- one player against me ---------------------------------------------------------------------------------------

/**
 * Their value with my difference to it in brackets, from my side: mine minus theirs, green and positive where I am ahead, red and
 * negative where I am behind (they have 60, I have 20: `60 (−40)`).
 */
function versus(field, theirs, mine) {
  const isGear = field.startsWith('g');
  const slot = Number(field.slice(1));
  const hover = isGear && theirs !== null ? [gearLabel(theirs, slot), mine === null || mine === undefined ? null : gearLabel(mine, slot)].filter(Boolean).join('  |  ') : '';
  const cell = h('td', { className: isGear ? 'gear-cell' : '', title: hover }, ...[].concat(fieldContent(field, theirs)));
  if (theirs === null || mine === null || mine === undefined || theirs === mine) return cell;
  let text;
  if (isGear) {
    const [a, b] = [decodeGear(theirs), decodeGear(mine)];
    text = a.tier !== b.tier ? `${signed(b.tier - a.tier)} ${t('detail.rarity')}` : signed(b.lv - a.lv);
  } else if (field === 'star') text = `${mine > theirs ? '+' : '−'}${stars(Math.abs(mine - theirs))}`;
  else text = signed(mine - theirs, field === 'power');
  cell.append(h('span', { className: `diff ${mine > theirs ? 'above' : 'below'}` }, `(${text})`));
  return cell;
}

function teamTable(team, index) {
  const rows = team.map(({ hero, mine }) => {
    const theirs = heroFields(hero);
    const mineFields = mine ? heroFields(mine) : null;
    return h('tr', {}, h('td', {}, heroLabel(hero.id, mine ? null : h('small', { className: 'muted-cell' }, t('detail.not_mine')))), ...HERO_FIELDS.map((field) => versus(field, theirs[field], mineFields ? mineFields[field] : null)));
  });
  return [
    h('h3', {}, t('detail.team', { n: index + 1 })),
    h('div', { className: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, ''), ...HERO_FIELDS.map(fieldHead))), h('tbody', {}, ...rows))),
  ];
}

/** A Raven piece: the level in a frame of its quality, the progress to the next level beneath. */
function pieceCell(piece) {
  if (!piece) return h('td', {}, '—');
  return h('td', { title: piece.exp !== undefined ? t('raven.progress', { n: piece.exp }) : '' }, h('span', { className: `q q${piece.q}` }, String(piece.lv)), piece.exp !== undefined ? h('span', { className: 'q-note' }, `${piece.exp}%`) : null);
}

function ravenTable(me, them) {
  const [a, b] = [playerSnap(me)?.raven ?? null, playerSnap(them)?.raven ?? null];
  if (!a && !b) return [h('h3', {}, t('detail.raven')), h('p', { className: 'muted' }, t('detail.no_raven'))];
  const names = state.data.names;
  const diffCell = (x, y, short = false) => {
    if (x === undefined || y === undefined || x === y) return h('td', {}, '');
    return h('td', { className: y > x ? 'above' : 'below' }, signed(y - x, short));
  };
  const plain = (label, key, format = (v) => fmt(v), short = false) =>
    h('tr', {}, h('td', {}, label), h('td', {}, a ? format(a[key]) : '—'), h('td', {}, b ? format(b[key]) : '—'), diffCell(b?.[key], a?.[key], short));
  const pieces = (list, count, label, nameOf) =>
    Array.from({ length: count }, (_, i) => {
      const [mine, theirs] = [a?.[list][i], b?.[list][i]];
      const diff = theirs && mine ? (theirs.lv !== mine.lv ? mine.lv - theirs.lv : mine.q - theirs.q) : undefined;
      return h('tr', {}, h('td', {}, nameOf(i) ?? t(label, { n: i + 1 })), pieceCell(mine), pieceCell(theirs), diff === undefined || diff === 0 ? h('td', {}, '') : h('td', { className: diff > 0 ? 'above' : 'below' }, signed(diff)));
    });
  const rows = [
    plain(t('raven.level'), 'lv'),
    plain(t('raven.stars'), 'stars'),
    plain(t('raven.power'), 'power', fmtPower, true),
    plain(t('raven.skill_power'), 'skillPower', fmtPower, true),
    plain(t('raven.skill_pct'), 'skillPct', (v) => `${v.toFixed(1)}%`),
    h('tr', { className: 'group' }, h('td', { colSpan: 4 }, t('raven.gear'))),
    ...pieces('gear', 6, 'raven.piece', (i) => names?.gear?.[i]),
    h('tr', { className: 'group' }, h('td', { colSpan: 4 }, t('raven.sets'))),
    ...pieces('sets', 2, 'raven.set', (i) => names?.sets?.[i]),
  ];
  return [
    h('h3', {}, t('detail.raven')),
    h('div', { className: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, t('detail.mine')), h('th', {}, t('detail.theirs')), h('th', {}, t('detail.diff')))), h('tbody', {}, ...rows))),
  ];
}

/** Remove: the first click asks again for a few seconds, the second one removes. */
function removeButton(player) {
  const button = h('button', { type: 'button', className: 'remove' }, t('detail.remove'));
  let timer = null;
  button.addEventListener('click', async () => {
    if (!timer) {
      button.textContent = t('detail.remove_confirm');
      button.classList.add('sure');
      timer = setTimeout(() => {
        timer = null;
        button.textContent = t('detail.remove');
        button.classList.remove('sure');
      }, 4000);
      return;
    }
    clearTimeout(timer);
    button.disabled = true;
    const { status, body } = await api('DELETE', `/api/players/${player.uid}`);
    if (status === 200) {
      state.open = null;
      history.replaceState(null, '', location.pathname);
      accept(body);
    } else {
      setNotice(errorText(body));
      await load();
    }
  });
  return button;
}

function renderDetail() {
  const them = state.data.players.find((player) => player.uid === state.open && !player.isMe);
  if (!them) {
    el('detail').replaceChildren();
    return;
  }
  const me = state.data.players.find((player) => player.isMe);
  const teams = teamsAgainst(playerSnap(them), playerSnap(me));
  const shown = teams.filter((team) => team.length);
  const close = h('button', { type: 'button' }, t('detail.close'));
  close.addEventListener('click', () => toggleOpen(them.uid));
  el('detail').replaceChildren(
    h('div', { className: 'detail-head' }, avatarOf(them.avatar_url), h('h2', {}, t('detail.title', { name: them.name ?? them.uid })), h('span', { className: 'spacer' }), removeButton(them), close),
    ...(shown.length ? shown.flatMap((team) => teamTable(team, teams.indexOf(team))) : [h('p', { className: 'muted' }, t('detail.no_teams'))]),
    h('p', { className: 'muted hint' }, t('detail.hint')),
    ...ravenTable(me, them),
  );
}

// ---- the page ---------------------------------------------------------------------------------------------------

/** The refresh button and the time of the last refresh; the button waits until the Worker's cooldown is over. */
function renderToolbar() {
  const { refreshedAt, nextRefreshAllowedAt } = state.data;
  const button = el('refresh');
  const waitMs = nextRefreshAllowedAt ? new Date(nextRefreshAllowedAt).getTime() - Date.now() : 0;
  button.textContent = state.busy ? t('toolbar.refreshing') : t('toolbar.refresh');
  button.disabled = state.busy || waitMs > 0;
  button.title = waitMs > 0 ? t('toolbar.refresh_wait', { time: when(nextRefreshAllowedAt) }) : '';
  el('refreshed').textContent = refreshedAt ? t('toolbar.refreshed', { time: when(refreshedAt) }) : t('toolbar.never');
  clearTimeout(state.cooldownTimer);
  if (waitMs > 0 && !state.busy) state.cooldownTimer = setTimeout(renderToolbar, waitMs + 100);
}

function render() {
  document.title = t('header.title');
  el('title').textContent = t('header.title');
  el('lang').title = t('header.language');
  el('login-label').textContent = t('login.label');
  el('login-submit').textContent = t('login.submit');
  el('query').placeholder = t('add.placeholder');
  el('add-submit').textContent = t('add.submit');
  if (!state.data) return;
  el('add-hint').textContent = t('add.hint', { n: state.data.maxPlayers });
  renderToolbar();
  renderOverview();
  renderDetail();
}

/** Takes a list the Worker sent in and draws it. */
function accept(data) {
  state.data = data;
  render();
}

async function load() {
  const { status, body } = await api('GET', '/api/list');
  if (status === 200) accept(body);
  else if (status !== 401) setNotice(errorText(body));
}

function showLogin(failed) {
  el('app').hidden = true;
  el('login').hidden = false;
  const message = el('login-message');
  message.hidden = !failed;
  message.textContent = failed ? t('login.wrong') : '';
}

function showApp() {
  el('login').hidden = true;
  el('app').hidden = false;
}

async function refresh() {
  state.busy = true;
  setNotice('');
  if (state.data) renderToolbar();
  const { status, body } = await api('POST', '/api/refresh');
  state.busy = false;
  if (status === 200 || status === 429) accept(body);
  else {
    setNotice(errorText(body));
    renderToolbar();
  }
}

async function add(event) {
  event.preventDefault();
  const query = el('query').value.trim();
  if (!query) return;
  const button = el('add-submit');
  button.disabled = true;
  setNotice('', 'add-message');
  const { status, body } = await api('POST', '/api/players', { query });
  button.disabled = false;
  if (status === 200) {
    el('query').value = '';
    accept(body);
  } else if (status !== 401) setNotice(errorText(body), 'add-message');
}

async function login(event) {
  event.preventDefault();
  localStorage.setItem(TOKEN_KEY, el('token').value);
  el('token').value = '';
  const { status, body } = await api('GET', '/api/list');
  if (status === 200) {
    showApp();
    accept(body);
  } else if (status !== 401) {
    localStorage.removeItem(TOKEN_KEY);
    showLogin(false);
    setNotice(errorText(body));
  } else {
    showLogin(true);
  }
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
  state.heroes = await fetch('heroes.json').then((response) => response.json()).catch(() => ({}));
  state.open = openPlayerFrom(location.search);
  const lang = el('lang');
  for (const [code, name] of LANGUAGES) lang.add(new Option(name, code));
  lang.onchange = () => {
    localStorage.setItem(LANG_KEY, lang.value);
    setLanguage(lang.value);
  };
  el('login').addEventListener('submit', login);
  el('add').addEventListener('submit', add);
  el('refresh').addEventListener('click', refresh);
  const preferred = pickLanguage(localStorage.getItem(LANG_KEY), navigator.languages || [navigator.language]);
  lang.value = preferred;
  await setLanguage(preferred);
  if (localStorage.getItem(TOKEN_KEY)) {
    showApp();
    await load();
  } else showLogin(false);
}

start();
