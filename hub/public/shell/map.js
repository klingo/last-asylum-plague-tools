// The square map of the game's world, the ground every map of the site is drawn on (the styles are in map.css). Top left is
// X 0 : Y `max`, bottom right X `max` : Y 0 (the user's definition); the playable squares run from `min` to `max - 1`, the
// rest is the border line.
const SVG_NS = 'http://www.w3.org/2000/svg';

// The game's era the ground is drawn for: 'frozen' (snow) or 'revival' (green), colours in map.css. The Frozen Era is
// expected to end around March 2027: set 'revival' then.
const ERA = 'frozen';

/** The edges of the world as the tracker gives them on every server seen. */
export const DEFAULT_BOUNDS = Object.freeze({ min: 1, max: 1000 });
// The grid lines and their labels, in game coordinates; the drawing leaves room for the labels around the square.
const GRID = [0, 200, 400, 600, 800, 1000];
const MARGIN = { left: 70, top: 30, right: 30, bottom: 50 };
// The dark brown square in the middle of the map: top left X 448 : Y 552, bottom right X 552 : Y 448.
const CENTER = { left: 448, top: 552, right: 552, bottom: 448 };
// The Royal City in the very middle, a picture over the 20 by 20 square from top left X 490 : Y 510 to bottom right
// X 510 : Y 490 (kept in proportion and centered in it).
const CITY = { left: 490, top: 510, right: 510, bottom: 490 };
const CITY_IMAGE = '/assets/icons/map/royal-city.png';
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
 * right, y upwards). `attrs` go on the `svg` (its role and label), `cityTitle` is the Royal City's name in its tooltip.
 */
export function createMap(attrs, cityTitle, { min, max } = DEFAULT_BOUNDS) {
    const px = (x) => x;
    const py = (y) => max - y;
    const width = MARGIN.left + max + MARGIN.right;
    const height = MARGIN.top + max + MARGIN.bottom;
    const svg = s('svg', { viewBox: `${-MARGIN.left} ${-MARGIN.top} ${width} ${height}`, class: `era-${ERA}`, ...attrs });
    const box = (className, left, top, right, bottom) =>
        s('rect', { class: className, x: px(left), y: py(top), width: right - left, height: top - bottom });
    svg.append(s('rect', { class: 'frame', x: 0, y: 0, width: max, height: max }));
    svg.append(box('ground', min, max - 1, max - 1, min));
    for (const { className, from, to } of ZONES) svg.append(box(className, from, to, to, from));
    // the Royal City: the brown square with its picture, one hover target (`cityTitle` and the middle's coordinates)
    const cityCoords = `X ${(CITY.left + CITY.right) / 2} : Y ${(CITY.top + CITY.bottom) / 2}`;
    svg.append(
        s(
            'g',
            { class: 'royal-city' },
            s('title', {}, `${cityTitle}\n${cityCoords}`),
            box('center', CENTER.left, CENTER.top, CENTER.right, CENTER.bottom),
            s('image', {
                class: 'city',
                href: CITY_IMAGE,
                x: px(CITY.left),
                y: py(CITY.top),
                width: CITY.right - CITY.left,
                height: CITY.top - CITY.bottom,
                preserveAspectRatio: 'xMidYMid meet',
            }),
        ),
    );
    for (const value of GRID.filter((v) => v <= max)) {
        svg.append(s('line', { class: 'grid', x1: px(value), y1: 0, x2: px(value), y2: max }));
        svg.append(s('line', { class: 'grid', x1: 0, y1: py(value), x2: max, y2: py(value) }));
        svg.append(s('text', { class: 'axis', x: px(value), y: max + 34, 'text-anchor': 'middle' }, String(value)));
        svg.append(s('text', { class: 'axis', x: -12, y: py(value) + 8, 'text-anchor': 'end' }, String(value)));
    }
    return { svg, px, py };
}
