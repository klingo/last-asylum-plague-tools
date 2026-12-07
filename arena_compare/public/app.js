// The Arena Compare page: asks for the token, loads the list from /api/list and draws two things from it: where I stand among
// the players (the overview) and, for the player that is open, their teams and Raven against mine. The comparison maths is compare.js (the Worker uses it too); every text comes from i18n/<language>.json;
// player names go in as text, never as markup. The Worker's routes are in src/index.js.
import { METRICS, heroFields, heroPairs, metricsOf, standing } from './compare.js';
import { GEAR_PIECES, avatarSrc, decodeGear, fmt, fmtPower, gearPicture, gearSlotPicture, openPlayerFrom, playerUrl, rarityName, signed, stars } from './format.js';
import { LANGUAGES, pickLanguage, translate } from './i18n.js';

const TOKEN_KEY = 'ac_token';
const LANG_KEY = 'ac_lang';
const POWER_METRICS = new Set(['power', 'ravenPower']); // shown short (189.6M)
// data: the last list of the Worker; sort: the overview's order of the other players; open: the uid of the player in detail
const state = { lang: 'en', dicts: {}, heroes: {}, skills: {}, data: null, sort: { key: 'power', dir: -1 }, open: null, chosen: null, busy: false, cooldownTimer: null };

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
function heroLabel(id) {
  const name = heroName(id);
  const picture = h('img', { className: 'portrait', src: `assets/heroes/${id}.png`, alt: '', loading: 'lazy' });
  picture.addEventListener('error', () => picture.replaceWith(h('span', { className: 'portrait blank' }, name.slice(0, 2))));
  return h('div', { className: 'hero' }, picture, h('span', {}, name));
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

/** A value of a hero card as a cell's content: stars in whole stars, gear as its picture and level, any other as its number, an em dash for none. */
function fieldContent(field, value) {
  if (value === null || value === undefined) return '—';
  if (field === 'star') return `${stars(value)}★`;
  if (field.startsWith('g')) {
    const { tier, lv } = decodeGear(value);
    return [gearIcon(tier, Number(field.slice(1))), String(lv)];
  }
  return String(value);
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

/** The player in comparison: the one clicked (or named in the address), else the strongest other player; null with no other player. */
function selectedPlayer() {
  const others = state.data.players.filter((player) => !player.isMe);
  const power = (player) => metricsOf(playerSnap(player)).power ?? -1;
  return others.find((player) => player.uid === state.open) ?? [...others].sort((a, b) => power(b) - power(a))[0] ?? null;
}

/** Compares with another player: the table's highlight, the hero cards and the Raven follow; the address keeps the choice. */
function selectPlayer(uid) {
  if (state.chosen === uid) return;
  state.open = uid;
  history.replaceState(null, '', `?player=${uid}`);
  state.chosen = uid;
  renderOverview();
  renderCards();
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
  const tr = h('tr', { className: `player${player.isMe ? ' me' : ''}${state.chosen === player.uid ? ' open' : ''}` });
  const who = h(
    'div',
    { className: 'who' },
    avatarOf(player.avatar_url),
    h('div', {}, h('div', { className: 'name', title: player.latest ? t('overview.day', { day: player.latest.day }) : '' }, player.isMe ? `${t('overview.me')} · ` : null, nameLink(player), player.tag ? h('span', { className: 'tag' }, ` [${player.tag}]`) : null), statusNote(player)),
  );
  tr.append(h('td', {}, who), ...METRICS.map((key) => metricCell(row, key)), h('td', {}, sparkline(player.trend.map((day) => day.power))));
  if (!player.isMe) tr.addEventListener('click', () => selectPlayer(player.uid));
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

// ---- my heroes against one player -------------------------------------------------------------------------------

// The highest level seen of each stat: a full bar (a bar is the level against these, whatever the rarity of a piece). Stars are in fifths.
const SCALES = { star: 50, awaken: 40, skill: 40, gear: 60 };
const scaleOf = (field) => SCALES[field] ?? (field.startsWith('g') ? SCALES.gear : SCALES.skill);

// The names of the game's five skill slots (texts skill.<name>): Auto Attack, Ultimate, Active, Passive and Tenacity.
const SKILL_SLOTS = ['auto', 'ultimate', 'active', 'passive', 'tenacity'];

/**
 * The label of a stat row: "Stars", "Awakening", a skill (its picture and name where the game's tables give them for this hero, else the
 * slot's generic name: "Active Skill"; the hover has both), or a gear slot's picture and name.
 */
function statLabel(field, heroId) {
  const slot = Number(field.slice(1));
  if (field === 'star') return h('span', { className: 'cmp-label' }, t('field.star'));
  if (field === 'awaken') return h('span', { className: 'cmp-label' }, t('field.awaken'));
  if (field.startsWith('s')) {
    const kind = t(`skill.${SKILL_SLOTS[slot - 1]}`);
    const known = state.skills[heroId]?.[slot];
    const name = known ? (known.name[state.lang] ?? known.name.en) : null;
    const icon = slot === 5 ? 'tenacity' : known?.icon;
    const picture = icon && /^[a-z0-9_]+$/.test(icon) ? h('img', { className: 'skill-icon', src: `assets/skills/${icon}.png`, alt: '', loading: 'lazy' }) : null;
    picture?.addEventListener('error', () => picture.remove());
    return h('span', { className: 'cmp-label', title: name && name !== kind ? `${kind}: ${name}` : kind }, picture, name ?? kind);
  }
  const picture = h('img', { className: 'gear-icon', src: gearSlotPicture(slot), alt: '' });
  picture.addEventListener('error', () => picture.remove());
  return h('span', { className: 'cmp-label', title: t(`gear.${GEAR_PIECES[slot - 1]}`) }, picture, t(`gear.${GEAR_PIECES[slot - 1]}`));
}

/** The number a value stands for on a bar: a gear score's level, any other as it is. */
const levelOf = (field, value) => (value === null || value === undefined ? 0 : field.startsWith('g') ? decodeGear(value).lv : value);

/** My difference as text: the levels, or the rarity steps where a gear piece's rarity differs. */
function diffText(field, mine, theirs) {
  if (field === 'star') return `${mine > theirs ? '+' : '−'}${stars(Math.abs(mine - theirs))}★`;
  if (!field.startsWith('g')) return signed(mine - theirs);
  const [a, b] = [decodeGear(mine ?? 0), decodeGear(theirs)];
  return a.tier !== b.tier ? `${signed(a.tier - b.tier)} ${t('detail.rarity')}` : signed(a.lv - b.lv);
}

/**
 * One row of a card: their value and bar on the left, my difference in the middle, my bar and value on the right. A side is
 * `{ amount, nodes, title }`: the number its bar shows (against `scale`, a full bar), what its value cell holds and its hover text;
 * `theirs` is null where they have nothing (their side stays empty). `lead` is mine minus theirs on whatever the row compares (null: nothing
 * to compare), `diff` the text of that difference. My bar is green where I am ahead and red where I am behind.
 */
function barRow(label, mine, theirs, scale, lead, diff) {
  const verdict = lead === null ? '' : lead === 0 ? 'level' : lead > 0 ? 'ahead' : 'behind';
  const bar = (side, amount) => {
    const node = h('i', { className: `cmp-bar ${side}${side === 'me' && verdict ? ` ${verdict}` : ''}` });
    node.style.width = `${Math.min(100, Math.round((amount / scale) * 100))}%`;
    return node;
  };
  const value = (side, v) => h('span', { className: `cmp-value ${side}`, title: v.title ?? '' }, ...v.nodes);
  return h(
    'div',
    { className: 'cmp-row' },
    label,
    theirs ? value('them', theirs) : h('span', {}),
    h('span', { className: 'cmp-track them' }, theirs ? bar('them', theirs.amount) : null),
    h('span', { className: `cmp-diff ${verdict === 'level' ? '' : verdict}` }, verdict === '' || verdict === 'level' ? '' : diff),
    h('span', { className: 'cmp-track' }, bar('me', mine.amount)),
    value('me', mine),
  );
}

/** One stat of a hero card (the stars, the awakening, a skill or a gear piece of a hero). */
function compareRow(field, mine, theirs, hasTheirs, heroId) {
  const slot = Number(field.slice(1));
  const side = (v) => ({ amount: levelOf(field, v), nodes: [].concat(fieldContent(field, v)), title: field.startsWith('g') && v !== null && v !== undefined ? gearLabel(v, slot) : '' });
  const lead = hasTheirs && theirs !== null ? (mine ?? 0) - theirs : null;
  return barRow(statLabel(field, heroId), side(mine), hasTheirs ? side(theirs) : null, scaleOf(field), lead, lead === null ? '' : diffText(field, mine, theirs));
}

/** The small line of a hero's own power above the bars. */
const heroSummary = (hero) => fmtPower(hero.power);

/** One of my heroes against the same hero of the other player (their side on the left, mine on the right; a dimmed card with only my side where they don't have it). */
function heroCard({ hero, theirs }, themName) {
  const mine = heroFields(hero);
  const other = theirs ? heroFields(theirs) : null;
  // awakening is 0 on most heroes and the fifth skill is level 1 on every hero seen: each is only shown where it differs from that
  const fields = ['star', 'awaken', 's1', 's2', 's3', 's4', 's5', 'g1', 'g2', 'g3', 'g4'].filter(
    (field) => (field !== 'awaken' || mine.awaken > 0 || (other && other.awaken > 0)) && (field !== 's5' || mine.s5 !== 1 || (other && other.s5 !== 1)),
  );
  return h(
    'article',
    { className: `hcard${theirs ? '' : ' missing'}` },
    h(
      'div',
      { className: 'hcard-head' },
      h('span', { className: 'side left' }, theirs ? heroSummary(theirs) : ''),
      heroLabel(hero.id),
      h('span', { className: 'side' }, heroSummary(hero)),
      theirs ? null : h('span', { className: 'note' }, t('cards.missing', { name: themName })),
    ),
    ...fields.map((field) => compareRow(field, mine[field], other ? other[field] : null, Boolean(other), hero.id)),
  );
}

/** My arena heroes as cards against the chosen player, my teams in order. */
function renderCards() {
  const box = el('cards');
  const me = state.data.players.find((player) => player.isMe);
  const them = state.data.players.find((player) => player.uid === state.chosen && !player.isMe);
  if (!hasTeams(playerSnap(me))) {
    box.replaceChildren();
    return;
  }
  const title = t('cards.title');
  if (!them) {
    box.replaceChildren(h('h2', {}, title), h('p', { className: 'muted' }, t('cards.none')));
    return;
  }
  const themName = them.name ?? them.uid;
  const picker = h('select', { id: 'compare-with', 'aria-label': t('cards.pick') });
  for (const other of state.data.players.filter((player) => !player.isMe)) picker.add(new Option(`${other.name ?? other.uid}${other.tag ? ` [${other.tag}]` : ''}`, other.uid));
  picker.value = them.uid;
  picker.addEventListener('change', () => selectPlayer(picker.value));
  const groups = [];
  let team = -1;
  for (const pair of heroPairs(playerSnap(me), playerSnap(them))) {
    if (pair.team !== team) {
      team = pair.team;
      groups.push(h('h3', {}, t('cards.team', { n: team + 1 })), h('div', { className: 'cards' }));
    }
    groups.at(-1).append(heroCard(pair, themName));
  }
  // replaceChildren would write a null as the text "null": the parts that may be missing are left out of the list
  box.replaceChildren(h('h2', {}, title), h('label', { className: 'picker' }, t('cards.pick'), picker), ...groups, h('p', { className: 'muted hint' }, t('cards.hint')));
}

// ---- one player against me ---------------------------------------------------------------------------------------

// A full bar of the Raven's level, stars and piece levels (the highest seen); its powers are drawn against the larger of the two numbers.
const RAVEN_SCALES = { lv: 150, stars: 5, piece: 9 };

/** A change of a number with its sign and a unit after it: +5★, −394%. */
const signedUnit = (value, unit) => `${value > 0 ? '+' : '−'}${Math.abs(value)}${unit}`;

/** A Raven stat that is a plain number (`key` of the Raven's snapshot): level, stars, power, skill power or skill damage. */
function ravenNumberRow(label, key, mine, theirs, { scale, format, diffOf }) {
  const [a, b] = [mine ? mine[key] : null, theirs ? theirs[key] : null];
  const side = (v) => ({ amount: v ?? 0, nodes: [v === null ? '—' : format(v)], title: '' });
  const lead = a !== null && b !== null ? a - b : null;
  return barRow(h('span', { className: 'cmp-label', title: label }, label), side(a), theirs ? side(b) : null, scale ?? Math.max(a ?? 0, b ?? 0, 1), lead, lead === null ? '' : diffOf(lead));
}

/**
 * A Raven gear piece or set: the level in a frame of its quality, with the progress to the next level for a piece. The two sides mirror
 * each other (their progress is outermost on the left, mine on the right, the level beside the bar on both). The bar is the level plus
 * its progress. The higher level leads; on the same level the higher progress does (a set has none: its quality).
 */
function ravenPieceRow(label, mine, theirs, withProgress) {
  const side = (piece, mirrored) => {
    if (!piece) return { amount: 0, nodes: ['—'], title: '' };
    const frame = h('span', { className: `q q${piece.q}` }, String(piece.lv));
    const progress = withProgress ? h('span', { className: 'q-note' }, `${piece.exp}%`) : null;
    return { amount: piece.lv + (withProgress ? piece.exp / 100 : 0), nodes: (mirrored ? [progress, frame] : [frame, progress]).filter(Boolean), title: withProgress ? t('raven.progress', { n: piece.exp }) : '' };
  };
  let lead = null;
  let diff = '';
  if (mine && theirs) {
    if (mine.lv !== theirs.lv) [lead, diff] = [mine.lv - theirs.lv, signed(mine.lv - theirs.lv)];
    else if (withProgress) [lead, diff] = [mine.exp - theirs.exp, signedUnit(mine.exp - theirs.exp, '%')];
    else [lead, diff] = [mine.q - theirs.q, signed(mine.q - theirs.q)];
  }
  return barRow(h('span', { className: 'cmp-label', title: label }, label), side(mine, false), theirs ? side(theirs, true) : null, RAVEN_SCALES.piece, lead, diff);
}

/** The Raven of the chosen player against mine as a card of the same rows as a hero's. */
function ravenCard(me, them) {
  const [a, b] = [playerSnap(me)?.raven ?? null, playerSnap(them)?.raven ?? null];
  if (!a && !b) return [h('h3', {}, t('detail.raven')), h('p', { className: 'muted' }, t('detail.no_raven'))];
  const names = state.data.names;
  const group = (text) => h('div', { className: 'cmp-group' }, text);
  const rows = [
    ravenNumberRow(t('raven.level'), 'lv', a, b, { scale: RAVEN_SCALES.lv, format: fmt, diffOf: (d) => signed(d) }),
    ravenNumberRow(t('raven.stars'), 'stars', a, b, { scale: RAVEN_SCALES.stars, format: (v) => `${v}★`, diffOf: (d) => signedUnit(d, '★') }),
    ravenNumberRow(t('raven.power'), 'power', a, b, { format: fmtPower, diffOf: (d) => signed(d, true) }),
    ravenNumberRow(t('raven.skill_power'), 'skillPower', a, b, { format: fmtPower, diffOf: (d) => signed(d, true) }),
    ravenNumberRow(t('raven.skill_pct'), 'skillPct', a, b, { format: (v) => `${v.toFixed(1)}%`, diffOf: (d) => signedUnit(Math.round(d), '%') }),
    group(t('raven.gear')),
    ...Array.from({ length: 6 }, (_, i) => ravenPieceRow(names?.gear?.[i] ?? t('raven.piece', { n: i + 1 }), a?.gear[i], b?.gear[i], true)),
    group(t('raven.sets')),
    ...Array.from({ length: 2 }, (_, i) => ravenPieceRow(names?.sets?.[i] ?? t('raven.set', { n: i + 1 }), a?.sets[i], b?.sets[i], false)),
  ];
  // the names sit over the two sides, on the same six columns as the rows: theirs over the left, mine over the right
  const head = h('div', { className: 'cmp-head' }, h('span', { className: 'them' }, them.name ?? them.uid), h('span', { className: 'me' }, t('detail.mine')));
  return [h('h3', {}, t('detail.raven')), h('div', { className: 'cards' }, h('article', { className: 'hcard' }, head, ...rows))];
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
  const them = state.data.players.find((player) => player.uid === state.chosen && !player.isMe);
  if (!them) {
    el('detail').replaceChildren();
    return;
  }
  const me = state.data.players.find((player) => player.isMe);
  el('detail').replaceChildren(
    h('div', { className: 'detail-head' }, avatarOf(them.avatar_url), h('h2', {}, t('detail.title', { name: them.name ?? them.uid })), h('span', { className: 'spacer' }), removeButton(them)),
    ...ravenCard(me, them),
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
  el('home').textContent = t('header.home');
  el('lang').title = t('header.language');
  el('login-label').textContent = t('login.label');
  el('login-submit').textContent = t('login.submit');
  el('query').placeholder = t('add.placeholder');
  el('add-submit').textContent = t('add.submit');
  if (!state.data) return;
  el('add-hint').textContent = t('add.hint', { n: state.data.maxPlayers });
  renderToolbar();
  state.chosen = selectedPlayer()?.uid ?? null;
  renderOverview();
  renderCards();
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
  state.skills = await fetch('skills.json').then((response) => response.json()).catch(() => ({}));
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
