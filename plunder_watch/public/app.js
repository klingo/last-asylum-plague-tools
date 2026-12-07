// The Plunder Watch page: asks for the token, loads the list from /api/list and draws the base and the targets (nearest
// first, the order the Worker gives). Every text comes from i18n/<language>.json; the player names go in as text, never
// as markup. The Worker's routes are in src/index.js.
import { ageParts, avatarSrc, durationParts, fmtDistance, isHttpsUrl, mapTargets, targetUrl, travelSeconds } from './format.js';
import { LANGUAGES, pickLanguage, translate } from './i18n.js';
import { renderMap } from './map.js';

const RESOURCES = ['grain', 'herb', 'timber']; // the order of the add form's fields and of the bar's segments
const TOKEN_KEY = 'pw_token';
const LANG_KEY = 'pw_lang';
// data: the last list of the Worker (null until loaded); busy: a refresh is running; cooldownTimer: re-enables the refresh button
const state = { lang: 'en', dicts: {}, data: null, busy: false, cooldownTimer: null };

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

/** The text of an error the Worker named (`{ error }`). */
const errorText = (body) => (body?.error ? t(`error.${body.error}`) : t('error.generic', { error: '?' }));

// ---- small pieces -----------------------------------------------------------------------------------------------

/** A moment in the user's own time zone and language. */
const when = (iso) => new Intl.DateTimeFormat(state.lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
const day = (iso) => new Intl.DateTimeFormat(state.lang, { dateStyle: 'medium' }).format(new Date(iso));

/** A time in seconds in words: 2 min 50 s. */
const duration = (seconds) => durationParts(seconds).map(([unit, n]) => t(`duration.${unit}`, { n })).join(' ');

const age = (seconds) => {
  const { unit, n } = ageParts(seconds);
  return t(`age.${unit}`, { n });
};

const missingIcons = new Set(); // icons whose file isn't there: not asked for again

/** A small icon, `assets/icons/<name>.png` (a resource's, or `vip`); where there is no such file (yet) the resource's colour swatch, or nothing with `swatched` false. */
function iconOf(key, swatched = true) {
  const swatch = () => (swatched ? h('i', { className: `swatch ${key}` }) : document.createTextNode(''));
  if (missingIcons.has(key)) return swatch();
  const icon = h('img', { className: 'icon', src: `assets/icons/${key}.png`, alt: '' });
  icon.addEventListener('error', () => {
    missingIcons.add(key);
    icon.replaceWith(swatch());
  });
  return icon;
}

/** A round or square avatar: the picture (an `https` link only; lazy, no referrer), or an empty circle where there is none. */
function avatarOf(url, className = 'avatar') {
  const blank = () => h('span', { className });
  if (!isHttpsUrl(url)) return blank();
  const picture = h('img', { className, src: url, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
  picture.addEventListener('error', () => picture.replaceWith(blank()));
  return picture;
}

/** The notice above the list (refresh, remove, load), or with `id` 'add-message' the one under the add form. */
function setNotice(text, id = 'message') {
  const node = el(id);
  node.textContent = text;
  node.hidden = !text;
}

// ---- a target's card --------------------------------------------------------------------------------------------

/**
 * The share typed in when the player was added, read-only: one bar, a segment per resource with its icon and percentage
 * inside (the icon from 18 %, the percentage from 8 %; the hover names every segment); nothing without a share.
 */
function ratioBox(ratio) {
  if (!ratio) return null;
  const segments = RESOURCES.map((key) => {
    const label = `${t(`ratio.${key}`)} ${ratio[key]}%`;
    const segment = h('i', { className: key, title: label, 'aria-label': label }, ratio[key] >= 18 ? iconOf(key, false) : null, ratio[key] >= 8 ? `${ratio[key]}%` : null);
    segment.style.width = `${ratio[key]}%`;
    return segment;
  });
  return h('div', { className: 'bar', title: t('ratio.title') }, ...segments);
}

/** Remove: the first click asks again for a few seconds, the second one removes. */
function removeButton(target) {
  const button = h('button', { type: 'button', className: 'remove' }, t('card.remove'));
  let timer = null;
  button.addEventListener('click', async () => {
    if (!timer) {
      button.textContent = t('card.remove_confirm');
      button.classList.add('sure');
      timer = setTimeout(() => {
        timer = null;
        button.textContent = t('card.remove');
        button.classList.remove('sure');
      }, 4000);
      return;
    }
    clearTimeout(timer);
    button.disabled = true;
    const { status, body } = await api('DELETE', `/api/targets/${target.uid}`);
    if (status === 200) accept(body);
    else {
      setNotice(errorText(body));
      await load();
    }
  });
  return button;
}

/** The player's name as a link to their place on the tracker's map, in a new tab (plain text without a valid id). */
function nameLink(target) {
  const name = target.nick ?? target.uid;
  const href = targetUrl(target);
  return href ? h('a', { className: 'name-link', href, target: '_blank', rel: 'noopener noreferrer' }, name) : name;
}

function card(target, nowSeconds) {
  const hasPlace = target.x !== null && target.y !== null;
  const otherKingdom = hasPlace && target.distance === null && state.data.me?.x !== undefined && state.data.me?.x !== null;
  const shielded = target.shielding > 0; // only a shield is told: an open player is the normal case
  const failed = target.failed_at && (!target.refreshed_at || target.failed_at >= target.refreshed_at);
  const scan = target.map_updated_at === null ? t('card.scan_unknown') : t('card.scan', { age: age(nowSeconds - target.map_updated_at) });
  const home = state.data.me?.kid;
  const place = hasPlace
    ? h('div', { className: 'coords' }, h('span', {}, 'X'), target.x, h('span', {}, ' : Y'), target.y)
    : h('div', { className: 'note' }, t('card.no_position'));
  const element = h(
    'article',
    { id: `target-${target.uid}`, className: `card${target.alliance_joined_at ? ' alliance' : ''}` }, // red: joined an alliance since added
    h(
      'div',
      { className: 'who' },
      avatarOf(avatarSrc(target.avatar_url, target.icon_id)),
      h(
        'div',
        { className: 'who-text' },
        h('h2', { className: 'name' }, nameLink(target), target.abbr ? h('span', { className: 'tag' }, ` [${target.abbr}]`) : null),
        h(
          'div',
          { className: 'meta' },
          target.kid === null ? null : h('span', { className: home !== undefined && home !== null && target.kid !== home ? 'other' : '' }, t('card.kingdom', { kid: target.kid })),
          target.level === null ? null : h('span', {}, t('card.level', { n: target.level })),
          shielded ? h('span', {}, t('card.shielded')) : null,
        ),
      ),
    ),
    h(
      'div',
      { className: 'mid' },
      ratioBox(target.ratio),
      target.moved ? h('p', { className: 'note' }, t('card.moved', { date: day(target.moved.at), x: target.moved.x, y: target.moved.y })) : null,
      target.alliance_joined_at ? h('p', { className: 'note alert' }, t('card.joined', { tag: target.abbr ?? '?', date: day(target.alliance_joined_at) })) : null,
      failed ? h('p', { className: 'note warn' }, t('card.failed')) : null,
    ),
    h(
      'div',
      { className: 'where' },
      place,
      target.distance !== null
        ? h('div', { className: 'distance' }, t('card.distance', { n: fmtDistance(target.distance) }), ' · ', h('span', { title: t('card.travel_title') }, t('card.travel', { time: duration(travelSeconds(target.distance)) })))
        : otherKingdom
          ? h('div', { className: 'distance' }, t('card.other_kingdom'))
          : null,
      h('div', { className: 'where-foot' }, h('span', { className: 'scan', title: t('card.scan_title') }, scan), removeButton(target)),
    ),
  );
  return element;
}

// ---- the page ---------------------------------------------------------------------------------------------------

function renderMe() {
  const me = state.data.me;
  const place = me && me.x !== null && me.y !== null ? `X ${me.x} : Y ${me.y}` : null;
  // replaceChildren would write a null as the text "null": the parts that may be missing are left out of the list
  el('me').replaceChildren(
    ...[
      avatarOf(me ? avatarSrc(me.avatar_url, me.icon_id) : null, 'avatar small'),
      h('span', { className: 'label' }, t('me.title')),
      me ? h('span', {}, me.nick ?? me.uid) : null,
      place ? h('span', { className: 'place' }, place) : h('span', { className: 'muted' }, t('me.unknown')),
    ].filter(Boolean),
  );
}

/** A click on a dot of the map: the target's card scrolls into view and flashes for a moment. */
function showCard(uid) {
  const card = document.getElementById(`target-${uid}`);
  if (!card) return;
  card.scrollIntoView({ block: 'center', behavior: 'smooth' });
  card.classList.add('flash');
  setTimeout(() => card.classList.remove('flash'), 1600);
}

/** The map: the base and the targets of its kingdom, each dot in the colour of the target's largest resource share. */
function renderTargetsMap() {
  renderMap(el('map'), { ...mapTargets(state.data.targets, state.data.me), me: state.data.me }, t, showCard);
}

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
  el('add-hint').textContent = t('add.amounts_hint');
  for (const key of RESOURCES) {
    el(`amount-${key}`).placeholder = t(`ratio.${key}`);
    el(`amount-${key}`).setAttribute('aria-label', t(`ratio.${key}`));
  }
  if (!state.data) return;
  renderMe();
  renderTargetsMap();
  renderToolbar();
  const nowSeconds = Date.now() / 1000;
  el('targets').replaceChildren(...(state.data.targets.length ? state.data.targets.map((target) => card(target, nowSeconds)) : [h('p', { className: 'empty' }, t('empty'))]));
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

async function enter() {
  showApp();
  await load();
}

async function refresh() {
  state.busy = true;
  setNotice('');
  if (state.data) renderToolbar();
  const { status, body } = await api('POST', '/api/refresh');
  state.busy = false;
  if (status === 200 || status === 429) {
    accept(body);
    if (status === 200 && body.stopped) setNotice(t('error.stopped', { status: body.stopped }));
  } else {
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
  // what the player holds of each resource (an empty field is 0); only the share comes back and is kept
  const typed = RESOURCES.map((key) => el(`amount-${key}`).value.trim());
  const amounts = typed.some((value) => value !== '') ? Object.fromEntries(RESOURCES.map((key, i) => [key, typed[i] === '' ? 0 : Number(typed[i])])) : undefined;
  const { status, body } = await api('POST', '/api/targets', { query, amounts });
  button.disabled = false;
  if (status === 200) {
    el('query').value = '';
    for (const key of RESOURCES) el(`amount-${key}`).value = '';
    setNotice('', 'add-message');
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
  const lang = el('lang');
  for (const [code, name] of LANGUAGES) lang.add(new Option(name, code));
  lang.onchange = () => {
    localStorage.setItem(LANG_KEY, lang.value);
    setLanguage(lang.value);
  };
  for (const key of RESOURCES) el(`icon-${key}`).replaceChildren(iconOf(key));
  el('login').addEventListener('submit', login);
  el('add').addEventListener('submit', add);
  el('refresh').addEventListener('click', refresh);
  const preferred = pickLanguage(localStorage.getItem(LANG_KEY), navigator.languages || [navigator.language]);
  lang.value = preferred;
  await setLanguage(preferred);
  if (localStorage.getItem(TOKEN_KEY)) await enter();
  else showLogin(false);
}

start();
