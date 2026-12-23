// The Blazing Furnace page's cards, drawn from the model of model.js (the inputs live in index.html and app.js and are not touched here):
// the headline (when level 30 is reached), the next upgrade, the Double Exchange card, the key dates with the table of all levels, and
// the bar that keeps the headline in view on a phone. A card is rewritten only when its markup changes, so a minute's tick does not
// disturb what a screen reader is reading. Every text comes from the page's dictionary (`t`); times are on the local clock, with the
// game's server time (UTC−2) as the muted second.
import { h } from '../shell/dom.js';
import { durationParts, fmt } from '../shell/format.js';
import { SERVER_OFFSET_HOURS } from '../caravans/format.js';
import { MAX_FURNACE_LEVEL, MAX_MINE_LEVEL, MINE_COUNT } from './calc.js';
import { EXCHANGE } from './sim.js';

const BUILDINGS = '/assets/buildings/';
const ICONS = '/assets/icons/';
const MINE_TOTAL = MINE_COUNT * MAX_MINE_LEVEL;
const el = (id) => document.getElementById(id);
const icon = (name, size = 28) => h('img', { src: `${ICONS}${name}.png`, alt: '', width: size, height: size });

/** Puts `children` into `node` unless it already shows exactly that. */
function put(node, children) {
    const probe = h('div', {}, ...children);
    if (probe.innerHTML !== node.innerHTML) node.replaceChildren(...probe.childNodes);
}

export function createView({ t, lang }) {
    const stamp = (options) => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', ...options });
    const stampYear = (options) => stamp({ year: 'numeric', ...options });
    const local = [stamp({}), stampYear({})];
    const serverClock = [stamp({ timeZone: 'UTC' }), stampYear({ timeZone: 'UTC' })];
    const dayOnly = [new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }), new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' })];

    /** A time in seconds: days and hours from a day on (rounded up to the hour), else hours and minutes, else minutes and seconds. */
    function duration(exact) {
        const seconds = exact >= 60 ? Math.ceil(exact / 60) * 60 : exact;
        const days = Math.floor(seconds / 86400);
        const hours = Math.floor((seconds % 86400) / 3600);
        const parts = days > 0 ? [['d', days], ...(hours > 0 ? [['h', hours]] : [])] : durationParts(seconds);
        return parts.map(([unit, n]) => t(`duration.${unit}`, { n })).join(' ');
    }
    const sameYear = (ms, now) => new Date(ms).getFullYear() === new Date(now).getFullYear();
    const moment = (ms, now) => local[sameYear(ms, now) ? 0 : 1].format(new Date(ms));
    const serverMoment = (ms, now) => serverClock[sameYear(ms, now) ? 0 : 1].format(new Date(ms + SERVER_OFFSET_HOURS * 3_600_000));
    const day = (ms, now) => dayOnly[sameYear(ms, now) ? 0 : 1].format(new Date(ms));
    const ago = (ms) => (ms < 60_000 ? t('unit.justNow') : t('unit.ago', { time: duration(ms / 1000) }));

    const p = (className, ...children) => h('p', { className }, ...children);
    const row = (label, value, className = '') => h('div', { className }, h('dt', {}, label), h('dd', {}, value));
    const chip = (text, className = '') => h('span', { className: `tag ${className}`.trim() }, text);
    /** The local moment, with the server's below in the muted second line. */
    const moments = (ms, now) => [p('when', moment(ms, now)), p('muted', t('headline.server', { when: serverMoment(ms, now) }))];

    // ---- the headline ----------------------------------------------------------------------------------------------------------

    /** The words of the headline: the line before the time, and the time (or what stands for it). */
    function headlineWords({ headline }) {
        if (headline.state === 'reached' && !headline.past) return { kicker: t('headline.kicker', { max: MAX_FURNACE_LEVEL }), big: duration(headline.left / 1000) };
        const kicker = t('headline.level', { max: MAX_FURNACE_LEVEL });
        return { kicker, big: t(headline.state === 'done' ? 'headline.done' : headline.state === 'never' ? 'headline.never' : 'headline.past') };
    }

    function minesChip({ mines }, now) {
        if (mines?.state === 'done') return chip(t('headline.minesDone'));
        if (mines?.state === 'at') return chip(t('headline.mines', { when: day(mines.at, now) }));
        if (mines?.state === 'never') return chip(t('headline.minesNever'));
        return null;
    }

    function headline(model, now) {
        const { headline: hl, age, from } = model;
        const { kicker, big } = headlineWords(model);
        el('headline').className = `card headline ${hl.state === 'reached' && hl.past ? 'done' : hl.state}`;
        const resText = hl.state === 'done' ? t('headline.resNow', { n: fmt(hl.resMax) }) : t('headline.res', { from: fmt(hl.resNow), to: fmt(hl.resMax) });
        const showWhen = hl.state === 'reached' && !hl.past;
        put(el('headline'), [
            h('img', { className: 'art', src: `${BUILDINGS}2009_1.png`, alt: '', width: 72, height: 72 }),
            h('div', { className: 'main' }, p('kicker', kicker), p('big', big), ...(showWhen ? moments(hl.finishedAt, now) : [])),
            h('div', { className: 'tags' }, chip(resText), minesChip(hl, now)),
            p('muted foot', t('headline.since', { when: moment(from, now), ago: ago(age.ms) })),
            age.stale ? p('notice', t('headline.stale')) : null,
        ]);
    }

    /** The bar that stays at the bottom of a phone screen while the headline is out of view. */
    function bar(model, now) {
        const { headline: hl } = model;
        const { kicker, big } = headlineWords(model);
        const date = hl.state === 'reached' && !hl.past ? day(hl.finishedAt, now) : '';
        put(el('sticky'), [h('span', { className: 'bar-main' }, `${kicker} `, h('strong', {}, big)), date ? h('span', { className: 'bar-date' }, date) : null, h('span', { className: 'bar-up', 'aria-hidden': 'true' }, '↑')]);
    }

    // ---- the next upgrade ------------------------------------------------------------------------------------------------------

    function nextBody(model, now) {
        const { next } = model;
        const art = h('img', { className: 'art', src: `${BUILDINGS}2009_1.png`, alt: '', width: 56, height: 56 });
        if (next.state === 'max') return [h('div', { className: 'next' }, art, h('div', { className: 'main' }, p('big small', t('next.max'))))];
        const lines = [p('kicker', t('next.levels', { from: next.from, to: next.to }))];
        if (next.state === 'wait') lines.push(p('big', t('next.readyIn', { time: duration(next.left / 1000) })), ...moments(next.readyAt, now));
        else if (next.state === 'ready') lines.push(p('big good', t('next.readyNow')), ...moments(next.readyAt, now));
        else if (next.state === 'enough') lines.push(p('big good', t('next.enough')), p('muted', t('next.surplus', { n: fmt(next.surplus) })));
        else lines.push(p('big small warn', t('next.never')));
        const percent = Math.floor(next.progress * 100);
        const done = next.state === 'enough' || next.state === 'ready';
        const track = h('div', { className: `progress${done ? ' good' : ''}`, role: 'progressbar', 'aria-label': t('next.title'), 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent }, h('div', {}));
        track.firstChild.style.width = `${next.progress * 100}%`;
        return [h('div', { className: 'next' }, art, h('div', { className: 'main' }, ...lines)), track, p('muted right', t('next.progress', { have: fmt(next.have), need: fmt(next.need), percent }))];
    }

    function nextRows({ next }) {
        if (next.state === 'max') return [];
        return [
            ...(next.reduction > 0 ? [row(t('next.base'), fmt(next.base)), row(t('next.reduction'), `−${next.reduction}% (−${fmt(next.base - next.need)})`)] : []),
            row(t('next.cost'), fmt(next.need)),
            row(t('next.have'), fmt(next.have)),
            row(t('next.missing'), fmt(next.missing)),
            row(t('next.production'), t('unit.perHour', { n: fmt(next.perHour) })),
            ...(next.state === 'wait' ? [row(t('next.takes'), duration(next.seconds))] : []),
        ];
    }

    function next(model, now) {
        put(el('next-body'), nextBody(model, now));
        const rows = nextRows(model);
        el('next-details').hidden = rows.length === 0;
        put(el('next-rows'), rows);
    }

    // ---- the Double Exchange ---------------------------------------------------------------------------------------------------

    const direction = (step) => t(step.direction === 'toCoal' ? 'exchange.dirCoal' : 'exchange.dirOre');
    const WHY = { coal: 'exchange.whyCoal', ore: 'exchange.whyOre', oreMaxed: 'exchange.whyOreMaxed' };

    function planLine(step, now) {
        const [from, to] = step.direction === 'toCoal' ? ['iron', 'coal'] : ['coal', 'iron'];
        const timing = step.count === 1 ? t('exchange.once', { from: moment(step.from, now) }) : t('exchange.times', { n: step.count, from: day(step.from, now), to: day(step.to, now) });
        return h('li', {}, h('span', { className: 'flow' }, icon(from, 24), '→', icon(to, 24)), h('div', {}, h('strong', {}, direction(step)), p('muted', timing)));
    }

    function exchange(model, now) {
        const { exchange: ex } = model;
        el('exchange').hidden = ex.state === 'none';
        el('exchange-use').checked = ex.used;
        if (ex.state === 'none') return;
        const worth = ex.state === 'worth';
        const badge = el('exchange-badge');
        badge.className = worth ? 'badge good' : 'badge';
        badge.textContent = worth ? t('exchange.worth', { time: duration(ex.saving / 1000) }) : t('exchange.not');
        put(el('exchange-body'), worth ? [h('ol', { className: 'plan' }, ...ex.steps.map((step) => planLine(step, now)))] : [p('muted', t('exchange.notWhy', { max: MAX_FURNACE_LEVEL, min: ex.minutes }))]);
        el('why').hidden = !worth;
        const method = p('muted small', t('exchange.method', { hours: EXCHANGE.cooldownHours, give: fmt(EXCHANGE.give), get: fmt(EXCHANGE.get) }));
        put(
            el('why-body'),
            worth
                ? [
                      ...ex.steps.map((step) => p('why', h('strong', {}, `${direction(step)}: `), t(WHY[step.why], { max: MAX_FURNACE_LEVEL }))),
                      h('dl', { className: 'compare' }, row(t('exchange.without'), moment(ex.withoutAt, now)), row(t('exchange.with'), moment(ex.withAt, now), 'better')),
                      method,
                  ]
                : [],
        );
    }

    // ---- the road: key dates and every level -----------------------------------------------------------------------------------

    function entryTexts(entry) {
        const zones = (entry.milestones ?? []).map(({ zone, from }) => t('road.zones', { zone, from: fmt(from) })).join(' · ');
        if (entry.kind === 'now') return { title: t('road.now'), meta: t('road.meta', { level: entry.level, res: fmt(entry.res) }) };
        if (entry.kind === 'mines') return { title: t('road.mines'), meta: entry.at === null ? t('road.minesNever') : '' };
        if (entry.kind === 'max') return { title: [t('road.max', { max: entry.level }), zones].filter(Boolean).join(' · '), meta: t('road.metaRes', { res: fmt(entry.res) }) };
        return { title: zones, meta: t('road.meta', { level: entry.level, res: fmt(entry.res) }) };
    }

    function timelineItem(entry, now) {
        const { title, meta } = entryTexts(entry);
        const when = entry.kind === 'now' || entry.at === null ? null : h('span', { className: 'time' }, moment(entry.at, now));
        return h('li', { className: `kind-${entry.kind}${entry.past ? ' past' : ''}` }, h('span', { className: 'dot', 'aria-hidden': 'true' }), h('div', { className: 'what' }, h('strong', {}, title, entry.past ? ' ✓' : ''), meta ? p('muted', meta) : null), when);
    }

    function levelRow(row, now) {
        const res = h('td', {}, fmt(row.res), ...row.milestones.map(({ zone }) => chip(t('road.zonesTag', { zone }), 'zone')));
        return h('tr', { className: `${row.milestones.length > 0 ? 'milestone' : ''}${row.past ? ' past' : ''}`.trim() }, h('td', {}, String(row.level), row.past ? ' ✓' : ''), h('td', {}, moment(row.at, now)), h('td', { className: 'wide' }, `${row.mineTotal}/${MINE_TOTAL}`), res);
    }

    function road(model, now) {
        const { road: r } = model;
        el('road').hidden = r.entries.length === 0;
        put(el('timeline'), r.entries.map((entry) => timelineItem(entry, now)));
        put(el('levels-body'), r.rows.map((row) => levelRow(row, now)));
    }

    // ---- the inputs' derived lines ---------------------------------------------------------------------------------------------

    function income({ income: inc }) {
        put(el('income'), [row(t('setup.events'), t('unit.perDay', { n: `+${fmt(inc.daily)}` })), row(t('setup.total'), t('unit.perHour', { n: fmt(inc.perHour) }), 'total')]);
    }

    function render(model, now) {
        headline(model, now);
        bar(model, now);
        next(model, now);
        income(model);
        exchange(model, now);
        road(model, now);
    }

    return { render, duration };
}
