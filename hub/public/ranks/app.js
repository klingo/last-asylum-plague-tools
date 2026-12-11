// The world ranks page: the server's top 100 of each board (power, kills, hero power, sanctuary level) with their place on the
// server and in the world, from /api/ranks/latest (src/tools/ranks/). Opening a player shows their place on every board and the
// world place over the kept days, from /api/ranks/history (asked for when the first player is opened). Every text comes from
// i18n/<language>.json; player names are put in as text, never as markup. The language is the masthead's (shell/nav.js).
import { PLACE_CHART_HEIGHT, chartBox } from '../shell/chart-box.js';
import { api, h, siteConfig } from '../shell/dom.js';
import { avatarSrc, fmt, fmtPower } from '../shell/format.js';
import { loadTexts } from '../shell/i18n.js';
import { BOARDS, boardRows, historyOf, playerRanks, rankText } from '../shell/ranks.js';
import { openPlayer, withOpenPlayer } from '../shell/url.js';

// latest: the saved sweep (null: none yet); failed: it could not be loaded; alliance: our own tag; board: the tab;
// open: the uid whose details are open, or null (it stays open when the language or the tab changes)
const state = { lang: 'en', latest: null, failed: false, alliance: '', board: BOARDS[0], open: openPlayer(location.search) };

const el = (id) => document.getElementById(id);
let t = (key) => key; // set in start(), once the texts are loaded

let kept; // the answer of /api/ranks/history, asked for once
const loadHistory = () => (kept ??= api('GET', '/api/ranks/history').then(({ status, body }) => (status === 200 ? body : Promise.reject(new Error(String(status))))));

/** A score: the short form (the full number in a tooltip) for the big boards, the plain level for the sanctuary's. */
const scoreText = (board, score) => (board === 'castle' ? String(score) : fmtPower(score));

const mark = (row) => (row.tag && row.tag === state.alliance ? ' own' : '');

/** A round avatar (an `https` link only; lazy, no referrer), the tracker's default head where there is none, an empty circle where it doesn't load. */
function avatarOf(url, className = 'avatar') {
  const picture = h('img', { className, src: avatarSrc(url), alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
  picture.addEventListener('error', () => picture.replaceWith(h('span', { className })));
  return picture;
}

// ---- a player's details ----------------------------------------------------------------------------------------

/** The player's place on every board, one row each; a board they are not in the server's top 100 of says so. */
function placesTable(uid) {
  const ranks = playerRanks(state.latest, uid);
  const head = h('tr', {}, h('th', { className: 'text' }, ''), h('th', { title: t('col.server_title') }, t('col.server')), h('th', { title: t('col.world_title') }, t('col.world')), h('th', {}, t('col.score')));
  const body = BOARDS.map((board) => {
    const row = ranks[board];
    const label = h('td', { className: 'text' }, t(`board.${board}`));
    if (!row) return h('tr', {}, label, h('td', { className: 'faint text', colSpan: 3 }, t('detail.not_ranked')));
    return h(
      'tr',
      {},
      label,
      h('td', {}, `#${row.serverRank}`),
      h('td', { className: 'world', title: row.exact ? undefined : t('detail.inexact_tip') }, rankText(row.worldRank, row.exact)),
      h('td', { title: fmt(row.score) }, scoreText(board, row.score)),
    );
  });
  return h('table', { className: 'places' }, h('thead', {}, head), h('tbody', {}, ...body));
}

/** The world place over the days, a chart per board the player was in the server's top 100 of on at least one day. */
function chartsOf(uid, saved) {
  const group = new Map(); // the charts' hover views: one crosshair for all of them
  const charts = BOARDS.map((board) => {
    const { dates, ranks, inexact } = historyOf(saved, uid, board);
    return chartBox({
      group,
      mixed: inexact,
      mixedNote: t('detail.inexact_tip'),
      height: PLACE_CHART_HEIGHT,
      title: t('detail.chart', { board: t(`board.${board}`) }),
      dates,
      invert: true,
      series: [{ key: board, label: t('col.world'), className: 's1', values: ranks }],
      format: fmt,
      tipFormat: fmt,
    });
  }).filter(Boolean);
  return h('div', { className: 'charts' }, ...charts);
}

function detailView(row) {
  const over = h('div', { className: 'history' });
  loadHistory()
    .then((saved) => over.replaceChildren(chartsOf(row.uid, saved)))
    .catch(() => over.replaceChildren(h('p', { className: 'hint' }, t('detail.history_failed'))));
  return h(
    'div',
    { className: 'detail-box' },
    h('div', { className: 'detail-head' }, avatarOf(row.avatar, 'avatar big'), h('h2', {}, row.name, row.tag ? h('span', { className: 'tag' }, ` [${row.tag}]`) : null)),
    placesTable(row.uid),
    over,
  );
}

function openDetail(tr, span, row) {
  tr.after(h('tr', { className: 'detail' }, h('td', { colSpan: span }, detailView(row))));
  tr.classList.add('open');
  tr.setAttribute('aria-expanded', 'true');
  state.open = tr.dataset.uid;
}

function closeDetail(tr) {
  if (tr.nextElementSibling?.classList.contains('detail')) tr.nextElementSibling.remove();
  tr.classList.remove('open');
  tr.setAttribute('aria-expanded', 'false');
  if (state.open === tr.dataset.uid) state.open = null;
}

/** Puts the player whose details are open into the address, in place (no new entry in the browser's history). */
function syncUrl() {
  try {
    history.replaceState(null, '', withOpenPlayer(location.href, state.open));
  } catch {
    // an address that can't be changed (a sandboxed frame): the page works the same without it
  }
}

// ---- the table -------------------------------------------------------------------------------------------------

function columns(board) {
  return [
    { cls: 'text name', head: t('col.player'), cell: (row) => h('span', { className: 'who' }, avatarOf(row.avatar), h('span', { className: 'player-name' }, row.name)) },
    { cls: 'text tag wide', head: t('col.alliance'), cell: (row) => row.tag },
    { cls: 'place', head: t('col.server'), title: t('col.server_title'), cell: (row) => `#${row.serverRank}` },
    { cls: 'world', head: t('col.world'), title: t('col.world_title'), cell: (row) => rankText(row.worldRank, row.exact), tip: (row) => (row.exact ? '' : t('detail.inexact_tip')) },
    { cls: 'score', head: t('col.score'), cell: (row) => scoreText(board, row.score), tip: (row) => fmt(row.score) },
  ];
}

function rowOf(cols, row) {
  const tr = h('tr', { className: `row${mark(row)}`, tabIndex: 0, 'aria-expanded': 'false' });
  tr.dataset.uid = String(row.uid);
  for (const column of cols) tr.append(h('td', { className: column.cls, title: column.tip?.(row) || undefined }, column.cell(row)));
  const toggle = () => {
    if (tr.classList.contains('open')) {
      closeDetail(tr);
    } else {
      const top = tr.getBoundingClientRect().top;
      document.querySelectorAll('tr.row.open').forEach(closeDetail); // one player at a time
      openDetail(tr, cols.length, row);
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
  if (state.open === tr.dataset.uid) openDetail(tr, cols.length, row);
  return tr;
}

function tableOf(board) {
  const cols = columns(board);
  const head = h('tr', {}, ...cols.map((column) => h('th', { className: column.cls, title: column.title || undefined }, column.head)));
  const body = h('tbody', {}, ...boardRows(state.latest, board).map((row) => rowOf(cols, row)));
  return h('div', { className: 'scroll' }, h('table', {}, h('thead', {}, head), body));
}

function tabs() {
  return BOARDS.map((board) => {
    const tab = h('button', { type: 'button', role: 'tab', className: `tab${board === state.board ? ' on' : ''}`, 'aria-selected': String(board === state.board) }, t(`board.${board}`));
    tab.addEventListener('click', () => {
      state.board = board;
      render();
    });
    return tab;
  });
}

// ---- the page --------------------------------------------------------------------------------------------------

function render() {
  document.documentElement.lang = state.lang;
  document.title = t('header.title');
  el('title').textContent = t('header.title');
  const latest = state.latest;
  el('message').textContent = state.failed ? t('msg.load_failed') : t('msg.none');
  el('message').hidden = Boolean(latest);
  el('info').hidden = !latest;
  el('tabs').hidden = !latest;
  el('ranking').replaceChildren();
  if (!latest) return;

  const when = new Intl.DateTimeFormat(state.lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(latest.at));
  const parts = [t('info.data', { date: when }), t('info.servers', { read: latest.read, listed: latest.listed })];
  if (latest.failed.length) parts.push(t('info.failed', { n: latest.failed.length }));
  el('info').replaceChildren(parts.join(' · '), h('span', { className: 'rule' }, t('info.rule')));
  el('tabs').replaceChildren(...tabs());
  el('ranking').append(tableOf(state.board));
}

async function start() {
  const texts = await loadTexts();
  state.lang = texts.lang;
  t = texts.t;
  const [config, { status, body }] = await Promise.all([siteConfig(), api('GET', '/api/ranks/latest')]);
  state.alliance = config.alliance;
  if (status === 200) state.latest = body;
  else state.failed = true;
  if (state.latest && state.open) {
    // the player's first board that has them; one who is on none (or was never there) is dropped from the address
    const board = BOARDS.find((slug) => boardRows(state.latest, slug).some((row) => String(row.uid) === state.open));
    if (board) state.board = board;
    else state.open = null;
    syncUrl();
  }
  render();
  document.querySelector('tr.row.open')?.scrollIntoView({ block: 'start' });
}

start();
