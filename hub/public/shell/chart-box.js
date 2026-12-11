// A titled line chart in the page (the squad ranking's player details, the world ranks'): its geometry and SVG are shell/chart.js (pure), this
// puts them on the page at the width the box has and adds the crosshair and the tooltip. Its styles are shell/chart.css.
import { chartModel, chartSvg, nearestIndex } from './chart.js';
import { h } from './dom.js';

export const CHART_HEIGHT = 170; // px
export const PLACE_CHART_HEIGHT = 110; // px: one line, often a flat one, needs less

/**
 * The crosshair and the tooltip of a chart: the date and every series' value at the nearest day. The charts of one player
 * share a `group` (a Map), and hovering one of them shows the same day in all of them, since they all have the same days.
 * `mixedNote` is the text under the values of a day marked `mixed`.
 */
function addHover(plot, model, format, group, mixedNote) {
  const svg = plot.querySelector('svg');
  const cursor = svg.querySelector('.cursor');
  const tooltip = h('div', { className: 'tooltip', hidden: true });
  plot.append(tooltip);
  const show = (index) => {
    const x = model.xs[index];
    cursor.setAttribute('x1', x);
    cursor.setAttribute('x2', x);
    cursor.removeAttribute('hidden');
    tooltip.replaceChildren(
      h('b', {}, model.dates[index]),
      ...model.series.map((line) =>
        h('div', {}, h('span', {}, line.label), h('span', {}, line.values[index] === null ? '—' : format(line.values[index]))),
      ),
      ...(model.mixed[index] && mixedNote ? [h('div', { className: 'mixed-note' }, mixedNote)] : []),
    );
    const percent = (x / model.width) * 100;
    tooltip.style.left = percent > 60 ? 'auto' : `${percent + 2}%`;
    tooltip.style.right = percent > 60 ? `${100 - percent + 2}%` : 'auto';
    tooltip.hidden = false;
  };
  const hide = () => {
    cursor.setAttribute('hidden', '');
    tooltip.hidden = true;
  };
  group.set(plot, { show, hide }); // a chart drawn again (a new width) takes the place of its old self
  svg.addEventListener('pointermove', (event) => {
    const rect = svg.getBoundingClientRect();
    const index = nearestIndex(model, ((event.clientX - rect.left) / rect.width) * model.width);
    if (index >= 0) for (const view of group.values()) view.show(index);
  });
  svg.addEventListener('pointerleave', () => {
    for (const view of group.values()) view.hide();
  });
}

/** A titled chart (with a legend for two or more series); null when there is nothing to draw. */
export function chartBox({ title, dates, series, mixed, mixedNote, invert = false, format, tipFormat, group, height = CHART_HEIGHT }) {
  if (!series.some((line) => line.values.some((value) => value !== null))) return null;
  const plot = h('div', { className: 'plot' });
  // drawn at the width the chart has (so the text keeps its size), and again when that changes
  let drawn = 0;
  new ResizeObserver(() => {
    const width = Math.round(plot.clientWidth);
    if (width < 200 || width === drawn) return; // not laid out yet, or nothing new
    drawn = width;
    const model = chartModel({ dates, series, mixed, invert, format, width, height });
    plot.innerHTML = chartSvg(model, title); // numbers, dates and the escaped title only
    addHover(plot, model, tipFormat, group, mixedNote);
  }).observe(plot);
  const legend =
    series.length > 1
      ? h('div', { className: 'legend' }, ...series.map((line, index) => h('span', {}, h('i', { className: `swatch-${index + 1}` }), line.label)))
      : null;
  return h('div', { className: 'chartbox' }, h('h3', {}, title), legend, plot);
}
