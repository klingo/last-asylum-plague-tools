// The Caravan Rides page: our alliance's caravan trips as the Worker keeps them (src/tools/caravan-rides/). Two parts: the newest trips, each opening to its
// crew (coachman and guest with their pictures), what defends it (the three guard squads, or the coachman's power with a VIP), every plunder attempt (who, from which server, whether it worked, the failed ones
// too) and its wagons with their passengers; and three statistics over everything recorded, for the coachmen, the VIPs and Guards and the passengers, each
// with the number of rides and the last one, sorted by either. Players are told apart by their uid on the Worker's side; the page only shows names, as
// text, never markup. Every text comes from i18n/<language>.json; the password and the language are the masthead's (shell/nav.js).
import { api, avatarOf, h } from '../shell/dom.js';
import { fmt, fmtPower } from '../shell/format.js';
import { loadTexts } from '../shell/i18n.js';
import { defence, formatDay, formatMoment, plunderAttempts, sortStats } from './format.js';

const ASSETS = '/assets/caravan-rides';

// recent / stats: the Worker's answers (null until loaded); sort: the order each statistics table is in (`rides` or `last`)
const state = { lang: 'en', recent: null, stats: null, sort: { coachmen: 'rides', guests: 'rides', passengers: 'rides' } };
let t = (key) => key; // set in start(), once the texts are loaded

const el = (id) => document.getElementById(id);
const moment = (seconds) => formatMoment(seconds, state.lang);
const kindOf = (ride) => (ride.golden ? 'golden' : 'regular');

const errorText = (body) => (['network', 'not_found'].includes(body?.error) ? t(`error.${body.error}`) : t('error.generic', { error: body?.error ?? '?' }));

function setNotice(text) {
    const node = el('message');
    node.textContent = text;
    node.hidden = !text;
}

// ---- the newest trips -------------------------------------------------------------------------------------------

/** A person with their power where it is known: the name, the power as the tooltip. */
const person = (who, className = 'person') => h('div', { className, title: Number.isFinite(who.power) ? fmtPower(who.power) : undefined }, who.name);

/** The badge of a guest's role (VIP or Guard) and its word. */
const roleBadge = (role) => h('span', { className: 'role' }, h('img', { className: 'role-icon', src: `${ASSETS}/role_${role}.png`, alt: '' }), t(`role.${role}`));

/** The plunder attempts of a trip in a cell: how many, and how many of them worked. */
function attemptsCell(ride) {
    const { attempts, won } = plunderAttempts(ride);
    if (!attempts) return h('span', { className: 'muted' }, t('ride.no_attempts'));
    return h('span', { className: 'attempts' }, t('ride.attempts', { n: attempts }), h('span', { className: won ? 'plundered' : 'defended' }, t(won ? 'ride.attempts_won' : 'ride.attempts_none', { n: won })));
}

/** What defends the trip in a cell: the three guard squads' power, or the coachman's where nobody guards it (a VIP as the guest). */
function defenceCell(ride) {
    const found = defence(ride);
    if (!found) return h('span', { className: 'muted' }, '—');
    if (found.squads) return h('span', { className: 'defence', title: found.squads.map((power, i) => `${t('ride.squad', { n: i + 1 })}: ${fmtPower(power)}`).join('\n') }, found.squads.map(fmtPower).join(' / '));
    return h('span', { className: 'defence' }, h('span', { className: 'muted' }, `${t('recent.coachman')} `), fmtPower(found.coachman));
}

function summary(ride) {
    const { guest } = ride;
    const kind = kindOf(ride);
    return h(
        'summary',
        {},
        h('img', { className: 'cart', src: `${ASSETS}/${kind}_small.png`, alt: '', loading: 'lazy' }),
        h('span', { className: 'when' }, moment(ride.departedAt), h('span', { className: `type ${kind}` }, t(`type.${kind}`))),
        h('span', { className: 'who' }, avatarOf(ride.coachman?.avatar), h('span', { className: 'name' }, ride.coachman?.name ?? '—')),
        guest ? h('span', { className: 'who' }, avatarOf(guest.avatar), roleBadge(guest.role), h('span', { className: 'name' }, guest.name)) : h('span', { className: 'muted' }, t('ride.no_guest')),
        defenceCell(ride),
        h('span', { className: 'number' }, ride.passengerCount === null ? '—' : t('ride.passengers', { n: fmt(ride.passengerCount) })),
        attemptsCell(ride),
    );
}

// ---- an opened trip ---------------------------------------------------------------------------------------------

const panel = (title, ...content) => h('section', { className: 'panel' }, h('h3', {}, title), ...content);

/** The coachman or the guest: the big picture, what they are (a word, or the badge of the role) and the name, the power as the tooltip. */
const lead = (who, title) => h('div', { className: 'lead' }, avatarOf(who.avatar, 'avatar big'), h('div', {}, h('div', { className: 'role' }, title), person(who, 'person strong')));

const crew = (ride) => panel(t('ride.crew'), ride.coachman ? lead(ride.coachman, t('recent.coachman')) : null, ride.guest ? lead(ride.guest, roleBadge(ride.guest.role)) : null);

/** What defends the trip: the guard squads one by one, with their total where there are several, or the coachman's own power where nobody guards it. */
function defencePanel(ride) {
    const found = defence(ride);
    if (!found) return null;
    const row = (label, power, className) => h('div', { className: `squad ${className ?? ''}` }, h('span', { className: 'muted' }, label), h('span', { className: 'number' }, fmtPower(power)));
    if (!found.squads) return panel(t('ride.defence'), row(t('recent.coachman'), found.coachman));
    const rows = found.squads.map((power, i) => row(t('ride.squad', { n: i + 1 }), power));
    if (found.squads.length > 1 && ride.guardPower !== null) rows.push(row(t('ride.squads_total'), ride.guardPower, 'total'));
    return panel(t('ride.defence'), ...rows);
}

function plunders(ride) {
    if (!ride.plunders.length) return panel(t('ride.plunders'), h('p', { className: 'muted' }, t('ride.no_plunders')));
    const head = ['plunder_time', 'plunder_player', 'plunder_server', 'plunder_result'].map((key) => h('th', {}, t(`ride.${key}`)));
    const rows = ride.plunders.map((plunder) =>
        h(
            'tr',
            {},
            h('td', {}, plunder.at === null ? '—' : moment(plunder.at)),
            h('td', {}, h('span', { className: 'name' }, plunder.name), plunder.tag ? h('span', { className: 'tag' }, ` [${plunder.tag}]`) : null),
            h('td', {}, plunder.server === null ? '—' : `K${plunder.server}`),
            h('td', { className: plunder.won ? 'won' : 'lost' }, t(plunder.won ? 'ride.won' : 'ride.lost')),
        ),
    );
    return panel(t('ride.plunders'), h('div', { className: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ...head)), h('tbody', {}, ...rows))));
}

/** A card per wagon with its passengers (up to six); passengers of a wagon the tracker didn't number go in a card of their own. */
const wagons = (ride) => h('div', { className: 'wagons' }, ...ride.wagons.map(({ wagon, passengers }) => h('div', { className: 'wagon' }, h('div', { className: 'wagon-title muted small' }, wagon === null ? t('ride.wagon_unknown') : t('ride.wagon', { n: wagon })), ...passengers.map((who) => person(who)))));

function detail(ride) {
    const facts = h('p', { className: 'muted small' }, t('ride.passengers', { n: ride.passengerCount ?? 0 }), ride.arrivesAt ? ` · ${t('ride.arrival', { time: moment(ride.arrivesAt) })}` : '');
    return h('div', { className: `detail ${kindOf(ride)}` }, facts, h('div', { className: 'panels' }, crew(ride), defencePanel(ride), plunders(ride)), h('h3', {}, t('ride.wagons')), wagons(ride));
}

function renderRecent() {
    const { recent } = state;
    const columns = ['', 'recent.date', 'recent.coachman', 'recent.guest', 'recent.defence', 'recent.passengers', 'recent.plundered'];
    el('recent').replaceChildren(
        h('h2', {}, t('recent.title')),
        h('p', { className: 'muted small' }, t('recent.note', { n: recent.limit })),
        h('div', { className: 'rides' }, h('div', { className: 'ride-head muted small' }, ...columns.map((key) => h('span', {}, key ? t(key) : ''))), ...recent.rides.map((ride) => h('details', { className: 'ride', name: 'ride' }, summary(ride), detail(ride)))),
    );
}

// ---- the statistics ---------------------------------------------------------------------------------------------

const COLUMNS = {
    coachmen: ['rides', 'last'],
    guests: ['rides', 'vip', 'guard', 'last'],
    passengers: ['rides', 'last'],
};

function statsTable(kind, rows) {
    const by = state.sort[kind];
    const sortable = (key) => key === 'rides' || key === 'last';
    const head = ['player', ...COLUMNS[kind]].map((key) => {
        const number = key !== 'player' && key !== 'last';
        if (!sortable(key)) return h('th', { className: number ? 'number' : undefined }, t(`stats.${key}`));
        const button = h('button', { type: 'button', className: 'sort', title: t('stats.sort') }, t(`stats.${key}`));
        button.addEventListener('click', () => {
            state.sort[kind] = key;
            renderStats();
        });
        return h('th', { className: key === 'rides' ? 'number' : undefined, 'aria-sort': by === key ? 'descending' : 'none' }, button);
    });
    const cells = (row) => [
        h('td', {}, h('span', { className: 'who' }, avatarOf(row.avatar), h('span', { className: 'name' }, row.name))),
        ...COLUMNS[kind].map((key) => (key === 'last' ? h('td', { title: moment(row.last) }, formatDay(row.last, state.lang)) : h('td', { className: 'number' }, fmt(row[key] ?? 0)))),
    ];
    return h(
        'div',
        { className: 'stat-box' },
        h('h3', {}, t(`stats.${kind}`)),
        h('div', { className: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ...head)), h('tbody', {}, ...sortStats(rows, by).map((row) => h('tr', {}, ...cells(row)))))),
    );
}

function renderStats() {
    const { stats } = state;
    const trips = stats.coachmen.reduce((sum, row) => sum + row.rides, 0); // one coachman a trip
    el('stats').replaceChildren(
        h('h2', {}, t('stats.title')),
        h('p', { className: 'muted small' }, t('stats.since', { date: formatDay(stats.first, state.lang), n: trips })),
        h('div', { className: 'stat-grid' }, ...['coachmen', 'guests', 'passengers'].map((kind) => statsTable(kind, stats[kind]))),
    );
}

// ---- the page ---------------------------------------------------------------------------------------------------

function render() {
    document.title = t('header.title');
    el('title').textContent = t('header.title');
    if (!state.recent || !state.stats) return;
    if (state.stats.first === null) {
        el('recent').replaceChildren(h('p', { className: 'empty' }, t('empty')));
        el('stats').replaceChildren();
        return;
    }
    renderRecent();
    renderStats();
}

async function start() {
    const texts = await loadTexts();
    state.lang = texts.lang;
    t = texts.t;
    document.documentElement.lang = state.lang;
    render();
    const [recent, stats] = await Promise.all([api('GET', '/api/caravan-rides/recent'), api('GET', '/api/caravan-rides/stats')]);
    const failed = [recent, stats].find((answer) => answer.status !== 200);
    if (failed) {
        if (failed.status !== 401) setNotice(errorText(failed.body));
        return;
    }
    state.recent = recent.body;
    state.stats = stats.body;
    render();
}

start();
