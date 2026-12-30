// The line charts of the pages (a player's details on the squad ranking and on the world ranks), as SVG markup (pure, no DOM:
// test/chart.test.js imports it in Node). One axis per chart: the total, the three squads and the place are separate charts, never a second scale.
// `chartModel` is the geometry, `chartSvg` the markup of it; the page puts the hover layer on top with `nearestIndex`.
// The page draws a chart at the width it has (the geometry is made for that width, so the text keeps its size).

const DAY_MS = 86_400_000;
/** The number of the UTC day a `YYYY-MM-DD` date is (whole days since 1970-01-01): the tools' dates are such strings, compared and counted as whole days. */
export const dayNumber = (date) => Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);

export const MARGIN = { top: 12, right: 30, bottom: 24, left: 58 };
const MARKERS_UNTIL = 40; // a point gets a marker up to this many days, else only the lines show
const LABEL_GAP = 13; // the least distance between two end labels, in px
const DATE_SPACING = 120; // about this many px between two dates on the x axis

const px = (value) => value.toFixed(1);

/**
 * The dates labelled along the x axis: the first and the last, and between them as many as fit about `DATE_SPACING` px
 * apart (the nearest day to each evenly spaced position, none too close to another label).
 */
function dateTicks(dates, xs, innerWidth) {
    if (dates.length === 1) return [{ x: xs[0], text: dates[0], anchor: 'middle' }];
    const last = xs.length - 1;
    const chosen = [0];
    const wanted = Math.max(2, Math.floor(innerWidth / DATE_SPACING) + 1);
    for (let step = 1; step < wanted - 1; step++) {
        const target = xs[0] + ((xs[last] - xs[0]) * step) / (wanted - 1);
        let nearest = 0;
        for (let index = 1; index <= last; index++) {
            if (Math.abs(xs[index] - target) < Math.abs(xs[nearest] - target)) nearest = index;
        }
        if (xs[nearest] - xs[chosen.at(-1)] >= DATE_SPACING / 2 && xs[last] - xs[nearest] >= DATE_SPACING / 2) chosen.push(nearest);
    }
    chosen.push(last);
    return chosen.map((index, position) => ({
        x: xs[index],
        text: dates[index],
        anchor: position === 0 ? 'start' : position === chosen.length - 1 ? 'end' : 'middle',
    }));
}

/** Splits a series' points into the runs without a gap (a null value is a gap). */
function segmentsOf(points) {
    const segments = [];
    let run = [];
    for (const point of points) {
        if (point === null) {
            if (run.length) segments.push(run);
            run = [];
        } else {
            run.push(point);
        }
    }
    if (run.length) segments.push(run);
    return segments;
}

/** A run of points as its solid and dashed parts: a step with a mixed day at either end is dashed. */
function lineParts(segment) {
    const parts = [];
    for (let index = 1; index < segment.length; index++) {
        const [from, to] = [segment[index - 1], segment[index]];
        const dashed = from.mixed || to.mixed;
        if (parts.length && parts.at(-1).dashed === dashed) parts.at(-1).points.push(to);
        else parts.push({ dashed, points: [from, to] });
    }
    return parts;
}

/** End labels at the right end of the series that have a `label`, pushed apart so they don't overlap. */
function endLabels(series) {
    const labels = series
        .filter((line) => line.endLabel)
        .map((line) => {
            const last = line.points.findLast((point) => point !== null);
            return last ? { text: line.endLabel, className: line.className, x: last.x, y: last.y } : null;
        })
        .filter(Boolean)
        .sort((a, b) => a.y - b.y);
    for (let index = 1; index < labels.length; index++) {
        labels[index].y = Math.max(labels[index].y, labels[index - 1].y + LABEL_GAP);
    }
    return labels;
}

/**
 * The geometry of a chart: `dates` (ISO days, ascending), `series` `[{ key, label, className, values, endLabel? }]`
 * (a value is a number or null for a gap), `mixed` (per date: the day's numbers may be gear in transit between squads; the
 * lines go dashed into and out of it and its marker is hollow), `invert` (the smaller value on top: a place), `format` (the
 * axis labels). Null when there is no value to draw.
 */
export function chartModel({ dates, series, mixed = [], invert = false, format = String, width = 640, height = 170 }) {
    const all = series.flatMap((line) => line.values).filter((value) => value !== null);
    if (all.length === 0) return null;

    const low = Math.min(...all);
    const high = Math.max(...all);
    const pad = (high - low || Math.abs(high) * 0.1 || 1) * (invert ? 0.15 : 0.1);
    const [lo, hi] = [low - pad, high + pad];
    const inner = { width: width - MARGIN.left - MARGIN.right, height: height - MARGIN.top - MARGIN.bottom };

    const days = dates.map(dayNumber);
    const [first, last] = [days[0], days.at(-1)];
    const xs = days.map((day) => MARGIN.left + (last === first ? inner.width / 2 : ((day - first) / (last - first)) * inner.width));
    const y = (value) => MARGIN.top + ((invert ? value - lo : hi - value) / (hi - lo)) * inner.height;

    const lines = series.map((line) => {
        const points = line.values.map((value, index) => (value === null ? null : { index, x: xs[index], y: y(value), value, mixed: mixed[index] === true }));
        return { ...line, points, segments: segmentsOf(points) };
    });
    const tickValues = [...new Set([low, (low + high) / 2, high].map((value) => (invert ? Math.round(value) : value)))];
    return {
        width,
        height,
        dates,
        mixed: dates.map((_, index) => mixed[index] === true),
        xs,
        series: lines,
        ticks: tickValues.map((value) => ({ y: y(value), text: format(value) })),
        xTicks: dateTicks(dates, xs, inner.width),
        endLabels: endLabels(lines),
        plot: { left: MARGIN.left, right: width - MARGIN.right, top: MARGIN.top, bottom: height - MARGIN.bottom },
    };
}

/** The index of the date nearest to `x` (in the chart's own coordinates) that has a value in some series. */
export function nearestIndex(model, x) {
    let best = -1;
    for (let index = 0; index < model.xs.length; index++) {
        if (!model.series.some((line) => line.points[index] !== null)) continue;
        if (best < 0 || Math.abs(model.xs[index] - x) < Math.abs(model.xs[best] - x)) best = index;
    }
    return best;
}

/** The chart's markup. `label` is its accessible name (plain text, escaped here). */
export function chartSvg(model, label) {
    const { plot } = model;
    const out = [
        `<svg class="chart" viewBox="0 0 ${model.width} ${model.height}" role="img" aria-label="${escapeAttr(label)}">`,
    ];
    for (const tick of model.ticks) {
        out.push(`<line class="grid" x1="${plot.left}" x2="${plot.right}" y1="${px(tick.y)}" y2="${px(tick.y)}"/>`);
        out.push(`<text class="axis" x="${plot.left - 8}" y="${px(tick.y + 4)}" text-anchor="end">${escapeText(tick.text)}</text>`);
    }
    for (const tick of model.xTicks) {
        out.push(`<text class="axis" x="${px(tick.x)}" y="${model.height - 6}" text-anchor="${tick.anchor}">${escapeText(tick.text)}</text>`);
    }
    for (const line of model.series) {
        for (const segment of line.segments) {
            for (const part of lineParts(segment)) {
                const path = part.points.map((point, index) => `${index ? 'L' : 'M'}${px(point.x)} ${px(point.y)}`).join('');
                out.push(`<path class="line ${line.className}${part.dashed ? ' mixed' : ''}" d="${path}"/>`);
            }
            // a lone point has no line; with few days every point gets a marker, and a mixed day always
            for (const point of segment) {
                if (segment.length !== 1 && model.dates.length > MARKERS_UNTIL && !point.mixed) continue;
                out.push(`<circle class="dot ${line.className}${point.mixed ? ' hollow' : ''}" cx="${px(point.x)}" cy="${px(point.y)}" r="4"/>`);
            }
        }
    }
    for (const text of model.endLabels) {
        out.push(`<text class="end ${text.className}" x="${px(text.x + 8)}" y="${px(text.y + 4)}">${escapeText(text.text)}</text>`);
    }
    out.push(`<line class="cursor" y1="${plot.top}" y2="${plot.bottom}" hidden/></svg>`);
    return out.join('');
}

/** Text as markup: `&`, `<` and `>` escaped. */
export function escapeText(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Text as a double-quoted attribute value. */
export function escapeAttr(text) {
    return escapeText(text).replace(/"/g, '&quot;');
}
