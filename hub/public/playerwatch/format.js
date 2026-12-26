// The Player Watch page's pure helpers (no DOM): the rows, their order, what is drawn on the map and how old a reading is. `data` is the Worker's
// `GET /api/playerwatch/state`: `players` with their last `reading` (null before the first one), `kid` (the home server), `scanAt` (the tracker's
// last scan the readings come from), `now` (the Worker's clock when it answered).

/** The rows of the table: unshielded players first (what one has to look at), then shielded ones, then those without a reading, each by name. */
export function sortRows(players) {
    const rank = (player) => (player.reading === null ? 2 : player.reading.shielded ? 1 : 0);
    const name = (player) => player.reading?.nick || player.name;
    return [...players].sort((a, b) => rank(a) - rank(b) || name(a).localeCompare(name(b)));
}

/** The players the map shows: those with a reading in the home kingdom (`others`: how many are in another one and so not on this map). */
export function mapPlayers(players, kid) {
    const dots = players.filter((player) => player.reading && (player.reading.kid === null || player.reading.kid === kid));
    return { dots, others: players.filter((player) => player.reading && !dots.includes(player)).length };
}

/** How old a scan is, in seconds (never negative), null where the time isn't known. `nowMs` is the Worker's clock now. */
export const scanAgeSec = (scanAt, nowMs) => (scanAt === null || scanAt === undefined ? null : Math.max(0, (nowMs - scanAt) / 1000));

/** `X 537 : Y 422`, with the kingdom (`K128`) where it isn't the home one. */
export const placeText = ({ x, y, kid }, home) => `X ${x} : Y ${y}${kid !== null && kid !== home ? ` (K${kid})` : ''}`;
