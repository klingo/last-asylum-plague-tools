// The Blazing Furnace: when the next upgrade is affordable and how long the way to level 30 takes. One page, answer first: the headline
// (level 30 in ...), the next upgrade, the setup (the inputs of both), the Double Exchange card and the key dates with the table of
// all levels (collapsed, one tap away). Everything is live: any input updates the state (store.js, kept in localStorage), the model works out what to show
// (model.js, from calc.js and sim.js) and render.js draws it; no button. The Iron Ore and Charcoal on hand count from the moment they
// were typed, so a reload hours later still shows the right dates (and says when the amounts are old); a minute's tick and a phone
// waking up refresh the countdowns. On a phone a slim bar at the bottom keeps the headline in view once it has scrolled away. Nothing
// is sent. An amount may be typed short (82.5k, 1.2m) and is shown with thousands (82'500) once the field is left; the reduction
// moves by 0.5 with the arrow keys. Every text comes from i18n/<language>.json; the language is the masthead's (shell/nav.js).
import { el, h } from '../shell/dom.js';
import { fmt } from '../shell/format.js';
import { loadTexts } from '../shell/i18n.js';
import { MAX_FURNACE_LEVEL, MAX_MINE_LEVEL, MINE_COUNT, ORE_PER_MINE_LEVEL, orePerHour, parseAmount, parsePercent, stepPercent } from './calc.js';
import { buildModel } from './model.js';
import { createView } from './render.js';
import { CHARCOAL_WORKSHOP_PER_HOUR, DAILY_EVENT_CHARCOAL, ERA_PASS_RES, EXCHANGE, IRON_WORKSHOP_PER_HOUR, PHANTOM_SKIN_RES } from './sim.js';
import { loadState, saveState } from './store.js';

const { lang, t } = await loadTexts();
const view = createView({ t, lang });
const state = loadState(localStorage, Date.now());

document.documentElement.lang = lang;
document.title = t('header.title');
el('title').textContent = t('header.title');
for (const node of document.querySelectorAll('[data-text]')) node.textContent = t(node.dataset.text);
el('workshop-amount').textContent = t('unit.perHour', { n: `+${fmt(CHARCOAL_WORKSHOP_PER_HOUR)}` });
el('iron-workshop-amount').textContent = t('unit.perHour', { n: `+${fmt(IRON_WORKSHOP_PER_HOUR)}` });
el('pass-amount').textContent = t('setup.res', { n: ERA_PASS_RES });
el('skin-amount').textContent = t('setup.res', { n: PHANTOM_SKIN_RES });

const options = (min, max) => Array.from({ length: max - min + 1 }, (_, i) => h('option', { value: min + i, textContent: min + i }));

function refresh() {
    const now = Date.now();
    view.render(buildModel(state, now), now);
}

/** The state changed: keep it and show it. */
function commit() {
    saveState(localStorage, state);
    refresh();
}

/** Shows or clears a field's error (the text under it and `aria-invalid`). */
function setError(id, key) {
    el(`${id}-error`).hidden = key === null;
    el(`${id}-error`).textContent = key === null ? '' : t(key);
    el(id).setAttribute('aria-invalid', key === null ? 'false' : 'true');
}

// the mines: a tile each with its level and what it gives (a mine at 0 greyed out)
const mines = Array.from({ length: MINE_COUNT }, (_, i) => {
    const select = h('select', { name: `mine${i + 1}`, 'aria-label': t('setup.mine', { n: i + 1 }) }, ...options(0, MAX_MINE_LEVEL));
    const rate = h('span', { className: 'mine-rate' });
    select.value = state.mines[i];
    select.addEventListener('change', () => {
        state.mines[i] = Number(select.value);
        showMines();
        commit();
    });
    return { select, rate, tile: h('div', { className: 'mine' }, h('img', { src: '/assets/buildings/2001.png', alt: '', width: 64, height: 64 }), select, rate) };
});
el('mines').replaceChildren(...mines.map(({ tile }) => tile));
function showMines() {
    mines.forEach(({ rate, tile }, i) => {
        tile.classList.toggle('off', state.mines[i] === 0);
        rate.textContent = t('setup.mineRate', { n: fmt(state.mines[i] * ORE_PER_MINE_LEVEL) });
    });
    el('rate').textContent = t('unit.perHour', { n: fmt(orePerHour(state.mines) + (state.ironWorkshop ? IRON_WORKSHOP_PER_HOUR : 0)) });
}

// an amount: the Iron Ore and Charcoal on hand (typing them sets the moment the amounts count from) and the Charcoal per hour
function bindAmount(id, key, onHand) {
    const input = el(id);
    input.value = state[key] > 0 ? fmt(state[key]) : '';
    input.addEventListener('input', () => {
        const amount = input.value.trim() === '' ? 0 : parseAmount(input.value);
        setError(id, amount === null ? 'error.amount' : null);
        if (amount === null) return;
        state[key] = amount;
        if (onHand) state.amountsAt = Date.now();
        commit();
    });
    input.addEventListener('change', () => {
        const amount = parseAmount(input.value);
        if (amount !== null) input.value = amount > 0 ? fmt(amount) : '';
    });
}
bindAmount('ore', 'ore', true);
bindAmount('coal', 'coal', true);
bindAmount('coal-rate', 'coalRate', false);

// the cost reduction: a percentage, the arrow keys move it by 0.5
const reduction = el('reduction');
reduction.value = state.reduction > 0 ? state.reduction.toFixed(1) : '';
reduction.addEventListener('input', () => {
    const percent = parsePercent(reduction.value);
    setError('reduction', percent === null ? 'error.percent' : null);
    if (percent === null) return;
    state.reduction = percent;
    commit();
});
reduction.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    reduction.value = stepPercent(parsePercent(reduction.value) ?? 0, event.key === 'ArrowUp' ? 1 : -1).toFixed(1);
    reduction.dispatchEvent(new Event('input'));
});
reduction.addEventListener('change', () => {
    const percent = parsePercent(reduction.value);
    if (percent !== null) reduction.value = percent > 0 ? percent.toFixed(1) : '';
});

el('level').replaceChildren(...options(1, MAX_FURNACE_LEVEL));
el('level').lastChild.textContent = `${MAX_FURNACE_LEVEL} (${t('setup.max')})`;
el('level').value = state.level;
el('level').addEventListener('change', () => {
    state.level = Number(el('level').value);
    commit();
});

// the switches: the Alliance Charcoal and Iron Mine Workshops, the RES bonuses and the Double Exchange
for (const [id, key] of [['workshop', 'workshop'], ['iron-workshop', 'ironWorkshop'], ['pass', 'pass'], ['skin', 'skin'], ['exchange-use', 'exchange']]) {
    el(id).checked = state[key];
    el(id).addEventListener('change', () => {
        state[key] = el(id).checked;
        if (key === 'ironWorkshop') showMines(); // the total in the mines' heading
        commit();
    });
}
el('setup').addEventListener('submit', (event) => event.preventDefault());

// what the page assumes, in one place
const ASSUMPTIONS = [
    ['assumptions.build', {}],
    ['assumptions.order', {}],
    ['assumptions.rounded', {}],
    ['assumptions.events', { n: fmt(DAILY_EVENT_CHARCOAL) }],
    ['assumptions.exchange', { hours: EXCHANGE.cooldownHours }],
];
el('assumptions-list').replaceChildren(...ASSUMPTIONS.map(([key, vars]) => h('li', {}, t(key, vars))));

// the bar at the bottom of a phone: shown once the headline has scrolled out of view above
if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
        el('sticky').hidden = entry.isIntersecting || entry.boundingClientRect.top >= 0;
    }).observe(el('headline'));
}

showMines();
refresh();
setInterval(refresh, 60_000);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh(); // a phone that slept: count again at once
});
