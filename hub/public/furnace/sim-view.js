// The Blazing Furnace's right-hand column, the way to level 30 (sim.js does the arithmetic): the Charcoal you have and make per hour,
// the options (Weekly Era Pass, Phantom Skin, Double Exchange) and, live under them, the result: when level 30 is reached, the Double
// Exchange card (worth it or not, and if so which exchange to make when and why) and the table of the levels on the way (the moment each
// is reached, the mines' levels, RES) with a last row that estimates when all mines are maxed. The mines, the reduction, the Furnace
// level and the Iron Ore come from the left column through `source()`; app.js calls `refresh` whenever one of them changes. The Charcoal
// amounts and the options are kept in localStorage (`furnace_coal`, `furnace_coal_rate`, `furnace_pass`, `furnace_skin`,
// `furnace_exchange`). Nothing is sent.
import { h } from '../shell/dom.js';
import { fmt } from '../shell/format.js';
import { MAX_FURNACE_LEVEL, MAX_MINE_LEVEL, MINE_COUNT, parseAmount } from './calc.js';
import { DAILY_EVENT_CHARCOAL, ERA_PASS_RES, EXCHANGE, MIN_GAIN_MS, PHANTOM_SKIN_RES, analyse } from './sim.js';

const COAL_KEY = 'furnace_coal';
const RATE_KEY = 'furnace_coal_rate';
const PASS_KEY = 'furnace_pass';
const SKIN_KEY = 'furnace_skin';
const EXCHANGE_KEY = 'furnace_exchange';
const ICONS = '/assets/icons/';
const FURNACE_PICTURE = '/assets/buildings/2009_1.png';
const MINE_TOTAL = MINE_COUNT * MAX_MINE_LEVEL;

const el = (id) => document.getElementById(id);
const icon = (name) => h('img', { src: `${ICONS}${name}.png`, alt: '', width: 28, height: 28 });

/**
 * Starts the column. `source()` gives the left column's inputs `{ mines, bonus, reduction, level, ore }`; `duration`, `moment` and
 * `serverMoment` are the page's time formats (app.js), `tidy` shows a typed amount in the site's number style. Returns `{ refresh }`.
 */
export function startSim({ t, lang, source, duration, moment, serverMoment, tidy }) {
    const stamp = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    const when = (ms) => stamp.format(new Date(ms)); // a moment on the local clock, with its time
    const amount = (id) => parseAmount(el(id).value.trim() === '' ? '0' : el(id).value) ?? 0; // what is typed so far; text that is not an amount counts as 0

    function show(message, result = null) {
        el('sim-message').hidden = !message;
        el('sim-message').textContent = message ?? '';
        el('sim-result').hidden = !result;
        el('sim-result').replaceChildren(...(result ?? []));
    }

    const row = (label, value) => h('div', {}, h('dt', {}, label), h('dd', {}, value));

    /** The verdict: when level 30 is reached and the RES it gives. */
    function verdict({ chosen, rows }, now) {
        const furnace = h('img', { src: FURNACE_PICTURE, alt: '', width: 72, height: 72 });
        const title = h('div', { className: 'title' });
        const box = h('div', { className: 'verdict' }, furnace, h('div', {}, title));
        if (chosen.finishedAt === null) {
            box.classList.add('warn');
            title.textContent = t('sim.never', { max: MAX_FURNACE_LEVEL });
        } else {
            box.classList.add('ready');
            title.textContent = t('sim.reachedIn', { max: MAX_FURNACE_LEVEL, time: duration((chosen.finishedAt - now) / 1000) });
            box.lastChild.append(h('div', { className: 'when' }, moment(chosen.finishedAt)), h('div', { className: 'server' }, t('sim.resAtMax', { n: fmt(rows[rows.length - 1].res), max: MAX_FURNACE_LEVEL })));
        }
        return box;
    }

    /** The numbers behind it: the RES now and the Charcoal income. */
    function summary({ resNow }, inputs, coalPerHour) {
        const events = DAILY_EVENT_CHARCOAL / 24;
        return h(
            'dl',
            { className: 'breakdown' },
            row(t('sim.resNow'), t('sim.resNowValue', { n: fmt(resNow), level: inputs.level })),
            row(t('sim.income'), t('sim.incomeValue', { n: fmt(coalPerHour + events), events: fmt(events) })),
        );
    }

    /** What an exchange step is for: why Iron Ore into Charcoal early, why Charcoal into Iron Ore later (or once the mines are maxed). */
    function why(step, minesMaxedAt) {
        if (step.direction === 'toCoal') return t('exchange.whyCoal');
        return minesMaxedAt !== null && step.from >= minesMaxedAt ? t('exchange.whyOreMaxed') : t('exchange.whyOre', { max: MAX_FURNACE_LEVEL });
    }

    /** One step of the plan: the direction (the first as it is, later ones as a switch), the moments and the reason. */
    function planStep(step, index, minesMaxedAt) {
        const [from, to] = step.direction === 'toCoal' ? ['iron', 'coal'] : ['coal', 'iron'];
        const direction = t(step.direction === 'toCoal' ? 'exchange.dirCoal' : 'exchange.dirOre');
        const timing = step.count === 1 ? t('exchange.onOne', { from: when(step.from) }) : t('exchange.onMany', { n: step.count, from: when(step.from), to: when(step.to) });
        return h(
            'li',
            { className: 'flow' },
            h('span', { className: 'pair' }, icon(from), '→', icon(to)),
            h('div', {}, h('strong', {}, index === 0 ? direction : t('exchange.switch', { direction })), h('div', { className: 'timing' }, timing), h('div', { className: 'why' }, why(step, minesMaxedAt))),
        );
    }

    /**
     * The Double Exchange card: the verdict (worth it, and by how much, or not), the exchanges to make with when and why, and the
     * finish with and without.
     */
    function exchangeCard({ without, best, steps }, used) {
        const worth = best.plan !== null;
        const badge = h('span', { className: worth ? 'badge good' : 'badge' }, t(worth ? 'exchange.badgeWorth' : 'exchange.badgeNot'));
        const card = h('div', { className: 'exchange' }, h('h3', {}, h('img', { src: `${ICONS}exchange.png`, alt: '', width: 28, height: 28 }), t('exchange.title'), badge));
        const headline = worth ? t('exchange.worth', { time: duration((without.finishedAt - best.result.finishedAt) / 1000) }) : t('exchange.notWorth', { max: MAX_FURNACE_LEVEL, min: MIN_GAIN_MS / 60_000 });
        card.append(h('p', { className: 'headline' }, headline));
        if (worth) card.append(h('ol', { className: 'plan' }, ...steps.map((step, i) => planStep(step, i, best.result.minesMaxedAt))));
        const finish = (label, result, className = '') => h('div', { className }, h('dt', {}, label), h('dd', {}, when(result.finishedAt)));
        if (worth) card.append(h('dl', { className: 'compare' }, finish(t('exchange.without'), without), finish(t('exchange.with'), best.result, 'better')));
        card.append(h('p', { className: 'note' }, t('exchange.method', { give: fmt(EXCHANGE.give), get: fmt(EXCHANGE.get), hours: EXCHANGE.cooldownHours })));
        if (worth && !used) card.append(h('p', { className: 'note' }, t('exchange.off')));
        return card;
    }

    /** The levels on the way: the moment each is reached, the mines' levels added up and the RES; then the estimate for the mines. */
    function table({ rows, chosen }) {
        const head = h('tr', {}, h('th', {}, t('sim.table.level')), h('th', {}, t('sim.table.date')), h('th', { className: 'wide' }, t('sim.table.mines')), h('th', {}, t('sim.table.res')));
        const body = rows.map((r, i) =>
            h(
                'tr',
                { className: i === rows.length - 1 ? 'last' : '' },
                h('td', {}, String(r.level)),
                h('td', {}, when(r.at)),
                h('td', { className: 'wide' }, `${r.mineTotal}/${MINE_TOTAL}`),
                h('td', {}, fmt(r.res)),
            ),
        );
        // the mines that are not maxed when the Furnace is done: the run goes on with the Charcoal alone (and the Iron Ore left, exchanged if the plan uses the exchange)
        if (chosen.minesMaxedAt === null) body.push(h('tr', { className: 'estimate' }, h('td', { colSpan: 4 }, t('sim.minesNever', { total: MINE_TOTAL }))));
        else if (chosen.minesMaxedAt > chosen.finishedAt) body.push(h('tr', { className: 'estimate' }, h('td', { colSpan: 4 }, t('sim.minesRow', { total: MINE_TOTAL, when: when(chosen.minesMaxedAt) }))));
        return h('table', { className: 'path' }, h('thead', {}, head), h('tbody', {}, ...body));
    }

    function refresh() {
        const inputs = source();
        if (inputs.level >= MAX_FURNACE_LEVEL) return show(t('sim.done', { max: MAX_FURNACE_LEVEL }));
        const now = Date.now(); // the one moment everything below is counted from
        const coalPerHour = amount('coal-rate');
        const used = el('exchange').checked;
        const analysis = analyse({ ...inputs, coal: amount('coal'), coalPerHour, now }, { pass: el('pass').checked, skin: el('skin').checked, exchange: used });
        const parts = [verdict(analysis, now), summary(analysis, inputs, coalPerHour)];
        if (analysis.without.finishedAt !== null) parts.push(exchangeCard(analysis, used));
        if (analysis.chosen.finishedAt !== null) parts.push(table(analysis));
        parts.push(h('p', { className: 'stamp' }, t('sim.countedFrom', { local: moment(now), server: serverMoment(now) })));
        show(null, parts);
    }

    el('coal-rate-hint').textContent = t('sim.coalRateHint', { n: fmt(DAILY_EVENT_CHARCOAL) });
    el('pass-label').textContent = t('sim.pass', { n: ERA_PASS_RES });
    el('skin-label').textContent = t('sim.skin', { n: PHANTOM_SKIN_RES });
    el('exchange-label').textContent = t('sim.exchange');
    for (const [id, key] of [['coal', COAL_KEY], ['coal-rate', RATE_KEY]]) {
        const saved = parseAmount(localStorage.getItem(key) ?? '') ?? 0;
        el(id).value = saved > 0 ? fmt(saved) : '';
        el(id).addEventListener('input', refresh);
        el(id).addEventListener('change', () => {
            tidy(el(id));
            localStorage.setItem(key, String(amount(id)));
            refresh();
        });
    }
    for (const [id, key] of [['pass', PASS_KEY], ['skin', SKIN_KEY], ['exchange', EXCHANGE_KEY]]) {
        el(id).checked = localStorage.getItem(key) === '1';
        el(id).addEventListener('change', () => {
            localStorage.setItem(key, el(id).checked ? '1' : '0');
            refresh();
        });
    }
    el('sim-form').addEventListener('submit', (event) => event.preventDefault());
    refresh();
    return { refresh };
}
