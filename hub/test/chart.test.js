import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chartModel, chartSvg, nearestIndex } from '../public/shell/chart.js';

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
