// The admin page: the scheduled jobs (when they run, in the viewer's own time and in UTC, and what the last run came to; the recurring ones, the home map's scan and Player Watch, every minute, with the switch of those scans)
// what is left of every API key today, with a chart of each key's day (calls left, the soft cap, the pace so far: usage-chart.js), and the day's
// map calls (looks and scans) against their budget, and the deployed version of the Worker, from /api/admin/status. It needs the admin password (shell/nav.js).
// The Worker's side is src/tools/admin/index.js.
import { api, el, h } from '../shell/dom.js';
import { fmt } from '../shell/format.js';
import { loadTexts } from '../shell/i18n.js';
import { nextRun } from './schedule.js';
import { usageModel, usageSvg } from './usage-chart.js';

let t = (key) => key; // set in start(), once the texts are loaded
let lang = 'en';

const moment = (date) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(date));
const localTime = (date) => new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(date);
/** A time on the chart's axis: the hour alone where it is on the hour (1 AM, 02 Uhr), else as usual, so that the labels stay short. */
const axisTime = (ms) => (new Date(ms).getMinutes() === 0 ? new Intl.DateTimeFormat(lang, { hour: 'numeric' }).format(ms) : localTime(new Date(ms)));
const number = (value) => h('td', { className: 'number' }, value === null ? '—' : fmt(value));

/** A table in a box that scrolls sideways on a narrow screen; the head of a column of numbers is aligned like its cells. */
function table(columns, rows) {
    const head = h('tr', {}, ...columns.map((key, i) => h('th', { className: rows[0]?.[i]?.className === 'number' ? 'number' : undefined }, t(key))));
    return h('div', { className: 'scroll' }, h('table', {}, h('thead', {}, head), h('tbody', {}, ...rows.map((cells) => h('tr', {}, ...cells)))));
}

/** What a job's last run came to, in words. */
function result(name, last) {
    if (!last) return h('span', { className: 'muted' }, t('result.never'));
    const parts = [t(`result.${last.state}`)];
    if (last.read !== undefined) parts.push(t({ plunder: 'result.targets', caravanRides: 'result.rides' }[name] ?? 'result.players', { n: last.read }));
    if (last.failed) parts.push(t('result.failed_reads', { n: last.failed }));
    if (last.removed !== undefined) parts.push(t('result.removed', { n: last.removed }));
    if (last.error) parts.push(last.error);
    return h('span', { className: last.state === 'ok' && !last.failed ? 'good' : last.state === 'running' ? '' : 'warn' }, parts.join(' · '));
}

function jobRow({ name, at, last }, now) {
    const moments = at.map((time) => nextRun([time], now));
    return [
        h('td', { className: 'what' }, h('strong', {}, t(`job.${name}.name`)), h('div', { className: 'muted' }, t(`job.${name}.text`))),
        h('td', {}, moments.map(localTime).join(', '), h('div', { className: 'muted' }, `${at.join(', ')} UTC`)),
        h('td', {}, moment(nextRun(at, now))),
        h(
            'td',
            { className: 'what' },
            last ? h('div', {}, moment(last.at)) : null,
            result(name, last),
            ...(last?.failures ?? []).map(({ uid, nick, status, answer }) => h('div', { className: 'muted' }, `${nick ?? uid} (${uid}): ${status || '—'} ${answer}`)),
        ),
    ];
}

/** A recurring job (cron.js `RECURRING`): every minute while its scans are on, the key it uses, whether Player Watch's notifications are, and the last map it handled. */
function recurringRow({ name, on, scans, key, last }) {
    return [
        h('td', { className: 'what' }, h('strong', {}, t(`job.${name}.name`)), h('div', { className: 'muted' }, t(`job.${name}.text`)), h('div', { className: 'muted' }, t(on ? 'jobs.notify_on' : 'jobs.notify_off'))),
        h('td', {}, t('jobs.every_minute'), h('div', { className: 'muted' }, key === null ? t('jobs.key_any') : t('keys.name', { n: key }))),
        h('td', {}, scans ? t('jobs.next_minute') : h('span', { className: 'muted' }, t('jobs.off'))),
        h('td', { className: 'what' }, last ? h('div', {}, moment(last.at)) : null, result(name, last)),
    ];
}

/** The switch of the cron's scans of the home server, both ways: the first click asks again for a few seconds ("Really?"), the second one switches. */
function scansSwitch(scans) {
    const button = h('button', { type: 'button', className: 'switch' }, t(scans ? 'scans.turn_off' : 'scans.turn_on'));
    let timer = null;
    button.addEventListener('click', async () => {
        if (!timer) {
            button.textContent = t(scans ? 'scans.confirm_off' : 'scans.confirm_on');
            button.classList.add('sure');
            timer = setTimeout(() => {
                timer = null;
                button.textContent = t(scans ? 'scans.turn_off' : 'scans.turn_on');
                button.classList.remove('sure');
            }, 4000);
            return;
        }
        clearTimeout(timer);
        button.disabled = true;
        const { status } = await api('PUT', '/api/admin/scans', { on: !scans });
        if (status === 200) return load();
        el('message').textContent = t('error', { status });
        el('message').hidden = false;
        button.disabled = false;
    });
    // a box that is green while the scans run and red while they are off: what the switch decides and what happens when it is off, the state and the button apart
    return h(
        'section',
        { className: `scanbox ${scans ? 'on' : 'off'}` },
        h('div', { className: 'scanbox-label' }, t(scans ? 'scans.label_on' : 'scans.label_off')),
        h(
            'div',
            { className: 'scanbox-body' },
            h(
                'div',
                { className: 'scanbox-text' },
                h('h3', {}, t('scans.title'), ' ', h('span', { className: `pill ${scans ? 'on' : 'off'}` }, t(scans ? 'scans.on' : 'scans.off'))),
                h('p', {}, t('scans.impact')),
                h('p', { className: 'muted' }, t(scans ? 'scans.hint_on' : 'scans.hint_off')),
            ),
            button,
        ),
    );
}

/** A key the scans left out for the day (it answered `pro_required`): the note and the button that takes it back at once, for when its membership was renewed. */
function noProBox(index) {
    const button = h('button', { type: 'button', className: 'link-button' }, t('keys.reset_pro'));
    button.addEventListener('click', async () => {
        button.disabled = true;
        const { status } = await api('POST', '/api/admin/keys/pro', { key: index });
        if (status === 200) return load();
        el('message').textContent = t('error', { status });
        el('message').hidden = false;
        button.disabled = false;
    });
    return h('div', { className: 'warn' }, t('keys.no_pro'), ' ', button);
}

function keyRow(key, index) {
    const { quota } = key;
    return [
        h(
            'td',
            { className: 'what' },
            h('strong', {}, t('keys.name', { n: index + 1 })),
            quota?.patron ? h('span', { className: 'muted' }, ` · ${t('keys.patron')}`) : null,
            key.error ? h('div', { className: 'warn' }, t(`keys.error.${key.error}`)) : null,
            key.noPro ? noProBox(index) : null,
            key.askedAt ? h('div', { className: 'muted' }, t('keys.as_of', { time: localTime(new Date(key.askedAt)) })) : null,
        ),
        number(quota?.remaining ?? null),
        number(quota?.used ?? null),
        number(quota?.limit ?? null),
        number(key.used),
        number(key.left),
    ];
}

/** What the pace of the day comes to, in words (the soft cap and zero as times of day in the viewer's time zone). */
function paceNote(model) {
    const rate = model.ratePerHour === null ? 0 : Math.round(model.ratePerHour);
    const at = (ms) => localTime(new Date(ms));
    const zero = model.zeroAt === null ? '' : ` ${t('usage.zero', { time: at(model.zeroAt) })}`;
    const notes = {
        none: () => t('usage.none'),
        early: () => t('usage.early'),
        reached: () => t('usage.reached') + zero,
        soft: () => t('usage.soft', { rate: fmt(rate), time: at(model.softCapAt) }) + zero,
        safe: () => t('usage.safe', { rate: fmt(rate) }),
    };
    return notes[model.status]();
}

/** One key's day: its title, what the lines are, the chart (drawn at the width it has, so the text keeps its size) and the pace in words. */
function usageBox(key, index, { points }, now) {
    const dayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const input = { points, limit: key.quota?.limit ?? key.budget, budget: key.budget, used: key.used, remaining: key.quota?.remaining ?? null, dayStartMs, nowMs: now.getTime() };
    const plot = h('div', { className: 'plot' });
    let drawn = 0;
    new ResizeObserver(() => {
        const width = Math.round(plot.clientWidth);
        if (width < 200 || width === drawn) return; // not laid out yet, or nothing new
        drawn = width;
        // numbers, times and the escaped texts only
        plot.innerHTML = usageSvg(usageModel({ ...input, width }), { label: t('usage.label', { n: index + 1 }), softCap: t('usage.soft_cap') }, { format: fmt, time: axisTime });
    }).observe(plot);
    const legend = h(
        'div',
        { className: 'legend' },
        h('span', {}, h('i', { className: 'key-line' }), t('usage.left')),
        h('span', {}, h('i', { className: 'key-trend' }), t('usage.trend')),
        h('span', {}, h('i', { className: 'key-cap' }), t('usage.soft_cap')),
    );
    return h('div', { className: 'chartbox' }, h('h3', {}, t('usage.title', { n: index + 1 })), legend, plot, h('p', {}, paceNote(usageModel(input))));
}

/** The day's map calls: the budget and what is used of it, then the last calls, the newest on top. */
function mapsSection({ budget, views, scans, left, recent }) {
    return [
        h('h2', {}, t('maps.title')),
        table(['maps.budget', 'maps.views', 'maps.scans', 'maps.left'], [[number(budget), number(views), number(scans), number(left)]]),
        recent.length
            ? table(['maps.when', 'maps.what', 'maps.server'], [...recent].reverse().map(({ at, what, kid }) => [h('td', {}, moment(at)), h('td', {}, t(`maps.kind.${what}`)), number(kid)]))
            : h('p', { className: 'muted' }, t('maps.none')),
        h('p', { className: 'muted' }, t('maps.note')),
    ];
}

/** The deployed version: its id (what `npm run deploy` prints as `Current Version ID`) and when it was uploaded; nothing where the Worker has none. */
function versionSection(version) {
    if (!version) return [];
    return [
        h('h2', {}, t('version.title')),
        h('p', {}, h('code', { className: 'version' }, version.id), version.uploadedAt ? ` · ${t('version.uploaded', { time: moment(version.uploadedAt) })}` : ''),
        h('p', { className: 'muted' }, t('version.note')),
    ];
}

function render({ jobs, recurring, keys, usage, maps, version }) {
    const now = new Date();
    el('jobs').replaceChildren(
        h('h2', {}, t('jobs.title')),
        table(['jobs.job', 'jobs.runs', 'jobs.next', 'jobs.last'], [...jobs.map((job) => jobRow(job, now)), ...recurring.map(recurringRow)]),
        ...recurring.map(({ scans }) => scansSwitch(scans)),
        h('p', { className: 'muted' }, t('jobs.note')),
    );
    const reset = localTime(nextRun(['00:00'], now));
    el('keys').replaceChildren(
        h('h2', {}, t('keys.title')),
        keys.length
            ? table(['keys.key', 'keys.remaining', 'keys.used', 'keys.limit', 'keys.hub_used', 'keys.hub_left'], keys.map(keyRow))
            : h('p', { className: 'warn' }, t('keys.none')),
        h('p', { className: 'muted' }, t('keys.note', { time: reset })),
        ...(keys.length ? [...keys.map((key, index) => usageBox(key, index, usage[index], now)), h('p', { className: 'muted' }, t('usage.note'))] : []),
    );
    el('maps').replaceChildren(...mapsSection(maps));
    el('version').replaceChildren(...versionSection(version));
}

async function start() {
    const texts = await loadTexts();
    lang = texts.lang;
    t = texts.t;
    document.documentElement.lang = lang;
    document.title = t('title');
    el('title').textContent = t('title');
    await load();
}

async function load() {
    const { status, body } = await api('GET', '/api/admin/status');
    if (status === 200) return render(body);
    // 401 / 403: the masthead's gate says it
    if (status !== 401 && status !== 403) {
        el('message').textContent = t('error', { status });
        el('message').hidden = false;
    }
}

start();
