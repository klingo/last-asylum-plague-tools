// The territorial map of a kingdom in Frozen Era, as the game lays it out (pure, no DOM: the page, the Worker and the tests use it).
//
// 13 by 13 territories, north up. A tile is `{ id, r, c, x, y, kind, level }`: `r` the row from the top (Y 962 is row 0), `c` the column from
// the left, `x` and `y` the game's coordinates (`COORDS`, the same along both axes), `id` = `"x:y"`. The kinds alternate like a chessboard (the
// top left corner is a stronghold), the middle tile is the Royal City, which is shown but never taken here. The level is the ring: Lv.1 on the
// outer edge up to Lv.6 around the Royal City. A stronghold needs RES by its level (`RES`); a city has a buff by its place (`BUFF_ROWS`). A tile gives an hourly
// income by kind and level, `{ crystals, charcoal }` (`CITY_CRYSTALS`, `STRONGHOLD_INCOME`: Fire Crystals; Charcoal comes only from strongholds).
//
// The layout, the levels and the buffs are the game's own structure, read from the community planner's map (FLOK, "Kingdom Plan") and
// checked tile by tile against it; none of that planner's plans are used.

/** The game's coordinates of a column (X) and, read from the bottom up, of a row (Y). */
export const COORDS = [37, 112, 187, 262, 337, 412, 500, 587, 662, 737, 812, 887, 962];
export const SIZE = COORDS.length;
const MIDDLE = (SIZE - 1) / 2;

/** The most an alliance holds at once, and the most it takes in one game day, per kind. */
export const HELD_LIMIT = Object.freeze({ city: 6, stronghold: 4 });
export const DAILY_LIMIT = Object.freeze({ city: 3, stronghold: 2 });

/** The zone our alliance aims to hold in the end, the user's list (the map draws a small star on these tiles): ids "x:y". */
export const TARGET_ZONE = Object.freeze(new Set(['587:500', '587:262', '662:412', '662:337', '737:587', '737:500', '737:412', '737:337', '812:412', '812:262']));

/** The RES a stronghold of each level needs (index = level - 1). */
export const RES = Object.freeze([3000, 6000, 8000, 9500, 10000, 10500]);

/** The Fire Crystals per hour a city of each level gives (index = level - 1); a city gives no Charcoal. */
export const CITY_CRYSTALS = Object.freeze([350, 400, 450, 800, 900, 1000]);

/** The Fire Crystals and Charcoal per hour a stronghold of each level gives (index = level - 1). */
export const STRONGHOLD_INCOME = Object.freeze([
    { crystals: 100, charcoal: 2736 },
    { crystals: 110, charcoal: 2880 },
    { crystals: 120, charcoal: 3024 },
    { crystals: 130, charcoal: 3168 },
    { crystals: 140, charcoal: 3312 },
    { crystals: 150, charcoal: 3456 },
].map((income) => Object.freeze(income)));

/** What a city's buff is, by the letter of `BUFF_ROWS`. */
const BUFFS = Object.freeze({ T: 'Timber', G: 'Grain', H: 'Herb', A: 'Gathering', L: 'Healing', C: 'Construction', N: 'Training', R: 'Research' });
/** The four cities next to the Royal City have a buff of their own; the others give 5 % on Lv.1 and Lv.2 and then 5 % more per level (10, 15, 20). */
const SPECIAL = Object.freeze({ Healing: 10, Construction: 20, Training: 5, Research: 20 });

/** A city's buff letter by place: row 0 is the top (Y 962), `.` is a stronghold or the Royal City. */
const BUFF_ROWS = [
    '.T.G.T.G.T.G.',
    'T.A.H.A.H.A.G',
    '.A.G.T.H.G.H.',
    'T.T.A.T.H.H.G',
    '.A.H.H.A.G.H.',
    'T.H.T.L.G.G.G',
    '.A.G.C.N.T.H.',
    'T.G.H.R.A.T.G',
    '.A.T.T.G.H.H.',
    'T.T.G.A.A.H.G',
    '.A.G.T.H.G.H.',
    'T.H.A.H.A.H.G',
    '.T.G.T.G.T.G.',
];

export const idOf = (x, y) => `${x}:${y}`;

/** The tile at row `r`, column `c`. */
function make(r, c) {
    const level = Math.min(r, c, SIZE - 1 - r, SIZE - 1 - c) + 1;
    const royal = r === MIDDLE && c === MIDDLE;
    const kind = royal ? 'royal' : (r + c) % 2 === 0 ? 'stronghold' : 'city';
    const x = COORDS[c];
    const y = COORDS[SIZE - 1 - r];
    const tile = { id: idOf(x, y), r, c, x, y, kind, level: royal ? null : level };
    if (kind === 'stronghold') {
        tile.res = RES[level - 1];
        tile.income = STRONGHOLD_INCOME[level - 1];
    }
    if (kind === 'city') {
        tile.income = Object.freeze({ crystals: CITY_CRYSTALS[level - 1], charcoal: 0 });
        const type = BUFFS[BUFF_ROWS[r][c]];
        tile.buff = { type, bonus: SPECIAL[type] ?? Math.max(5, 5 * (level - 1)) };
    }
    return Object.freeze(tile);
}

/** Every tile, row by row from the top left. */
export const TILES = Object.freeze(Array.from({ length: SIZE * SIZE }, (_, i) => make(Math.floor(i / SIZE), i % SIZE)));

const BY_ID = new Map(TILES.map((tile) => [tile.id, tile]));

/** The tile with this id (`"x:y"`), or undefined. */
export const tileById = (id) => BY_ID.get(id);

/** The tile at a row and column, or undefined outside the map. */
export const tileAtCell = (r, c) => (r >= 0 && c >= 0 && r < SIZE && c < SIZE ? TILES[r * SIZE + c] : undefined);

/** The nearest column / row of a game coordinate, or -1 where it is further than half a step from every one. */
function nearest(value) {
    if (!Number.isFinite(value)) return -1;
    let best = -1;
    let gap = Infinity;
    COORDS.forEach((coord, i) => {
        if (Math.abs(coord - value) < gap) {
            gap = Math.abs(coord - value);
            best = i;
        }
    });
    return gap <= 37 ? best : -1;
}

/** The tile a game coordinate lies on (the one nearest, within half a step), or undefined. */
export function tileAt(x, y) {
    const c = nearest(x);
    const r = nearest(y);
    return c < 0 || r < 0 ? undefined : tileAtCell(SIZE - 1 - r, c);
}

/** The up to eight tiles around a tile, diagonals included. */
export function neighbours(tile) {
    const found = [];
    for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
            const other = dr === 0 && dc === 0 ? undefined : tileAtCell(tile.r + dr, tile.c + dc);
            if (other) found.push(other);
        }
    }
    return found;
}

/** Whether a tile can be taken and held at all: every one but the Royal City. */
export const isTakeable = (tile) => tile.kind === 'city' || tile.kind === 'stronghold';
