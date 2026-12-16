import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY_MS, TREND_MIN_CALLS, TREND_MIN_MS, usageModel, usageSvg } from '../../public/admin/usage-chart.js';

const START = Date.parse('2026-12-08T00:00:00Z');
const HOUR = 3_600_000;
const at = (hours) => START + hours * HOUR;
const base = { limit: 2000, budget: 1900, used: 0, dayStartMs: START, width: 640, height: 190 };

/** `n` calls spread evenly over the first `hours` of the day, the tracker counting every one. */
const evenly = (n, hours) => Array.from({ length: n }, (_, i) => [at(((i + 1) / n) * hours), i + 1, 2000 - (i + 1)]);

test('a day with no call is the full limit, with the soft cap under it and no pace', () => {
    const model = usageModel({ ...base, points: [], nowMs: at(5) });
    assert.deepEqual([model.left, model.stopLevel, model.status, model.ratePerHour, model.trend], [2000, 100, 'none', null, null]);
    assert.equal(model.line.length, 2); // from 00:00 to now, flat
});

test('the line starts at the limit and takes the tracker’s count where it has one, else follows the calls', () => {
    const model = usageModel({ ...base, points: [[at(1), 1, 1990], [at(2), 2, null], [at(3), 5, null]], nowMs: at(4), used: 5 });
    assert.equal(model.left, 1986); // 1990, then 1 and then 3 more calls with no count from the tracker
    const [first] = model.line;
    assert.ok(first[0] < model.line.at(-1)[0] && first[1] < model.line.at(-1)[1]); // it ends lower, to the right
    const ys = model.line.map(([, y]) => y);
    assert.deepEqual(ys, [...ys].sort((a, b) => a - b)); // and never goes back up
});

test('the soft cap is where this site stops: what is left less what it may still use, so outside use moves it', () => {
    const own = usageModel({ ...base, points: [[at(1), 100, 1900]], nowMs: at(2), used: 100 });
    assert.equal(own.stopLevel, 100); // 2000 - 1900
    const outside = usageModel({ ...base, points: [[at(1), 100, 1850]], nowMs: at(2), used: 100 }); // 50 more used from outside
    assert.equal(outside.stopLevel, 50); // the site may still use 1800 of the 1850
    const mostly = usageModel({ ...base, points: [[at(1), 100, 1700]], nowMs: at(2), used: 100 }); // 200 from outside: the key itself runs out first
    assert.equal(mostly.stopLevel, 0);
});

test('the pace is the average of the day so far, and says when the soft cap and zero are reached', () => {
    // 600 calls in the first 6 hours: 100 an hour; 1400 left; the soft cap (1900 may be used, 600 are) at 1300 calls more
    const model = usageModel({ ...base, points: evenly(600, 6), nowMs: at(6), used: 600 });
    assert.equal(model.ratePerHour, 100);
    assert.equal(model.left, 1400);
    assert.equal(model.stopLevel, 100);
    assert.equal(model.status, 'soft');
    assert.equal(model.softCapAt, at(6 + 13)); // 1300 calls at 100 an hour
    assert.equal(model.zeroAt, at(6 + 14));
    assert.ok(model.trend && model.trend[0][0] < model.trend[1][0]);
});

test('a pace that lasts until the reset is safe, and no pace is shown before there is enough to go on', () => {
    const slow = usageModel({ ...base, points: evenly(240, 12), nowMs: at(12), used: 240 }); // 20 an hour
    assert.deepEqual([slow.status, slow.softCapAt, slow.zeroAt], ['safe', null, null]);
    assert.ok(slow.trend); // still drawn, to the end of the day
    assert.equal(Math.round(slow.trend[1][0]), Math.round(slow.plot.right));
    const early = usageModel({ ...base, points: evenly(TREND_MIN_CALLS - 1, 2), nowMs: at(2), used: TREND_MIN_CALLS - 1 });
    assert.deepEqual([early.status, early.ratePerHour, early.trend], ['early', null, null]);
    const soon = usageModel({ ...base, points: evenly(TREND_MIN_CALLS, 0.2), nowMs: START + TREND_MIN_MS - 1000, used: TREND_MIN_CALLS });
    assert.equal(soon.ratePerHour, null); // under 30 minutes into the day
    const enough = usageModel({ ...base, points: evenly(TREND_MIN_CALLS, 0.2), nowMs: START + TREND_MIN_MS, used: TREND_MIN_CALLS });
    assert.ok(enough.ratePerHour > 0);
});

test('a key at its soft cap says so; the trend stops at zero when that comes before the end of the day', () => {
    const reached = usageModel({ ...base, points: [[at(8), 1900, 100]], nowMs: at(9), used: 1900 });
    assert.deepEqual([reached.status, reached.softCapAt], ['reached', null]);
    const fast = usageModel({ ...base, points: evenly(1500, 6), nowMs: at(6), used: 1500 }); // 250 an hour: zero 2 hours on
    assert.equal(fast.zeroAt, at(8));
    assert.ok(fast.trend[1][0] < fast.plot.right);
});

test('the chart is markup of numbers and escaped texts only', () => {
    const model = usageModel({ ...base, points: evenly(100, 3), nowMs: at(3), used: 100 });
    const svg = usageSvg(model, { label: 'a "b" <c> & d', softCap: '<i>Soft cap</i>' }, { format: (n) => `${n}#`, time: () => '<t>' });
    assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'));
    assert.ok(svg.includes('aria-label="a &quot;b&quot; &lt;c&gt; &amp; d"'));
    assert.ok(!/<(?!\/?(?:svg|line|text|path|circle)\b)/.test(svg), 'no other markup got in');
    for (const part of ['class="line s1"', 'class="trend"', 'class="cap"', '2000#', '&lt;i&gt;Soft cap&lt;/i&gt; · 100#']) assert.ok(svg.includes(part), part);
    assert.ok(!usageSvg(usageModel({ ...base, points: [], nowMs: at(1) }), { label: 'x', softCap: 'y' }).includes('class="trend"')); // no pace, no trend
});

test('the time axis runs over the UTC day, every 4 hours (6 on a narrow chart)', () => {
    const wide = usageModel({ ...base, points: [], nowMs: at(1) });
    assert.equal(wide.xTicks.length, 7);
    assert.equal(wide.xTicks.at(-1).at, START + DAY_MS);
    assert.equal(usageModel({ ...base, points: [], nowMs: at(1), width: 360 }).xTicks.length, 5);
});
