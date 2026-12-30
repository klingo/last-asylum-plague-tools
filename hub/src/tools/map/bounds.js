/**
 * The edges of a map (pure, no I/O): the key API's map has `bounds`, a `{ min, max }`, 1 and 1000 on every server seen. The
 * playable squares run from `min` to `max - 1` (X and Y 1 to 999, checked in the game); `max` itself, like 0, is the border line
 * around the world and nothing can stand there. The page draws the border and the playable ground from these, so a server with
 * another size would draw right.
 */

import { DEFAULT_BOUNDS } from '../../../public/shell/map.js'; // what is used where a map has no (usable) `bounds`: the numbers seen on every server

export { DEFAULT_BOUNDS };

/** The map's `{ min, max }`: whole numbers with `0 <= min < max - 1` (room for a square), else `DEFAULT_BOUNDS`. */
export function mapBounds(map) {
    const { min, max } = map?.bounds ?? {};
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max - min < 2 || max > 100_000) return { ...DEFAULT_BOUNDS };
    return { min, max };
}
