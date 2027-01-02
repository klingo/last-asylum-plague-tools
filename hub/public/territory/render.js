// The territorial map as an SVG (drawing only: what it draws is decided by app.js). It is the community planner's map (FLOK, "Kingdom Plan") drawn the
// same way: a 580 by 585 view, tiles of 40 by 40 centred on `x = 63 + c * 40`, `y = 44 + r * 40`, the level shades for tiles nobody holds, the alliance colour
// with its tag and `C1` / `SH2` for a held one, the axis numbers and NORTH, a white frame on the selected tile, and the planned takes as a dashed
// outline in the alliance's colour (on a tile another alliance holds, that alliance's colour is dimmed and its text light). What this planner adds is a darkened, crossed-out tile with a red dashed outline for a planned release, a number badge on a planned take, a red solid
// outline for a mark the rules refuse, a faint outline on the tiles a take would be valid on, and a dotted edge on a tile whose owner was set by hand, and a faded tile where the alliance only holds it after an earlier step of the plan, a faint cross on a tile an earlier step gives up, and a small yellow star in the top left corner of the tiles of the zone we aim to hold in the end (`TARGET_ZONE`, only where `view.showTarget` is set: it is part of the plan), the tile's colour untouched, and, on a tile under protection, a translucent shield bubble over it with the time left ("2d 6h") above the name or the icon (the take's badge then moves to the bottom right corner).
import { colorOf } from './alliances.js';
import { COORDS, SIZE, TILES } from './grid.js';

const NS = 'http://www.w3.org/2000/svg';
/** The fill of a tile nobody holds, by level (index = level - 1), and the Royal City's. */
const SHADES = ['#1c3145', '#253e53', '#304c62', '#3c5a70', '#486b80', '#597e90'];
const ROYAL = '#8eacb8';
const RED = '#f08080';
const STAR = '#ffd66b';
/** The protection time: deep blue on an alliance colour, pale blue (the bubble's rim) on the dark map and on a dimmed tile. */
const SHIELD_INK = '#0a3d73';
const SHIELD_INK_LIGHT = '#9fe3ff';
/** The fill opacity of a tile the plan takes from another alliance (its colour dimmed). */
const DIMMED = 0.35;

/** An SVG element with attributes and children (text or nodes). */
export function s(tag, attrs = {}, ...children) {
    const node = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) if (value !== undefined && value !== null) node.setAttribute(key, value);
    node.append(...children);
    return node;
}

const cx = (c) => 63 + c * 40;
const cy = (r) => 44 + r * 40;

/** The gradient of a protection bubble: clear in the middle, a pale blue rim. */
const bubbleGradient = () =>
    s('defs', {}, s('radialGradient', { id: 'bubble', cx: '50%', cy: '50%', r: '50%' }, s('stop', { offset: '0.55', 'stop-color': '#dff6ff', 'stop-opacity': 0 }), s('stop', { offset: '1', 'stop-color': '#8fdcff', 'stop-opacity': 0.65 })));

/** A protection bubble over a tile: the rim and a glint at the top left. */
const bubble = (r, c) => [
    s('circle', { cx: cx(c), cy: cy(r), r: 18, fill: 'url(#bubble)', stroke: '#9fe3ff', 'stroke-width': 1.5, 'stroke-opacity': 0.9, 'pointer-events': 'none' }),
    s('path', { d: `M${cx(c) - 15} ${cy(r) - 5.6}A16 16 0 0 1 ${cx(c) - 6} ${cy(r) - 14.8}`, stroke: '#fff', 'stroke-opacity': 0.6, 'stroke-width': 1.6, 'stroke-linecap': 'round', fill: 'none', 'pointer-events': 'none' }),
];
const CHANGED = '#ffffff'; // the outline of a tile that changed hands in the day the history shows (no mark uses a thin dashed white one)
const outline = (r, c, size, attrs) => s('rect', { x: cx(c) - size / 2, y: cy(r) - size / 2, width: size, height: size, fill: 'none', 'stroke-width': 2, 'pointer-events': 'none', ...attrs });

/**
 * The map's SVG. `view`: `{ owners, released, take, release, results, candidates, protection, target, selected, ourAid, highlight, label, onSelect }`:
 *  - `owners`: `{ id: { aid, tag, source } }` (plan.js `ownersOf`), `released` the tiles earlier steps gave up (`{ id: step }`, plan.js `chain`), `take` / `release` the planned ids in their order, `results` the `evaluate` answers by
 *    `type:id`, `candidates` a set of ids to outline faintly, `selected` the id of the framed tile;
 *  - `highlight` is an optional set of ids to outline (the tiles that changed hands in the day of the map history shown, replay.js);
 *  - `target` is the set of ids that get a star (our alliance's final tiles, `targets.js` `targetsOf`), `null` where none is drawn (the plan's viewers only);
 *  - `protection` is `{ id: text }` for the tiles under protection (the time left, ready to show: app.js words it);
 *  - `label(tile, owner)` is the tile's text (its `aria-label` and tooltip), `onSelect(tile)` what a click or Enter / Space on a tile does.
 */
export function drawMap(view, { aria, north }) {
    const svg = s('svg', { class: 'map', viewBox: '0 0 580 585', role: 'img', 'aria-label': aria });
    svg.append(bubbleGradient());
    for (const tile of TILES) {
        const { r, c } = tile;
        const owner = view.owners[tile.id];
        const label = view.label(tile, owner);
        const g = s('g', { tabindex: 0, role: 'button', 'aria-label': label, 'data-id': tile.id });
        const mine = owner?.aid != null && owner.aid === view.ourAid;
        const takeAt = view.take.indexOf(tile.id);
        const releaseAt = view.release.indexOf(tile.id);
        const dimmed = owner && !mine && takeAt >= 0; // the plan takes it from another alliance: that alliance's colour is dimmed
        const fill = owner ? colorOf(owner.aid, owner.tag) : tile.kind === 'royal' ? ROYAL : SHADES[tile.level - 1];
        g.append(s('rect', { x: cx(c) - 20, y: cy(r) - 20, width: 40, height: 40, fill, 'fill-opacity': dimmed ? DIMMED : owner?.source === 'step' ? 0.6 : undefined, stroke: '#111e2c' })); // ours only after an earlier step: faded
        if (owner?.source === 'hand') g.append(outline(r, c, 36, { stroke: '#102030', 'stroke-width': 1, 'stroke-dasharray': '1 3' }));
        if (!owner && view.released?.[tile.id] !== undefined) {
            const reach = 11; // a faint cross in our colour: an earlier step of the plan gave this tile up
            g.append(s('path', { d: `M${cx(c) - reach} ${cy(r) - reach}L${cx(c) + reach} ${cy(r) + reach}M${cx(c) + reach} ${cy(r) - reach}L${cx(c) - reach} ${cy(r) + reach}`, stroke: colorOf(view.ourAid), 'stroke-width': 2, 'stroke-opacity': 0.6, 'stroke-linecap': 'round', fill: 'none', 'pointer-events': 'none' }));
        }
        const text = owner ? owner.tag : tile.kind === 'royal' ? 'R' : tile.kind === 'city' ? String(tile.level) : '◆';
        const shield = view.protection?.[tile.id]; // the time left of its protection, if it has one
        if (shield) g.append(...bubble(r, c));
        const ink = owner && !dimmed ? '#102030' : '#e0edf7'; // dark on an alliance colour, light on the dark map and on a dimmed tile
        g.append(s('text', { x: cx(c), y: cy(r) + 3, 'text-anchor': 'middle', fill: ink, 'font-size': owner ? 10 : 12, 'font-weight': 700 }, text));
        if (owner) g.append(s('text', { x: cx(c), y: cy(r) + 14, 'text-anchor': 'middle', fill: ink, 'font-size': 8 }, tile.kind === 'royal' ? 'R' : `${tile.kind === 'city' ? 'C' : 'SH'}${tile.level}`));
        if (shield) g.append(s('text', { x: cx(c), y: cy(r) - 6, 'text-anchor': 'middle', fill: owner && !dimmed ? SHIELD_INK : SHIELD_INK_LIGHT, 'font-size': 7.5, 'font-weight': 700, 'pointer-events': 'none' }, shield)); // above the name, or above the icon of a tile nobody holds
        const mark = takeAt >= 0 ? view.results.get(`take:${tile.id}`) : releaseAt >= 0 ? view.results.get(`release:${tile.id}`) : null;
        if (mark) {
            const color = mark.ok ? (takeAt >= 0 ? colorOf(view.ourAid) : RED) : RED;
            if (mark.ok && releaseAt >= 0) {
                // a planned release is darkened and crossed out over the whole tile: red on the alliance colour alone is hard to see
                g.append(s('rect', { x: cx(c) - 20, y: cy(r) - 20, width: 40, height: 40, fill: '#16191e', 'fill-opacity': 0.55, 'pointer-events': 'none' }));
                g.append(outline(r, c, 36, { stroke: RED, 'stroke-width': 3, 'stroke-dasharray': '4 3' }));
                g.append(s('path', { d: `M${cx(c) - 13} ${cy(r) - 13}L${cx(c) + 13} ${cy(r) + 13}M${cx(c) + 13} ${cy(r) - 13}L${cx(c) - 13} ${cy(r) + 13}`, stroke: RED, 'stroke-width': 2.5, 'stroke-linecap': 'round', fill: 'none', 'pointer-events': 'none' }));
            } else {
                g.append(outline(r, c, 36, { stroke: color, 'stroke-dasharray': mark.ok ? '4 3' : undefined }));
                const badge = takeAt >= 0 ? String(takeAt + 1) : '✕';
                const badgeY = cy(r) + (shield ? 13 : -12); // the timer takes the top
                g.append(s('circle', { cx: cx(c) + 12, cy: badgeY, r: 6, fill: color, 'pointer-events': 'none' }));
                g.append(s('text', { x: cx(c) + 12, y: badgeY + 3, 'text-anchor': 'middle', fill: '#16191e', 'font-size': 9, 'font-weight': 700, 'pointer-events': 'none' }, badge));
            }
        } else if (view.candidates?.has(tile.id) && !mine) {
            g.append(outline(r, c, 34, { stroke: '#e0edf7', 'stroke-opacity': 0.35, 'stroke-width': 1 }));
        }
        if (view.highlight?.has(tile.id)) g.append(outline(r, c, 36, { stroke: CHANGED, 'stroke-width': 2.5, 'stroke-dasharray': '2 2' }));
        if (view.target?.has(tile.id)) g.append(s('text', { x: cx(c) - 14, y: cy(r) - 9, 'text-anchor': 'middle', fill: STAR, stroke: '#102030', 'stroke-width': 1, 'paint-order': 'stroke', 'font-size': 13, 'font-weight': 700, 'pointer-events': 'none' }, '★')); // the zone we aim to hold: a small star in the corner (the take badge is in the other one)
        g.append(s('title', {}, label));
        g.append(s('rect', { x: cx(c) - 19, y: cy(r) - 19, width: 38, height: 38, fill: 'none', stroke: '#fff', 'stroke-width': 3, 'pointer-events': 'none', visibility: view.selected === tile.id ? 'visible' : 'hidden' }));
        const select = () => view.onSelect(tile);
        g.addEventListener('click', select);
        g.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            select();
        });
        svg.append(g);
    }
    COORDS.forEach((value, i) => {
        svg.append(s('text', { x: cx(i), y: 561, 'text-anchor': 'middle', fill: '#a7bdcf', 'font-size': 9 }, String(value)));
        svg.append(s('text', { x: 38, y: cy(SIZE - 1 - i) + 3, 'text-anchor': 'end', fill: '#a7bdcf', 'font-size': 9 }, String(value)));
    });
    svg.append(s('text', { x: 303, y: 14, 'text-anchor': 'middle', fill: '#a7bdcf', 'font-size': 10 }, north));
    return svg;
}
