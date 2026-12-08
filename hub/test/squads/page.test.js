import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chartModel, chartSvg, nearestIndex } from '../../public/squads/chart.js';
import { ageDays, ageHours, fmt, fmtChange, fmtMoment, fmtPower, isHttpsUrl, referenceSeconds } from '../../public/squads/format.js';
import { openPlayer, withOpenPlayer } from '../../public/squads/url.js';
import { lookup } from '../../public/shell/i18n.js';

const PUBLIC = fileURLToPath(new URL('../../public/squads/', import.meta.url));
const read = (file) => readFileSync(join(PUBLIC, file), 'utf8');
const dictionary = (code) => JSON.parse(read(`i18n/${code}.json`));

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

test('every text key the page uses exists', () => {
    const used = new Set([...read('app.js').matchAll(/\bt\('([\w.]+)'/g)].map((match) => match[1]));
    assert.ok(used.size > 30);
    // and the keys that are used only through a computed name
    for (const key of ['change.up', 'change.down', 'col.nth.first', 'col.nth.second', 'col.nth.third', 'detail.strongest.first', 'detail.strongest.second', 'detail.strongest.third']) used.add(key);
    for (const key of used) assert.notEqual(lookup(dictionary('en'), key), undefined, `missing text: ${key}`);
});
