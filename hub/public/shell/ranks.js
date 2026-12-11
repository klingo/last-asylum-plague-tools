// What the pages do with the saved world ranks (`GET /api/ranks/latest` and `/history`, written by src/tools/ranks/job.js): the rows
// of a board, a player's place on each, and a player's days (pure, no DOM: test/ranks/page.test.js imports it in Node). The world
// ranks page and the squad ranking's player details use it.
import { fmt } from './format.js';

/** The player boards, in the order the page shows them (the tracker's slugs; their names are the pages' `board.<slug>` texts). */
export const BOARDS = ['power', 'kills', 'heroes', 'castle'];

/** A saved row `[id, name, tag, score, worldRank, exact, avatar]` as an object; `index` is its place on the server. */
const rowOf = ([uid, name, tag, score, worldRank, exact, avatar], index) => ({ uid, name, tag, score, serverRank: index + 1, worldRank, exact: exact === 1, avatar: avatar ?? '' });

/** The server's rows of a board, best first (none before the first sweep). */
export const boardRows = (latest, board) => (latest?.boards?.[board]?.rows ?? []).map(rowOf);

/** A player's row on each board, or null on the boards they are not in the server's top 100 of. */
export const playerRanks = (latest, uid) => Object.fromEntries(BOARDS.map((board) => [board, boardRows(latest, board).find((row) => row.uid === uid) ?? null]));

/** A world place: `#1'234`, with a `+` where it is only a bound (players outside other servers' top 100 may be ahead). */
export const rankText = (rank, exact) => `#${fmt(rank)}${exact ? '' : '+'}`;

/**
 * A player's world place on a board over the kept days (`history` is the answer of `/history`): the dates, the place on each
 * (null on a day they were not in the server's top 100) and whether it was only a bound (`inexact`).
 */
export function historyOf(history, uid, board) {
    const days = history?.days ?? [];
    const entries = days.map((day) => day.ranks?.[board]?.[uid] ?? null);
    return {
        dates: days.map((day) => day.date),
        ranks: entries.map((entry) => (entry === null ? null : entry[0])),
        inexact: entries.map((entry) => entry !== null && entry[1] !== 1),
    };
}
