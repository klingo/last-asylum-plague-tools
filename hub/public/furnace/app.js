// The Blazing Furnace, in two columns. The left one, the next upgrade, in four steps: the levels of the five Iron Ore mines (one
// dropdown each, 0 = inactive, 720 Iron Ore per hour per level; a checkbox adds the extra 1'400 an hour some players have), an
// optional resource cost reduction (percent, the arrow keys move it by 0.5), the level of the Blazing Furnace (1 to 30; the Iron Ore
// of its next upgrade is a table in calc.js, less the reduction) and the Iron Ore you have (may stay empty: 0). One button takes the
// local time of that moment and shows a verdict (ready in ..., counted from now and refreshed every minute while the page is open,
// with the moment on the local clock and on the game's, server time), a progress bar and the numbers behind it (calc.js).
// The right one, the way to level 30 (sim-view.js, sim.js), uses the same four inputs and updates live as any of them changes.
// An amount may be typed short (82.5k, 1.2m); a field shows its amount with thousands (82'500) once it is left. The amounts, the
// cost and the moment of the calculation are kept in localStorage (`furnace_last`) and the result is shown again on a reload,
// counted from that moment, so the finish time stays right; Clear empties the Iron Ore field and the result. The mine levels, the
// reduction and the Furnace level are settings of their own (`furnace_mines`, `furnace_bonus`, `furnace_reduction`, `furnace_level`, saved when a
// field changes, kept by Clear). Nothing is sent. Every text comes from i18n/<language>.json; the language is the masthead's
// (shell/nav.js).
import { h } from '../shell/dom.js';
import { durationParts, fmt } from '../shell/format.js';
import { loadTexts } from '../shell/i18n.js';
import { SERVER_OFFSET_HOURS } from '../caravans/format.js';
import {
    BONUS_ORE_PER_HOUR,
    MAX_FURNACE_LEVEL,
    MAX_MINE_LEVEL,
    MINE_COUNT,
    ORE_PER_MINE_LEVEL,
    furnaceEta,
    orePerHour,
    parseAmount,
    parseFurnaceLevel,
    parseMines,
    parsePercent,
    parseSaved,
    reducedCost,
    stepPercent,
    upgradeOre,
} from './calc.js';
import { startSim } from './sim-view.js';

const SAVED_KEY = 'furnace_last';
const MINES_KEY = 'furnace_mines';
const BONUS_KEY = 'furnace_bonus';
const REDUCTION_KEY = 'furnace_reduction';
const LEVEL_KEY = 'furnace_level';
const PICTURES = '/assets/buildings/'; // the Iron Mine (2001) and the Blazing Furnace (2009_1)

const el = (id) => document.getElementById(id);
const { lang, t } = await loadTexts();

/** A time in seconds, rounded up to the minute from a minute on, as days and hours from a day on, else as hours and minutes (seconds under a minute). */
function duration(exact) {
    const seconds = exact >= 60 ? Math.ceil(exact / 60) * 60 : exact;
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const parts = days > 0 ? [['d', days], ...(hours > 0 ? [['h', hours]] : [])] : durationParts(seconds);
    return parts.map(([unit, n]) => t(`duration.${unit}`, { n })).join(' ');
}
const stamp = (options) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', ...options });
const localFormat = stamp({});
const serverFormat = stamp({ timeZone: 'UTC' }); // fed the moment shifted to the game's clock (UTC−2), so it reads as server time
const moment = (ms) => localFormat.format(new Date(ms));
const serverMoment = (ms) => serverFormat.format(new Date(ms + SERVER_OFFSET_HOURS * 3_600_000));
const picture = (file) => h('img', { src: `${PICTURES}${file}`, alt: '', width: 64, height: 64 });

/** The options of a dropdown: the whole numbers from `min` to `max`. */
const numberOptions = (min, max) => Array.from({ length: max - min + 1 }, (_, i) => h('option', { value: min + i, textContent: min + i }));

// Step 1: the mines, each a picture with its level and what it gives (a mine at 0 greyed out)
const mines = Array.from({ length: MINE_COUNT }, (_, i) => {
    const select = h('select', { 'aria-label': t('field.mine', { n: i + 1 }) }, ...numberOptions(0, MAX_MINE_LEVEL));
    const rate = h('span', { className: 'mine-rate' });
    return { select, rate, tile: h('div', { className: 'mine' }, picture('2001.png'), select, rate) };
});
const mineLevels = () => mines.map(({ select }) => Number(select.value));
const production = () => orePerHour(mineLevels(), el('bonus').checked);
function showMines() {
    for (const { select, rate, tile } of mines) {
        tile.classList.toggle('off', Number(select.value) === 0);
        rate.textContent = t('field.mineRate', { n: fmt(Number(select.value) * ORE_PER_MINE_LEVEL) });
    }
    el('rate').textContent = t('field.rate', { n: fmt(production()) });
}

// Step 3: what the next upgrade costs with the reduction typed so far (a reduction that can't be read counts as none)
const furnaceLevel = () => Number(el('level').value);
const reduction = () => parsePercent(el('reduction').value);
function showCost() {
    const level = furnaceLevel();
    const base = upgradeOre(level);
    if (base === null) return (el('cost').textContent = t('field.maxLevel'));
    const percent = reduction() ?? 0;
    const cost = reducedCost(base, percent);
    el('cost').textContent = percent > 0 ? t('field.costReduced', { to: level + 1, base: fmt(base), percent, cost: fmt(cost) }) : t('field.cost', { to: level + 1, cost: fmt(cost) });
}

/** The Iron Ore typed so far: nothing is 0, `null` for text that is not an amount. */
const typedOre = () => (el('have').value.trim() === '' ? 0 : parseAmount(el('have').value));

/** The inputs of the way to level 30; what can't be read yet (a half-typed reduction or amount) counts as none. */
const simSource = () => ({ mines: mineLevels(), bonus: el('bonus').checked, reduction: reduction() ?? 0, level: furnaceLevel(), ore: typedOre() ?? 0 });

/** Shows a field's amount in the site's number style (82.5k becomes 82'500); text that isn't an amount stays as typed. */
function tidy(input) {
    const amount = parseAmount(input.value);
    if (amount !== null) input.value = fmt(amount);
}

function show(message, result = null) {
    el('message').hidden = !message;
    el('message').textContent = message ?? '';
    el('result').hidden = !result;
    el('result').replaceChildren(...(result ?? []));
}

const row = (label, value) => h('div', {}, h('dt', {}, label), h('dd', {}, value));

let timer; // the minute that refreshes the countdown; there is at most one
let refresh = null; // what the minute does (the countdown of the result on show), null where there is none

function stopCountdown() {
    clearInterval(timer);
    refresh = null;
}

/**
 * Shows the result of a calculation (`{ have, need, base, reduction, level, perHour, at }`, counted from its moment `at`): the
 * verdict, which says how long it still takes from now, the progress and the numbers.
 */
function render(saved) {
    stopCountdown();
    const { have, need, base, reduction: percent, level, perHour, at } = saved;
    const { missing, seconds, readyAt } = furnaceEta({ have, need, perHour, now: at });
    const furnace = h('img', { src: `${PICTURES}2009_1.png`, alt: '', width: 72, height: 72 });
    const title = h('div', { className: 'title' });
    const verdict = h('div', { className: 'verdict' }, furnace, h('div', {}, title));
    if (missing === 0) {
        verdict.classList.add('ready');
        title.textContent = t('result.enough');
        verdict.lastChild.append(h('div', { className: 'server' }, t('result.surplus', { n: fmt(have - need) })));
    } else if (seconds === null) {
        verdict.classList.add('warn');
        title.textContent = t('result.never', { missing: fmt(missing) });
    } else {
        verdict.lastChild.append(h('div', { className: 'when' }, moment(readyAt)), h('div', { className: 'server' }, t('result.serverTime', { when: serverMoment(readyAt) })));
        const tick = () => {
            const left = readyAt - Date.now();
            verdict.classList.toggle('ready', left <= 0);
            title.textContent = left <= 0 ? t('result.readyNow') : t('result.readyIn', { time: duration(left / 1000) });
        };
        tick();
        refresh = tick;
        timer = setInterval(tick, 60_000);
    }
    const share = need === 0 ? 1 : Math.min(have / need, 1);
    const bar = h('div', { className: 'progress' }, h('div', { className: 'bar' }, h('div', {})), h('p', {}, t('result.progress', { have: fmt(have), need: fmt(need), percent: Math.floor(share * 100) })));
    bar.firstChild.firstChild.style.width = `${share * 100}%`;
    const rows = [
        row(t('result.levels'), t('result.levelsValue', { from: level, to: level + 1 })),
        ...(percent > 0 ? [row(t('result.baseCost'), fmt(base)), row(t('result.reduction'), `−${percent}% (−${fmt(base - need)})`)] : []),
        row(t('result.cost'), fmt(need)),
        row(t('result.have'), fmt(have)),
        row(t('result.missing'), fmt(missing)),
        row(t('result.production'), t('result.perHour', { n: fmt(perHour) })),
        ...(seconds > 0 ? [row(t('result.takes'), duration(seconds))] : []),
    ];
    show(null, [verdict, bar, h('dl', { className: 'breakdown' }, ...rows), h('p', { className: 'stamp' }, t('result.calculatedAt', { local: moment(at), server: serverMoment(at) }))]);
}

function calculate(event) {
    event.preventDefault();
    const now = Date.now(); // the one moment everything below is counted from
    tidy(el('have'));
    const onHand = typedOre();
    if (onHand === null) return show(t('error.number'));
    const percent = reduction();
    if (percent === null) return show(t('error.percent'));
    const level = furnaceLevel();
    const base = upgradeOre(level);
    if (base === null) return show(t('error.maxLevel', { level }));
    const saved = { have: onHand, need: reducedCost(base, percent), base, reduction: percent, level, perHour: production(), at: now };
    localStorage.setItem(SAVED_KEY, JSON.stringify(saved));
    render(saved);
}

/** Puts the last calculation back: the Iron Ore field and the result, counted from the moment it was made. */
function restore() {
    const saved = parseSaved(localStorage.getItem(SAVED_KEY));
    if (!saved) return;
    el('have').value = fmt(saved.have);
    render(saved);
}

function clear() {
    stopCountdown();
    localStorage.removeItem(SAVED_KEY);
    el('have').value = '';
    show(null);
    sim.refresh();
    el('have').focus();
}

document.title = t('header.title');
el('title').textContent = t('header.title');
for (const node of document.querySelectorAll('[data-text]')) node.textContent = t(node.dataset.text);

el('mines').replaceChildren(...mines.map(({ tile }) => tile));
const savedMines = parseMines(localStorage.getItem(MINES_KEY));
mines.forEach(({ select }, i) => (select.value = savedMines[i]));
for (const { select } of mines) {
    select.addEventListener('change', () => {
        localStorage.setItem(MINES_KEY, JSON.stringify(mineLevels()));
        showMines();
        sim.refresh();
    });
}
el('bonus-label').textContent = t('field.bonus', { n: fmt(BONUS_ORE_PER_HOUR) });
el('bonus').checked = localStorage.getItem(BONUS_KEY) === '1';
el('bonus').addEventListener('change', () => {
    localStorage.setItem(BONUS_KEY, el('bonus').checked ? '1' : '0');
    showMines();
    sim.refresh();
});

const savedReduction = parsePercent(localStorage.getItem(REDUCTION_KEY) ?? '') ?? 0;
el('reduction').value = savedReduction > 0 ? savedReduction.toFixed(1) : '';
el('reduction').addEventListener('input', () => {
    showCost();
    sim.refresh();
});
el('reduction').addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    el('reduction').value = stepPercent(reduction() ?? 0, event.key === 'ArrowUp' ? 1 : -1).toFixed(1);
    el('reduction').dispatchEvent(new Event('input'));
    el('reduction').dispatchEvent(new Event('change'));
});
el('reduction').addEventListener('change', () => {
    const percent = reduction();
    if (percent === null) return;
    el('reduction').value = percent > 0 ? percent.toFixed(1) : '';
    localStorage.setItem(REDUCTION_KEY, String(percent));
});

el('level').replaceChildren(...numberOptions(1, MAX_FURNACE_LEVEL));
el('level').lastChild.textContent = `${MAX_FURNACE_LEVEL} (${t('field.max')})`;
el('level').value = parseFurnaceLevel(localStorage.getItem(LEVEL_KEY));
el('level').addEventListener('change', () => {
    localStorage.setItem(LEVEL_KEY, el('level').value);
    showCost();
    sim.refresh();
});

el('clear').addEventListener('click', clear);
el('have').addEventListener('input', () => sim.refresh());
el('have').addEventListener('change', () => tidy(el('have')));
el('form').addEventListener('submit', calculate);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh?.(); // a phone that slept: count the countdown again at once
});
showMines();
showCost();
restore();
const sim = startSim({ t, lang, source: simSource, duration, moment, serverMoment, tidy });
