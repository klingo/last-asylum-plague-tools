// The Player Watch page's pure helpers (no DOM): the rows, their order, what is drawn on the map and how old a reading is. `data` is the Worker's
// `GET /api/playerwatch/state`: `players` with their last `reading` (null before the first one), `kid` (the home server), `scanAt` (the tracker's
// last scan the readings come from), `now` (the Worker's clock when it answered). A player's `gathers` are the fields they gather on (see the end of the file).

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

// ---- gatherings ---------------------------------------------------------------------------------------------------
// A player's `gathers` come with the state (`gatherOf` in src/tools/playerwatch/detect.js): `{ kind, type, level, x, y, amount, perHour, startedAt, endsAt }`,
// `kind` herb / grain / timber / diamond (null where unknown), `endsAt` the estimated end in ms (null where there is none).

/** The game's resources a gathering can be of, as the files of `/assets/icons/<kind>.png` (`diamond.png` is the user's to add). */
export const GATHER_KINDS = ['grain', 'herb', 'timber', 'diamond'];

/** How long a gathering still takes at `nowMs` (the Worker's clock), in ms: null where the end isn't known, below 0 once the estimate is past. */
export const gatherLeftMs = (gather, nowMs) => (gather.endsAt === null || gather.endsAt === undefined ? null : gather.endsAt - nowMs);

/** A player's gatherings, the ones that end first first (those with no estimate last). */
export const sortGathers = (gathers = []) => [...gathers].sort((a, b) => (a.endsAt ?? Number.MAX_SAFE_INTEGER) - (b.endsAt ?? Number.MAX_SAFE_INTEGER));

/**
 * What the map shows of the gatherings at `nowMs`: `{ uid, name, tag, shielded, gather, from }` for each of the players' gatherings whose estimated end is not past (an end that
 * isn't known stays), `from` the place of the player's own city on the home map (`kid`) for the line to it, null where the player isn't there.
 */
export function mapGathers(players, kid, nowMs) {
    return players.flatMap((player) => {
        const { reading } = player;
        const from = reading && (reading.kid === null || reading.kid === kid) ? { x: reading.x, y: reading.y } : null;
        return sortGathers(player.gathers)
            .filter((gather) => gather.endsAt === null || gather.endsAt > nowMs)
            .map((gather) => ({ uid: player.uid, name: reading?.nick || player.name, tag: reading?.tag ?? '', shielded: reading ? reading.shielded : null, gather, from }));
    });
}

/** The time left (ms, above 0) as the units the page puts in words: `[['h', 2], ['min', 13]]`, `[['min', 47]]`, `[['d', 1], ['h', 3]]`, `[['lt1', 1]]` for under a minute. */
export function leftParts(ms) {
    const minutes = Math.round(ms / 60_000);
    if (minutes < 1) return [['lt1', 1]];
    if (minutes < 60) return [['min', minutes]];
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return minutes % 60 ? [['h', hours], ['min', minutes % 60]] : [['h', hours]];
    return hours % 24 ? [['d', Math.floor(hours / 24)], ['h', hours % 24]] : [['d', Math.floor(hours / 24)]];
}
