import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chartModel, chartSvg, nearestIndex } from '../viewer/chart.js';
import { ageDays, ageHours, fmt, fmtChange, fmtMoment, fmtPower, isHttpsUrl, referenceSeconds } from '../viewer/format.js';
import { LANGUAGES, lookup, pickLanguage, translate } from '../viewer/i18n.js';
import { openPlayer, withOpenPlayer } from '../viewer/url.js';

const VIEWER = fileURLToPath(new URL('../viewer/', import.meta.url));
const read = (name) => readFileSync(join(VIEWER, name), 'utf8');
const dictionary = (code) => JSON.parse(read(`i18n/${code}.json`));
const PLURAL_FORMS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

/** The texts of a dictionary by key; a text with plural forms is one entry whose value is the object. */
function texts(node, prefix = '', out = new Map()) {
    for (const [key, value] of Object.entries(node)) {
        const path = prefix ? `${prefix}.${key}` : key;
        const plural = value !== null && typeof value === 'object' && Object.keys(value).every((form) => PLURAL_FORMS.has(form));
        if (typeof value === 'string' || plural) out.set(path, value);
        else texts(value, path, out);
    }
    return out;
}

const placeholders = (value) =>
    [...new Set(Object.values(typeof value === 'string' ? { text: value } : value).flatMap((text) => text.match(/\{\w+\}/g) ?? []))].sort();

test('every language file has the same texts in the same order, with the same placeholders', () => {
    const english = texts(dictionary('en'));
    assert.deepEqual(readdirSync(join(VIEWER, 'i18n')).sort(), LANGUAGES.map(([code]) => `${code}.json`).sort());
    for (const [code] of LANGUAGES) {
        const other = texts(dictionary(code));
        assert.deepEqual([...other.keys()], [...english.keys()], `${code}: keys and their order`);
        for (const [key, value] of english) assert.deepEqual(placeholders(other.get(key)), placeholders(value), `${code}: ${key}`);
    }
});

test('a text with plural forms has the forms its language needs', () => {
    for (const [code] of LANGUAGES) {
        const needed = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
        for (const [key, value] of texts(dictionary(code))) {
            if (typeof value === 'string') continue;
            for (const form of needed) assert.ok(form in value, `${code}: ${key} lacks "${form}"`);
        }
    }
});

/**
 * The text of an HTML document outside its tags and comments, and without the contents of `script`, `style` and `title`.
 * A scan, not a regex clean-up: nothing is removed and then trusted, so no fragment can be glued together by the removal.
 */
function textOutsideTags(html) {
    const rawText = ['script', 'style', 'title'];
    let text = '';
    let index = 0;
    while (index < html.length) {
        const open = html.indexOf('<', index);
        if (open < 0) return text + html.slice(index);
        text += html.slice(index, open);
        if (html.startsWith('<!--', open)) {
            const end = html.indexOf('-->', open + 4);
            index = end < 0 ? html.length : end + 3;
            continue;
        }
        const close = html.indexOf('>', open);
        if (close < 0) return text; // a tag that never ends: nothing after it is text
        const name = /^<(\/?)([a-z][a-z0-9-]*)/i.exec(html.slice(open, close));
        index = close + 1;
        if (name && !name[1] && rawText.includes(name[2].toLowerCase())) {
            const end = html.toLowerCase().indexOf(`</${name[2].toLowerCase()}`, index);
            index = end < 0 ? html.length : end; // their content isn't text of the page; the loop reads their closing tag next
        }
    }
    return text;
}

test('the text scan finds the text of a page and nothing else', () => {
    assert.equal(textOutsideTags('<p class="a">hi <b>there</b></p>'), 'hi there');
    assert.equal(textOutsideTags('<title>t</title><style>a > b { }</style><script>if (a < b) {}</script><!-- c <b>x</b> --><p>x</p>'), 'x');
    assert.equal(textOutsideTags('<!doctype html><html lang="en"><body></body></html>'), '');
    // glued-together tags are the case a regex clean-up gets wrong: here what is not inside a tag is simply read as text
    assert.equal(textOutsideTags('<scr<script>ipt>alert(1)</script>'), 'ipt>alert(1)');
    assert.equal(textOutsideTags('text <unterminated'), 'text ');
});

test('every text the page uses is in English; the page itself has no text of its own', () => {
    const english = dictionary('en');
    const used = new Set([...read('app.js').matchAll(/\bt\('([\w.]+)'/g)].map((match) => match[1]));
    for (const [, key] of read('index.html').matchAll(/data-i18n="([\w.]+)"/g)) used.add(key);
    assert.ok(used.size > 30);
    for (const key of used) assert.notEqual(lookup(english, key), undefined, `missing text: ${key}`);
    // the keys that are used only through a computed name
    for (const key of ['change.up', 'change.down', 'col.nth.first', 'col.nth.second', 'col.nth.third', 'detail.strongest.first', 'detail.strongest.second', 'detail.strongest.third']) {
        assert.notEqual(lookup(english, key), undefined, key);
    }

    assert.equal(textOutsideTags(read('index.html')).trim(), '', 'index.html must hold no text; it comes from i18n/*.json');
});

test('the page script is valid JavaScript', () => {
    for (const file of ['app.js', 'chart.js', 'format.js', 'i18n.js', 'url.js']) {
        const result = spawnSync(process.execPath, ['--check', join(VIEWER, file)], { encoding: 'utf8' });
        assert.equal(result.status, 0, `${file}: ${result.stderr}`);
    }
});

test('pickLanguage takes a saved choice, else the first supported browser language, else English', () => {
    assert.equal(pickLanguage('de', ['ru']), 'de');
    assert.equal(pickLanguage('xx', ['fr-CH', 'ru-RU']), 'ru');
    assert.equal(pickLanguage(null, ['fr']), 'en');
    assert.equal(pickLanguage(null, undefined), 'en');
});

test('translate fills placeholders, picks plural forms, falls back to English and then to the key', () => {
    const dicts = {
        en: { a: 'Hello {name}', n: { one: '{n} day', other: '{n} days' }, only: 'English only' },
        ru: { n: { one: '{n} день', few: '{n} дня', many: '{n} дней', other: '{n} дня' } },
    };
    assert.equal(translate(dicts, 'en', 'a', { name: 'Anna' }), 'Hello Anna');
    assert.equal(translate(dicts, 'en', 'a'), 'Hello {name}');
    assert.equal(translate(dicts, 'en', 'n', { n: 1 }), '1 day');
    assert.equal(translate(dicts, 'en', 'n', { n: 5 }), '5 days');
    assert.deepEqual([1, 3, 5, 21].map((n) => translate(dicts, 'ru', 'n', { n })), ['1 день', '3 дня', '5 дней', '21 день']);
    assert.equal(translate(dicts, 'ru', 'only'), 'English only');
    assert.equal(translate(dicts, 'ru', 'nothing'), 'nothing');
});

test('numbers are written with apostrophe thousands and short mights', () => {
    assert.equal(fmt(94_150_367), "94'150'367");
    assert.equal(fmt(999), '999');
    assert.equal(fmtPower(34_826_194), '34.8M');
    assert.equal(fmtPower(1_250_000_000), '1.25B');
    assert.equal(fmtPower(12_500), '12.5K');
    assert.equal(fmtPower(null), '—');
    assert.equal(fmtChange(2_100_000), '+2.1M');
    assert.equal(fmtChange(-400_000), '−400.0K');
    assert.equal(fmtChange(0), '±0');
    assert.equal(fmtChange(null), '');
});

test('the open player is read from the address: a digit string, or null; of several the first counts', () => {
    assert.equal(openPlayer('?player=118101311615'), '118101311615');
    assert.equal(openPlayer('?x=1&player=abc,7,12'), '7', 'an older link with several: the first valid one');
    assert.equal(openPlayer(''), null);
    assert.equal(openPlayer('?player='), null);
    assert.equal(openPlayer('?player=javascript:alert(1),<b>,%22'), null);
});

test('the open player is put into the address, which keeps everything else', () => {
    assert.equal(withOpenPlayer('https://x.github.io/repo/squads/', '1'), 'https://x.github.io/repo/squads/?player=1');
    assert.equal(withOpenPlayer('https://x.github.io/squads/?player=1,22&lang=de#top', '22'), 'https://x.github.io/squads/?lang=de&player=22#top');
    assert.equal(withOpenPlayer('https://x.github.io/squads/?player=1', null), 'https://x.github.io/squads/');
    assert.equal(withOpenPlayer('https://x.github.io/squads/?a=b%20c&player=1', null), 'https://x.github.io/squads/?a=b%20c');
});

test('only https links are loaded as pictures', () => {
    assert.equal(isHttpsUrl('https://phs-image.globallap.com/V1_ASTC6_1_2.jpg'), true);
    for (const bad of [null, undefined, 42, '', 'http://x/a.jpg', 'javascript:alert(1)', 'data:image/png;base64,AA', '//x/a.jpg', 'https://x/a b.jpg', 'https://x/"onerror=1']) {
        assert.equal(isHttpsUrl(bad), false, String(bad));
    }
});

test('the age of a sighting is in whole days, never negative; the reference is the fetch time', () => {
    assert.equal(ageDays(0, 86400 * 3 + 5), 3);
    assert.equal(ageDays(100, 50), 0);
    assert.equal(ageHours(0, 3600 * 22 + 59), 22);
    assert.equal(ageHours(0, 3599), 0);
    assert.equal(ageHours(100, 50), 0);
    assert.equal(referenceSeconds({ fetchedAt: '2026-12-04T03:30:00Z', date: '2026-12-04' }), Date.parse('2026-12-04T03:30:00Z') / 1000);
    assert.equal(referenceSeconds({ fetchedAt: null, date: '2026-12-04' }), Date.parse('2026-12-04T23:59:59Z') / 1000);
});

test('a chart has a line per run without a gap, markers for lone points, and end labels that do not overlap', () => {
    const model = chartModel({
        dates: ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'],
        series: [
            { key: 'a', label: 'A', className: 's1', endLabel: '1', values: [10, 20, null, 30] },
            { key: 'b', label: 'B', className: 's2', endLabel: '2', values: [10, 20, 25, 30] },
        ],
        format: String,
    });
    assert.deepEqual(model.series[0].segments.map((segment) => segment.length), [2, 1]);
    assert.equal(model.series[1].segments.length, 1);
    const [first, second] = model.endLabels;
    assert.ok(second.y - first.y >= 13, 'labels at the same height are pushed apart');
    assert.equal(nearestIndex(model, model.xs[2] + 1), 2);
    assert.equal(nearestIndex(model, 0), 0);

    const svg = chartSvg(model, 'Total <"might">');
    assert.match(svg, /^<svg class="chart"/);
    assert.match(svg, /aria-label="Total &lt;&quot;might&quot;&gt;"/);
    assert.equal(svg.match(/<path class="line s1"/g).length, 1); // the lone point has no line
    assert.equal(svg.match(/<circle class="dot s1"/g).length, 3);
});

test('a mixed day gets a hollow marker even among many days, and the lines into and out of it are dashed', () => {
    const dates = Array.from({ length: 50 }, (_, index) => `2026-${index < 30 ? '11' : '12'}-${String((index % 30) + 1).padStart(2, '0')}`);
    const mixed = dates.map((_, index) => index === 10);
    const svg = chartSvg(chartModel({ dates, mixed, series: [{ key: 'a', label: 'A', className: 's1', values: dates.map((_, index) => index) }] }), 'x');
    assert.equal(svg.match(/<circle/g).length, 1, 'no marker for the other days, as there are more than 40');
    assert.match(svg, /<circle class="dot s1 hollow"/);
    assert.equal(svg.match(/<path class="line s1 mixed"/g).length, 1);
    assert.equal(svg.match(/<path class="line s1"/g).length, 2, 'solid before and after');
    const plain = chartSvg(chartModel({ dates, series: [{ key: 'a', label: 'A', className: 's1', values: dates.map((_, index) => index) }] }), 'x');
    assert.doesNotMatch(plain, /mixed|hollow/);
});

test('a chart of a single day centres its point; with no value there is no chart', () => {
    const model = chartModel({ dates: ['2026-12-01'], series: [{ key: 'a', label: 'A', className: 's1', values: [5] }] });
    assert.equal(model.xs[0], (model.plot.left + model.plot.right) / 2);
    assert.equal(chartModel({ dates: ['2026-12-01'], series: [{ key: 'a', label: 'A', className: 's1', values: [null] }] }), null);
});

test('the x axis labels the first and the last day and, as the width allows, days in between, never too close together', () => {
    const dates = Array.from({ length: 90 }, (_, index) => new Date(Date.UTC(2026, 8, 1 + index)).toISOString().slice(0, 10));
    const ticks = (width) => chartModel({ dates, series: [{ key: 'a', label: 'A', className: 's1', values: dates.map((_, index) => index) }], width }).xTicks;

    const wide = ticks(1060);
    assert.ok(wide.length >= 6, 'a wide chart has several dates');
    assert.deepEqual([wide[0].text, wide[0].anchor, wide.at(-1).text, wide.at(-1).anchor], [dates[0], 'start', dates.at(-1), 'end']);
    assert.ok(wide.slice(1, -1).every((tick) => tick.anchor === 'middle'));
    for (let index = 1; index < wide.length; index++) assert.ok(wide[index].x - wide[index - 1].x >= 60, 'labels are apart');
    assert.ok(wide.every((tick) => dates.includes(tick.text)), 'only days that exist');

    const narrow = ticks(330);
    assert.ok(narrow.length >= 2 && narrow.length < wide.length, 'a narrow chart has fewer');
    assert.equal(chartModel({ dates: ['2026-12-01'], series: [{ key: 'a', label: 'A', className: 's1', values: [1] }] }).xTicks.length, 1);
    assert.match(chartSvg(chartModel({ dates, series: [{ key: 'a', label: 'A', className: 's1', values: dates.map((_, index) => index) }], width: 1060 }), 'x'), /text-anchor="middle">2026-/);
});

test('an inverted chart (a place) has the best place on top', () => {
    const model = chartModel({
        dates: ['2026-12-01', '2026-12-02'],
        series: [{ key: 'p', label: 'Place', className: 's1', values: [1, 9] }],
        invert: true,
    });
    const [best, worst] = model.series[0].points;
    assert.ok(best.y < worst.y);
    assert.deepEqual(model.ticks.map((tick) => tick.text), ['1', '5', '9']);
});

test('a moment is written as local date and time in the language', () => {
    const text = fmtMoment('2026-12-04T21:21:38Z', 'en');
    assert.match(text, /2026/);
    assert.match(text, /\d{1,2}:\d{2}/);
    assert.notEqual(fmtMoment('2026-12-04T21:21:38Z', 'de'), text);
});
