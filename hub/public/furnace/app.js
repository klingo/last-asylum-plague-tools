// The Furnace Upgrade: the Iron Ore you have, the Iron Ore the upgrade needs and the Iron Ore you get per hour go in; one
// button takes the local time of that moment and shows what is missing, how long it takes and when it is there, on the local
// clock and on the game's (server time) (calc.js).
// An amount may be typed short (82.5k, 1.2m); a field shows its amount with thousands (82'500) once it is left. The three amounts
// and the moment of the calculation are kept in localStorage (`furnace_last`) and the result is shown again on a reload, counted from
// that moment, so the finish time stays right; Clear empties the fields, the result and that storage. Nothing is sent. Every text comes from i18n/<language>.json; the language is the masthead's (shell/nav.js).
import { h } from '../shell/dom.js';
import { durationParts, fmt } from '../shell/format.js';
import { loadTexts } from '../shell/i18n.js';
import { SERVER_OFFSET_HOURS } from '../caravans/format.js';
import { furnaceEta, parseAmount, parseSaved } from './calc.js';

const SAVED_KEY = 'furnace_last';

const el = (id) => document.getElementById(id);
const { lang, t } = await loadTexts();

const duration = (seconds) => durationParts(seconds).map(([unit, n]) => t(`duration.${unit}`, { n })).join(' ');
const stamp = (options) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', ...options });
const localFormat = stamp({});
const serverFormat = stamp({ timeZone: 'UTC' }); // fed the moment shifted to the game's clock (UTC−2), so it reads as server time
const moment = (ms) => localFormat.format(new Date(ms));
const serverMoment = (ms) => serverFormat.format(new Date(ms + SERVER_OFFSET_HOURS * 3_600_000));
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

/** Shows the result of the amounts counted from `now` (ms). */
function render({ have, need, perHour }, now) {
    const { missing, seconds, readyAt } = furnaceEta({ have, need, perHour, now });
    if (missing === 0) return show(t('result.enough'));
    if (seconds === null) return show(t('result.never', { missing: fmt(missing) }));
    show(null, [
        row(t('result.now'), moment(now)),
        row(t('result.missing'), fmt(missing)),
        row(t('result.takes'), duration(seconds)),
        row(t('result.ready'), moment(readyAt), 'ready'),
        row(t('result.readyServer'), serverMoment(readyAt), 'ready'),
    ]);
}

function calculate(event) {
    event.preventDefault();
    const now = Date.now(); // the one moment everything below is counted from
    FIELDS.forEach(tidy);
    const amounts = { have: parseAmount(el('have').value), need: parseAmount(el('need').value), perHour: parseAmount(el('rate').value) };
    if (Object.values(amounts).includes(null)) return show(t('error.number'));
    localStorage.setItem(SAVED_KEY, JSON.stringify({ ...amounts, at: now }));
    render(amounts, now);
}

/** Puts the last calculation back: the fields and the result, counted from the moment it was made. */
function restore() {
    const saved = parseSaved(localStorage.getItem(SAVED_KEY));
    if (!saved) return;
    el('have').value = fmt(saved.have);
    el('need').value = fmt(saved.need);
    el('rate').value = fmt(saved.perHour);
    render(saved, saved.at);
}

function clear() {
    localStorage.removeItem(SAVED_KEY);
    for (const input of FIELDS) input.value = '';
    show(null);
    el('have').focus();
}

document.title = t('header.title');
el('title').textContent = t('header.title');
for (const [id, key] of [['have', 'have'], ['need', 'need'], ['rate', 'rate']]) el(`${id}-label`).textContent = t(`field.${key}`);
el('go').textContent = t('calculate');
el('clear').textContent = t('clear');
el('clear').addEventListener('click', clear);
for (const input of FIELDS) input.addEventListener('change', () => tidy(input));
el('form').addEventListener('submit', calculate);
restore();
