// The Caravan Rides page: our alliance's caravan trips as the Worker keeps them (src/tools/caravan-rides/). Two parts: the newest trips, each a row that
// tells at a glance how it ended (the chip: perfect where nobody tried, defended, plundered), what defends it (the guard squads' total with a bar against
// the strongest trip of the list) and who was on it, opening to its crew (coachman and guest with their pictures), the defence (the guard squads one by one, or
// the coachman's power with a VIP), every plunder attempt (who, from which server, whether it worked, the failed ones too) and its wagons with their
// passengers; and three statistics over everything recorded, for the coachmen, the VIPs and Guards and the passengers, each with the number of rides (and a bar), for the
// guests the VIP and the Guard rides apart, and the last one (as "3 days ago"), sorted by any column and reversed by a second click.
// Players are told apart by their uid on the Worker's side; the page only shows names, as text, never markup. Every text comes from i18n/<language>.json;
// the password and the language are the masthead's (shell/nav.js). The pure parts are in format.js.
import { api, avatarOf, el, h, setNotice } from '../shell/dom.js';
import { fmt, fmtPower } from '../shell/format.js';
import { loadTexts } from '../shell/i18n.js';
import { defence, defencePower, defenceScale, formatDay, formatMoment, nextSort, outcome, plunderAttempts, relativeDay, share, sortStats } from './format.js';

const ASSETS = '/assets/caravan-rides';

// recent / stats: the Worker's answers (null until loaded); sort: the order each statistics table is in (`by`: name, rides, vip, guard or last; `dir`: asc or desc)
const state = { lang: 'en', recent: null, stats: null, sort: { coachmen: { by: 'rides', dir: 'desc' }, guests: { by: 'rides', dir: 'desc' }, passengers: { by: 'rides', dir: 'desc' } } };
let t = (key) => key; // set in start(), once the texts are loaded

const moment = (seconds) => formatMoment(seconds, state.lang);
const kindOf = (ride) => (ride.golden ? 'golden' : 'regular');
const percent = (fraction) => `${(fraction * 100).toFixed(1)}%`;

const errorText = (body) => (['network', 'not_found'].includes(body?.error) ? t(`error.${body.error}`) : t('error.generic', { error: body?.error ?? '?' }));

// ---- the newest trips -------------------------------------------------------------------------------------------

/** A person with their power where it is known: the name, the power as the tooltip. */
const person = (who, className = 'person') => h('div', { className, title: Number.isFinite(who.power) ? fmtPower(who.power) : undefined }, who.name);

/** The picture of a guest's role (VIP or Guard): on its own (`named`) it says the role as its text and tooltip, beside the word it is decoration. */
const roleIcon = (role, named = false) => h('img', { className: 'role-icon', src: `${ASSETS}/role_${role}.png`, alt: named ? t(`role.${role}`) : '', title: named ? t(`role.${role}`) : undefined });

/** The badge of a guest's role (VIP or Guard) and its word. */
const roleBadge = (role) => h('span', { className: 'role' }, roleIcon(role), t(`role.${role}`));

/** The coachman's picture: the same, beside the word it is decoration. `extra` is a class more (`phone-only`: shown only where the list has no avatars). */
const coachmanIcon = (named = false, extra = '') => h('img', { className: `role-icon ${extra}`.trim(), src: `${ASSETS}/coachman.png`, alt: named ? t('recent.coachman') : '', title: named ? t('recent.coachman') : undefined });

const GLYPH = { defended: '✓', plundered: '!', none: '★' };

/**
 * How the trip ended, as a quiet label (a small coloured mark and a word: the colour is never alone) with the attempts under it: "Defended · 2 attempts",
 * "Plundered · 1 of 2 attempts", or "Perfect · no attempts" where nobody tried.
 */
function attemptsCell(ride) {
    const kind = outcome(ride);
    const { attempts, won } = plunderAttempts(ride);
    const chip = h('span', { className: `chip ${kind}` }, h('span', { className: 'chip-glyph', 'aria-hidden': 'true' }, GLYPH[kind]), t(`ride.outcome_${kind}`));
    const count = kind === 'none' ? t('ride.no_attempts') : kind === 'plundered' ? t('ride.attempts_of', { n: attempts, won }) : t('ride.attempts', { n: attempts });
    return h('span', { className: 'attempts c-plunder' }, chip, h('span', { className: 'muted small' }, count));
}

/**
 * What defends the trip in a cell: the guard squads' total with a bar as long as its share of the strongest defence of the list (the squads one by one are
 * the tooltip), or, where nobody guards it (a VIP as the guest), the coachman's own power and a grey bar (its tooltip names the coachman).
 */
function defenceCell(ride, scale) {
    const found = defence(ride);
    const total = defencePower(ride);
    if (!found || !total) return h('span', { className: 'muted c-defence' }, '—');
    const title = found.squads
        ? [...found.squads.map((power, i) => `${t('ride.squad', { n: i + 1 })}: ${fmtPower(power)}`), ...(found.squads.length > 1 ? [`${t('ride.squads_total')}: ${fmtPower(total.power)}`] : [])].join('\n')
        : `${t('recent.coachman')}: ${fmtPower(total.power)}`;
    return h(
        'span',
        { className: 'defence c-defence', title },
        h('span', { className: 'defence-figure' }, fmtPower(total.power)),
        h('span', { className: 'bar' }, h('span', { className: `bar-fill ${total.guard ? 'power' : 'coachman'}`, style: `--share: ${percent(share(total.power, scale))}` })),
    );
}

/** The picture in front of a trip: the golden or the regular caravan. */
const cartPicture = (ride) => h('img', { className: 'cart c-cart', src: `${ASSETS}/${kindOf(ride)}_small.png`, alt: '', loading: 'lazy' });

function summary(ride, scale) {
    const { guest } = ride;
    const kind = kindOf(ride);
    const name = (who) => h('span', { className: 'name', title: who.name }, who.name);
    return h(
        'summary',
        {},
        cartPicture(ride),
        h('span', { className: 'when c-when' }, moment(ride.departedAt), h('span', { className: `type ${kind}` }, t(`type.${kind}`))),
        h('span', { className: 'who c-coach' }, avatarOf(ride.coachman?.avatar), coachmanIcon(true, 'phone-only'), ride.coachman ? name(ride.coachman) : h('span', { className: 'name' }, '—')),
        guest ? h('span', { className: 'who c-guest' }, avatarOf(guest.avatar), roleIcon(guest.role, true), name(guest)) : h('span', { className: 'muted c-guest' }, t('ride.no_guest')),
        defenceCell(ride, scale),
        h('span', { className: 'number c-pass' }, ride.passengerCount === null ? '—' : t('ride.passengers', { n: fmt(ride.passengerCount) })),
        attemptsCell(ride),
    );
}

// ---- an opened trip ---------------------------------------------------------------------------------------------

const panel = (title, ...content) => h('section', { className: 'panel' }, h('h3', {}, title), ...content);

/** The coachman or the guest: the big picture, what they are (a word, or the badge of the role) and the name, the power as the tooltip. */
const lead = (who, title) => h('div', { className: 'lead' }, avatarOf(who.avatar, 'avatar big'), h('div', {}, h('div', { className: 'role' }, title), person(who, 'person strong')));

const crew = (ride) =>
    panel(t('ride.crew'), ride.coachman ? lead(ride.coachman, h('span', { className: 'role' }, coachmanIcon(), t('recent.coachman'))) : null, ride.guest ? lead(ride.guest, roleBadge(ride.guest.role)) : null);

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
            h('td', { className: plunder.won ? 'won' : 'lost' }, t(plunder.won ? 'ride.outcome_plundered' : 'ride.outcome_defended')), // seen from the trip: a plunder that worked is its loss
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
    const scale = defenceScale(recent.rides);
    // the column heads carry the pictures of the roles, so the rows can show the pictures alone
    const head = [
        h('span', { className: 'c-cart' }),
        h('span', { className: 'c-when' }, t('recent.date')),
        h('span', { className: 'c-coach' }, coachmanIcon(), t('recent.coachman')),
        h('span', { className: 'c-guest' }, roleIcon('vip'), `${t('role.vip')} / `, roleIcon('guard'), t('role.guard')),
        h('span', { className: 'c-defence' }, t('recent.defence')),
        h('span', { className: 'number c-pass' }, t('recent.passengers')),
        h('span', { className: 'c-plunder' }, t('recent.plundered')),
    ];
    el('recent').replaceChildren(
        h('h2', {}, t('recent.title')),
        h('p', { className: 'muted small' }, t('recent.note', { n: recent.limit })),
        // where the head is hidden (a phone) the pictures of the guests are explained here
        h('p', { className: 'muted small role-legend' }, roleIcon('vip'), t('role.vip'), ' · ', roleIcon('guard'), t('role.guard')),
        h(
            'div',
            { className: 'rides' },
            h('div', { className: 'ride-head muted small' }, ...head),
            ...recent.rides.map((ride) => h('details', { className: `ride ${kindOf(ride)}`, name: 'ride' }, summary(ride, scale), detail(ride))),
        ),
    );
}

// ---- the statistics ---------------------------------------------------------------------------------------------

const STAT_COLUMNS = { coachmen: ['name', 'rides', 'last'], guests: ['name', 'rides', 'vip', 'guard', 'last'], passengers: ['name', 'rides', 'last'] };

/** A column head that sorts the table by its column (`key`: name, rides, vip, guard or last); a second click reverses it. The arrow's room is always kept, so no column moves. */
function sortHead(kind, key) {
    const current = state.sort[kind];
    const direction = current.by !== key ? 'none' : current.dir === 'asc' ? 'ascending' : 'descending';
    const label = key === 'vip' || key === 'guard' ? roleIcon(key, true) : t(key === 'name' ? 'stats.player' : `stats.${key}`);
    const button = h('button', { type: 'button', className: 'sort', title: t('stats.sort') }, label);
    button.addEventListener('click', () => {
        state.sort[kind] = nextSort(current, key);
        renderStats();
    });
    return h('th', { className: `col-${key}`, 'aria-sort': direction }, button);
}

/** The cell of a column for a player: the name, the rides (the number and, except for the VIPs and Guards, a bar as long as its share of the top player's), a count of VIP or Guard rides, the last ride. */
function statCell(kind, key, row, scale, now) {
    if (key === 'name') return h('td', {}, h('span', { className: 'who' }, avatarOf(row.avatar), h('span', { className: 'name', title: row.name }, row.name)));
    if (key === 'last') return h('td', { className: 'col-last', title: moment(row.last) }, relativeDay(row.last, now, state.lang));
    if (key === 'rides') return h('td', {}, h('div', { className: 'rides-line' }, h('span', { className: 'number' }, fmt(row.rides)), kind === 'guests' ? null : h('span', { className: 'bar' }, h('span', { className: 'bar-fill count', style: `--share: ${percent(share(row.rides, scale))}` }))));
    return h('td', { className: `col-${key} count${row[key] ? '' : ' zero'}` }, fmt(row[key] ?? 0));
}

function statsTable(kind, rows) {
    const { by, dir } = state.sort[kind];
    const scale = Math.max(0, ...rows.map((row) => row.rides));
    const columns = STAT_COLUMNS[kind];
    const now = Date.now();
    const line = (row) => h('tr', {}, ...columns.map((key) => statCell(kind, key, row, scale, now)));
    return h(
        'div',
        { className: 'stat-box' },
        h('h3', {}, t(`stats.${kind}`)),
        h('div', { className: 'table-wrap' }, h('table', { className: `stats stats-${kind}` }, h('thead', {}, h('tr', {}, ...columns.map((key) => sortHead(kind, key)))), h('tbody', {}, ...sortStats(rows, by, dir, state.lang).map(line)))),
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
