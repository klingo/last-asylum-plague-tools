// The map of the Plunder Watch page: the square map of the game's world with the player's own base and a dot per target,
// each coloured by the resource it is mostly worth plundering for (the largest share, `dominantResource`). It is a copy of the
// drawing of caravan_finder's page (the tools share no code), without the caravans, hives and tables. Only drawing: what to
// draw is chosen in format.js (`mapTargets`), the texts come in as `t`.
import { dominantResource, fmtCoords } from './format.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
// The border line and the playable ground of the world, as the tracker gives them on every server seen (X and Y 1 to 999).
const WORLD = { min: 1, max: 1000 };
// The grid lines and their labels, in game coordinates; the drawing leaves room for the labels around the square.
const GRID = [0, 200, 400, 600, 800, 1000];
const MARGIN = { left: 70, top: 30, right: 30, bottom: 50 };
// The dark brown square in the middle of the map: top left X 448 : Y 552, bottom right X 552 : Y 448.
const CENTER = { left: 448, top: 552, right: 552, bottom: 448 };
// The even darker brown square in the very middle, 20 by 20: top left X 490 : Y 510, bottom right X 510 : Y 490.
const CENTER_CORE = { left: 490, top: 510, right: 510, bottom: 490 };
// Two dark translucent layers over the ground, one inside the other (the same range on both axes); they add up.
const ZONES = [
  { className: 'zone-wide', from: 200, to: 800 },
  { className: 'zone-inner', from: 400, to: 600 },
];
const RESOURCES = ['grain', 'herb', 'timber'];

/** An SVG element with attributes and children (text or nodes). */
function s(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

/** A game coordinate on the drawing: x to the right, y upwards (y = WORLD.max is the top edge, y = 0 the bottom one). */
const px = (x) => x;
const py = (y) => WORLD.max - y;

/** The ground: the border line, the playable squares in green, the two layers, the brown square with its darker core, the grid with its labels. */
function drawGround(drawing) {
  const { min, max } = WORLD;
  drawing.append(s('rect', { class: 'frame', x: 0, y: 0, width: max, height: max }));
  drawing.append(s('rect', { class: 'ground', x: px(min), y: py(max - 1), width: max - 1 - min, height: max - 1 - min }));
  for (const { className, from, to } of ZONES) {
    drawing.append(s('rect', { class: className, x: px(from), y: py(to), width: to - from, height: to - from }));
  }
  drawing.append(s('rect', { class: 'center', x: px(CENTER.left), y: py(CENTER.top), width: CENTER.right - CENTER.left, height: CENTER.top - CENTER.bottom }));
  drawing.append(s('rect', { class: 'center-core', x: px(CENTER_CORE.left), y: py(CENTER_CORE.top), width: CENTER_CORE.right - CENTER_CORE.left, height: CENTER_CORE.top - CENTER_CORE.bottom }));
  for (const value of GRID) {
    drawing.append(s('line', { class: 'grid', x1: px(value), y1: 0, x2: px(value), y2: max }));
    drawing.append(s('line', { class: 'grid', x1: 0, y1: py(value), x2: max, y2: py(value) }));
    drawing.append(s('text', { class: 'axis', x: px(value), y: max + 34, 'text-anchor': 'middle' }, String(value)));
    drawing.append(s('text', { class: 'axis', x: -12, y: py(value) + 8, 'text-anchor': 'end' }, String(value)));
  }
}

/** The share of a target as text: `Grain 50% · Herb 30% · Timber 20%`, or the text for none. */
function shareText(target, t) {
  if (!target.ratio) return t('map.no_share');
  return RESOURCES.filter((key) => target.ratio[key] > 0)
    .map((key) => `${t(`ratio.${key}`)} ${target.ratio[key]}%`)
    .join(' · ');
}

/** A target: a dot at its place in the colour of its dominant resource (grey for no share or a tie), a red ring where it joined an alliance. */
function drawTarget(drawing, target, t, onPick) {
  const resource = dominantResource(target.ratio);
  const tag = target.abbr ? ` [${target.abbr}]` : '';
  const title = [`${target.nick ?? target.uid}${tag}`, fmtCoords(target.x, target.y), shareText(target, t), target.alliance_joined_at ? t('map.joined') : null].filter(Boolean).join('\n');
  const dot = s(
    'g',
    { class: `dot ${resource ?? 'mixed'}${target.alliance_joined_at ? ' joined' : ''}`, tabindex: '0', role: 'button', 'aria-label': title.replaceAll('\n', ', ') },
    s('title', {}, title),
    s('circle', { cx: px(target.x), cy: py(target.y), r: 11 }),
  );
  dot.addEventListener('click', () => onPick(target.uid));
  dot.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onPick(target.uid);
    }
  });
  drawing.append(dot);
}

/** The player's own base: a ring with a dot in it and the label, drawn on top of the targets. */
function drawMe(drawing, me, t) {
  drawing.append(
    s(
      'g',
      { class: 'me' },
      s('title', {}, `${t('map.me')}: ${fmtCoords(me.x, me.y)}`),
      s('circle', { class: 'ring', cx: px(me.x), cy: py(me.y), r: 17 }),
      s('circle', { class: 'core', cx: px(me.x), cy: py(me.y), r: 6 }),
      s('text', { x: px(me.x) + 24, y: py(me.y) - 16 }, t('map.me')),
    ),
  );
}

/** The legend: a swatch and the name of each resource, then the grey of "no share or a tie". */
function legend(t) {
  const item = (className, text) => {
    const entry = document.createElement('span');
    entry.className = 'legend-item';
    const swatch = document.createElement('i');
    swatch.className = `swatch ${className}`;
    entry.append(swatch, text);
    return entry;
  };
  const box = document.createElement('p');
  box.className = 'legend muted small';
  box.append(...RESOURCES.map((key) => item(key, t(`ratio.${key}`))), item('mixed', t('map.mixed')));
  return box;
}

/**
 * Draws the map into `box`: `targets` are the ones to show (with a place), `me` the player's base or null, `others` how many targets
 * are left off because they are in another kingdom. `onPick(uid)` is called for a click on a dot. Hides the box when there is nothing to show.
 */
export function renderMap(box, { targets, me, others }, t, onPick) {
  const hasMe = me && Number.isInteger(me.x) && Number.isInteger(me.y);
  box.replaceChildren();
  box.hidden = targets.length === 0 && !hasMe;
  if (box.hidden) return;
  const width = MARGIN.left + WORLD.max + MARGIN.right;
  const height = MARGIN.top + WORLD.max + MARGIN.bottom;
  const drawing = s('svg', { viewBox: `${-MARGIN.left} ${-MARGIN.top} ${width} ${height}`, role: 'group', 'aria-label': t('map.label') });
  drawGround(drawing);
  for (const target of targets) drawTarget(drawing, target, t, onPick);
  if (hasMe) drawMe(drawing, me, t);
  const title = document.createElement('h2');
  title.textContent = t('map.title');
  const hint = document.createElement('p');
  hint.className = 'muted small';
  hint.textContent = t('map.hint');
  box.append(title, drawing, legend(t), hint);
  if (others > 0) {
    const note = document.createElement('p');
    note.className = 'muted small';
    note.textContent = t('map.others', { n: others });
    box.append(note);
  }
}
