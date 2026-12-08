// The square map of the game's world, the ground every map of the site is drawn on (the styles are in map.css). Top left is
// X 0 : Y `max`, bottom right X `max` : Y 0 (the user's definition); the playable squares run from `min` to `max - 1`, the
// rest is the border line.
const SVG_NS = 'http://www.w3.org/2000/svg';

/** The edges of the world as the tracker gives them on every server seen. */
export const DEFAULT_BOUNDS = Object.freeze({ min: 1, max: 1000 });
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

/** An SVG element with attributes and children (text or nodes). */
export function s(tag, attrs = {}, ...children) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    node.append(...children);
    return node;
}

/**
 * A new map with its ground drawn: `{ svg, px, py }`, `px` / `py` turning a game coordinate into the drawing's (x to the
 * right, y upwards). `attrs` go on the `svg` (its role and label).
 */
export function createMap(attrs, { min, max } = DEFAULT_BOUNDS) {
    const px = (x) => x;
    const py = (y) => max - y;
    const width = MARGIN.left + max + MARGIN.right;
    const height = MARGIN.top + max + MARGIN.bottom;
    const svg = s('svg', { viewBox: `${-MARGIN.left} ${-MARGIN.top} ${width} ${height}`, ...attrs });
    const rect = (className, left, top, right, bottom) =>
        svg.append(s('rect', { class: className, x: px(left), y: py(top), width: right - left, height: top - bottom }));
    svg.append(s('rect', { class: 'frame', x: 0, y: 0, width: max, height: max }));
    rect('ground', min, max - 1, max - 1, min);
    for (const { className, from, to } of ZONES) rect(className, from, to, to, from);
    rect('center', CENTER.left, CENTER.top, CENTER.right, CENTER.bottom);
    rect('center-core', CENTER_CORE.left, CENTER_CORE.top, CENTER_CORE.right, CENTER_CORE.bottom);
    for (const value of GRID.filter((v) => v <= max)) {
        svg.append(s('line', { class: 'grid', x1: px(value), y1: 0, x2: px(value), y2: max }));
        svg.append(s('line', { class: 'grid', x1: 0, y1: py(value), x2: max, y2: py(value) }));
        svg.append(s('text', { class: 'axis', x: px(value), y: max + 34, 'text-anchor': 'middle' }, String(value)));
        svg.append(s('text', { class: 'axis', x: -12, y: py(value) + 8, 'text-anchor': 'end' }, String(value)));
    }
    return { svg, px, py };
}
