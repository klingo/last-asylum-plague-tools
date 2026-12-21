// The Furnace Upgrade: the Iron Ore you have, the Iron Ore the upgrade needs and the Iron Ore you get per hour go in; one
// button takes the local time of that moment and shows what is missing, how long it takes and when it is there (calc.js).
// An amount may be typed short (82.5k, 1.2m); a field shows its amount with thousands (82'500) once it is left. Nothing is sent or saved. Every text comes from i18n/<language>.json; the language is the masthead's (shell/nav.js).
import { h } from '../shell/dom.js';
import { durationParts, fmt } from '../shell/format.js';
import { loadTexts } from '../shell/i18n.js';
import { furnaceEta, parseAmount } from './calc.js';

const el = (id) => document.getElementById(id);
const { lang, t } = await loadTexts();

const duration = (seconds) => durationParts(seconds).map(([unit, n]) => t(`duration.${unit}`, { n })).join(' ');
const moment = (ms) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
const row = (label, value, className) => h('div', { className }, h('dt', {}, label), h('dd', {}, value));

function show(message, rows = []) {
    el('message').hidden = !message;
    el('message').textContent = message ?? '';
    el('result').hidden = rows.length === 0;
    el('result').replaceChildren(...rows);
}

const FIELDS = ['have', 'need', 'rate'].map(el);

/** Shows a field's amount in the site's number style (82.5k becomes 82'500); text that isn't an amount stays as typed. */
function tidy(input) {
    const amount = parseAmount(input.value);
    if (amount !== null) input.value = fmt(amount);
}

function calculate(event) {
    event.preventDefault();
    const now = Date.now(); // the one moment everything below is counted from
    FIELDS.forEach(tidy);
    const have = parseAmount(el('have').value);
    const need = parseAmount(el('need').value);
    const perHour = parseAmount(el('rate').value);
    if (have === null || need === null || perHour === null) return show(t('error.number'));
    const { missing, seconds, readyAt } = furnaceEta({ have, need, perHour, now });
    if (missing === 0) return show(t('result.enough'));
    if (seconds === null) return show(t('result.never', { missing: fmt(missing) }));
    show(null, [
        row(t('result.now'), moment(now)),
        row(t('result.missing'), fmt(missing)),
        row(t('result.takes'), duration(seconds)),
        row(t('result.ready'), moment(readyAt), 'ready'),
    ]);
}

document.title = t('header.title');
el('title').textContent = t('header.title');
for (const [id, key] of [['have', 'have'], ['need', 'need'], ['rate', 'rate']]) el(`${id}-label`).textContent = t(`field.${key}`);
el('go').textContent = t('calculate');
for (const input of FIELDS) input.addEventListener('change', () => tidy(input));
el('form').addEventListener('submit', calculate);
