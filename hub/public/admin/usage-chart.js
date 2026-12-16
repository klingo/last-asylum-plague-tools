// The admin page's chart of one API key's day (pure, no DOM: test/admin/usage-chart.test.js imports it in Node): how many calls the tracker says
// are left, from 00:00 UTC (the key's reset) to the end of the day, as a step line (it drops when a call is counted), the soft cap as a dashed
// horizontal line and the pace of the day so far continued as a dotted trendline. `usageModel` is the geometry and the numbers (when the pace
// reaches the soft cap and zero), `usageSvg` the markup; the page puts the texts and the times of day in. The look is shell/chart.css and the
// page's style.css. One axis, 0 to the key's limit.
import { MARGIN } from '../shell/chart.js';

export const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
// The pace of the day is shown only once there is enough to go on: this long into the day and this many calls.
export const TREND_MIN_MS = 30 * 60_000;
export const TREND_MIN_CALLS = 20;
const NARROW = 420; // under this many px of plot, a time is labelled every 6 hours, else every 4

const px = (value) => value.toFixed(1);

/**
 * The key's day. `points` are the log's `[at, used, remaining]` (`remaining` null where the tracker had not said yet; then the value follows
 * the change in `used`), `limit` the key's daily limit (the budget where the tracker could not be asked), `budget` what this site may use of
 * it, `used` what it has used today, `remaining` the tracker's last count (only for a day without points), `dayStartMs` 00:00 UTC, `nowMs`.
 * Returns the geometry and:
 *   `left`, the value now; `stopLevel`, the value at which this site stops using the key (what is left now less what the site may still use: the
 *   soft cap in "left" terms; it moves down when the key is used from outside too); `status`: `none` (no call today), `early` (not enough
 *   for a pace), `reached` (the soft cap is reached), `soft` (the pace reaches it before the reset) or `safe`; `ratePerHour`, `softCapAt`
 *   and `zeroAt` (ms, null where the pace doesn't get there before the reset).
 */
export function usageModel({ points, limit, budget, used, remaining = null, dayStartMs, nowMs, width = 640, height = 190 }) {
    const top = Math.max(1, limit);
    const dayEndMs = dayStartMs + DAY_MS;
    const steps = [{ at: dayStartMs, left: top, used: 0 }];
    for (const [at, usedThen, remainingThen] of points) {
        const before = steps.at(-1);
        const left = remainingThen ?? Math.max(0, before.left - (usedThen - before.used));
        steps.push({ at: Math.min(Math.max(at, dayStartMs), nowMs), left, used: usedThen });
    }
    const left = points.length ? steps.at(-1).left : (remaining ?? top);
    const usedNow = points.length ? steps.at(-1).used : used;
    const stopLevel = Math.max(0, left - Math.max(0, budget - usedNow));

    const calls = Math.max(0, top - left);
    const elapsed = Math.max(0, nowMs - dayStartMs);
    const ratePerHour = elapsed >= TREND_MIN_MS && calls >= TREND_MIN_CALLS ? calls / (elapsed / HOUR_MS) : null;
    const reach = (level) => (ratePerHour && left > level ? nowMs + ((left - level) / ratePerHour) * HOUR_MS : null);
    const within = (at) => (at !== null && at < dayEndMs ? at : null);
    const softCapAt = within(reach(stopLevel));
    const zeroAt = within(reach(0));
    const status = calls === 0 ? 'none' : left <= stopLevel ? 'reached' : ratePerHour === null ? 'early' : softCapAt !== null ? 'soft' : 'safe';

    const inner = { width: width - MARGIN.left - MARGIN.right, height: height - MARGIN.top - MARGIN.bottom };
    const x = (at) => MARGIN.left + ((at - dayStartMs) / DAY_MS) * inner.width;
    const y = (value) => MARGIN.top + (1 - value / top) * inner.height;

    // the step line: level until the next call, then down; ending level at now
    const line = [[x(steps[0].at), y(steps[0].left)]];
    for (const step of steps.slice(1)) line.push([x(step.at), line.at(-1)[1]], [x(step.at), y(step.left)]);
    line.push([x(nowMs), line.at(-1)[1]]);
    // the trend: from now at the pace of the day, to zero or the end of the day
    let trend = null;
    if (ratePerHour) {
        const endAt = Math.min(dayEndMs, zeroAt ?? dayEndMs);
        trend = [[x(nowMs), y(left)], [x(endAt), y(Math.max(0, left - ratePerHour * ((endAt - nowMs) / HOUR_MS)))]];
    }
    const every = (inner.width < NARROW ? 6 : 4) * HOUR_MS;
    const xTicks = [];
    for (let at = dayStartMs; at <= dayEndMs; at += every) xTicks.push({ x: x(at), at });
    return {
        width,
        height,
        limit: top,
        left,
        stopLevel,
        status,
        ratePerHour,
        softCapAt,
        zeroAt,
        line,
        trend,
        now: { x: x(nowMs), y: y(left) },
        capY: y(stopLevel),
        ticks: [0, top / 2, top].map((value) => ({ y: y(value), value })),
        xTicks,
        plot: { left: MARGIN.left, right: width - MARGIN.right, top: MARGIN.top, bottom: height - MARGIN.bottom },
    };
}

const utcTime = (at) => new Date(at).toISOString().slice(11, 16);

/**
 * The chart's markup. `texts`: `label` (its accessible name), `softCap` (what the dashed line is called); `format` writes a number, `time` a
 * moment as a time of day (the page's own time zone; UTC by default). Plain text only, escaped here.
 */
export function usageSvg(model, { label, softCap }, { format = String, time = utcTime } = {}) {
    const { plot } = model;
    const path = (list) => list.map(([x, y], index) => `${index ? 'L' : 'M'}${px(x)} ${px(y)}`).join('');
    const out = [`<svg class="chart usage" viewBox="0 0 ${model.width} ${model.height}" role="img" aria-label="${escapeAttr(label)}">`];
    for (const tick of model.ticks) {
        out.push(`<line class="grid" x1="${plot.left}" x2="${plot.right}" y1="${px(tick.y)}" y2="${px(tick.y)}"/>`);
        out.push(`<text class="axis" x="${plot.left - 8}" y="${px(tick.y + 4)}" text-anchor="end">${escapeText(format(tick.value))}</text>`);
    }
    model.xTicks.forEach((tick, index) => {
        const anchor = index === 0 ? 'start' : index === model.xTicks.length - 1 ? 'end' : 'middle';
        out.push(`<text class="axis" x="${px(tick.x)}" y="${model.height - 6}" text-anchor="${anchor}">${escapeText(time(tick.at))}</text>`);
    });
    out.push(`<line class="cap" x1="${plot.left}" x2="${plot.right}" y1="${px(model.capY)}" y2="${px(model.capY)}"/>`);
    out.push(`<text class="cap-label" x="${plot.right - 4}" y="${px(model.capY - 5)}" text-anchor="end">${escapeText(`${softCap} · ${format(model.stopLevel)}`)}</text>`);
    if (model.trend) out.push(`<path class="trend" d="${path(model.trend)}"/>`);
    out.push(`<path class="line s1" d="${path(model.line)}"/>`);
    out.push(`<circle class="dot s1" cx="${px(model.now.x)}" cy="${px(model.now.y)}" r="4"/>`);
    out.push(`<text class="end s1" x="${px(model.now.x)}" y="${px(model.now.y - 8)}" text-anchor="${model.now.x > plot.right - 40 ? 'end' : 'start'}">${escapeText(format(model.left))}</text>`);
    out.push('</svg>');
    return out.join('');
}

function escapeText(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(text) {
    return escapeText(text).replace(/"/g, '&quot;');
}
