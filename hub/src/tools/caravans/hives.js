/**
 * Alliance hives on a server's map: where an alliance lives together (pure, no I/O: index.js does the calls).
 *
 * The map's `cities` rows (see foreigners.js) hold each player's alliance id (index 4) and place (x index 5, y index 6); the
 * map's `alliances` give the id's tag and name. An alliance id of 0 means no alliance and never makes a hive. All players of the
 * alliance on the map count, whichever server they are from.
 *
 * The rule was set from real maps, not guessed (five servers, 150 alliances with 10 or more players): the players of a base fill
 * a box of about 30 by 35 (half an alliance lies within 12 to 20 units of its base's middle), so a base is looked for in a square
 * of `HIVE_SIZE`. Alliances range from 8 to 100 players, so a fixed number of players misses the small bases: a hive is at least
 * `HIVE_MIN` players in the square that are `HIVE_SHARE` or more of the alliance's players on the map (a second base of the same
 * alliance: `HIVE_NEXT_SHARE`), or more than `HIVE_BIG` of them whatever the share. The box that is drawn is the one around those
 * players (from 15 by 15 up to the size of the square), not the square itself.
 */

/** The side of the square (map units) a base is looked for in (edges included). */
export const HIVE_SIZE = 40;
/** A hive has at least this many players in the square... */
export const HIVE_MIN = 15;
/** ... and they are at least this share of the alliance's players on the map (for the alliance's first base)... */
export const HIVE_SHARE = 0.4;
/** ... or this share for a further base of the same alliance... */
export const HIVE_NEXT_SHARE = 0.2;
/** ... or they are more than this many, whatever the share. */
export const HIVE_BIG = 30;
/** What is added to every side of the box around the players, so one player or a straight line is still a box (map units). */
const PAD = 4;

/** The rule as the page shows it in its explanation (shares in percent). */
export const HIVE_RULE = Object.freeze({
    size: HIVE_SIZE,
    min: HIVE_MIN,
    share: Math.round(HIVE_SHARE * 100),
    nextShare: Math.round(HIVE_NEXT_SHARE * 100),
    big: HIVE_BIG,
});

/**
 * The most points of a list that fit in one axis-aligned square of `HIVE_SIZE` (edges included): the left edge is tried at each
 * point's x, and for each the points in that band (kept in the order of y) are swept with two pointers. A square can always be
 * pushed to a point's x (left) and a point's y (bottom) without losing any, so this finds the best one.
 */
function bestSquare(points) {
    const byY = [...points].sort((a, b) => a.y - b.y);
    let best = [];
    for (const left of new Set(points.map((p) => p.x))) {
        const band = byY.filter((p) => p.x >= left && p.x <= left + HIVE_SIZE);
        let low = 0;
        for (let high = 0; high < band.length; high++) {
            while (band[high].y - band[low].y > HIVE_SIZE) low++;
            if (high - low + 1 > best.length) best = band.slice(low, high + 1);
        }
    }
    return best;
}

/** Whether `count` players in the square are a hive of an alliance with `total` players on the map (`index`: 0 for its first base). */
function isHive(count, total, index) {
    if (count < HIVE_MIN) return false;
    return count > HIVE_BIG || count / total >= (index === 0 ? HIVE_SHARE : HIVE_NEXT_SHARE);
}

/** The box around some points, with `PAD` on every side: its middle and its size. */
function boxOf(points) {
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return { x: Math.round((x0 + x1) / 2), y: Math.round((y0 + y1) / 2), w: x1 - x0 + 2 * PAD, h: y1 - y0 + 2 * PAD };
}

/**
 * The hives of a map, the biggest first: `{ aid, tag, name, players, x, y, w, h }`, `players` being how many are in the square and
 * `x`, `y`, `w`, `h` the box around them. An alliance with two bases has two hives: the best square is taken, its players set
 * aside, and the rest looked at again (up to the rule for a further base). Nothing for a map that isn't one.
 */
export function findHives(map) {
    if (!map || !Array.isArray(map.cities)) return [];
    const alliances = new Map((Array.isArray(map.alliances) ? map.alliances : []).map((a) => [a?.aid, a]));
    const byAlliance = new Map();
    for (const row of map.cities) {
        if (!Array.isArray(row) || row.length < 7) continue;
        const [, , , , aid, x, y] = row;
        if (!aid || !Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (!byAlliance.has(aid)) byAlliance.set(aid, []);
        byAlliance.get(aid).push({ x, y });
    }
    const hives = [];
    for (const [aid, points] of byAlliance) {
        let rest = points;
        for (let index = 0; rest.length >= HIVE_MIN; index++) {
            const inside = bestSquare(rest);
            if (!isHive(inside.length, points.length, index)) break;
            const alliance = alliances.get(aid);
            hives.push({ aid, tag: String(alliance?.abbr ?? ''), name: String(alliance?.name ?? ''), players: inside.length, ...boxOf(inside) });
            const taken = new Set(inside);
            rest = rest.filter((p) => !taken.has(p));
        }
    }
    return hives.sort((a, b) => b.players - a.players || a.tag.localeCompare(b.tag));
}
