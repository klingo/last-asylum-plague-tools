/**
 * The world rank, counted without ever holding every server's players at once (a free Worker has 10 ms of CPU per run).
 * The "probes" are the home server's top 100 of each player board; every other server's board is run past them once, which
 * adds to each probe how many players of that server have a higher score. A probe's world rank is 1 + the sum of those
 * (equal scores share a place). `count` is plain data (`{ above, cutoff }`), saved in the job's state between runs.
 *
 * Only a server's top 100 is known, so the rank is exact only where nobody outside a top 100 can be above the probe: its score
 * is at least every full board's 100th score (`cutoff`; a server with fewer than 100 rows is known to the last player) and every
 * server was read. Otherwise the true rank can only be worse: the page says "or lower". Pure.
 */
import { PLAYER_BOARDS, TOP } from './snapshot.js';

/** The probes' scores of the home server's boards, best first: `{ power: [187301477, ...], ... }`. */
export const probesOf = (home) => Object.fromEntries(PLAYER_BOARDS.map((slug) => [slug, (home[slug] ?? []).map((row) => row[1])]));

/** An empty count for these probes. */
export function newCount(probes) {
    return {
        above: Object.fromEntries(PLAYER_BOARDS.map((slug) => [slug, probes[slug].map(() => 0)])),
        cutoff: Object.fromEntries(PLAYER_BOARDS.map((slug) => [slug, 0])),
    };
}

/** How many of the ascending `sorted` scores are higher than `value`. */
function higherThan(sorted, value) {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (sorted[middle] > value) high = middle;
        else low = middle + 1;
    }
    return sorted.length - low;
}

/** Adds one server's boards (`{ <slug>: [[id, score, ...]] }`, as `compactBoards` keeps them) to the count. */
export function addServer(count, probes, boards) {
    for (const slug of PLAYER_BOARDS) {
        const sorted = (boards[slug] ?? []).map((row) => row[1]).sort((a, b) => a - b);
        probes[slug].forEach((score, index) => {
            count.above[slug][index] += higherThan(sorted, score);
        });
        if (sorted.length >= TOP) count.cutoff[slug] = Math.max(count.cutoff[slug], sorted[sorted.length - TOP]);
    }
}

/**
 * The home server's rows with their world rank: `{ <slug>: { cutoff, rows: [[id, name, abbr, score, worldRank, exact, avatar]] } }`
 * in the server's own order (the place there is the row's index + 1; `avatar` is the tracker's link, "" for none). `complete`: every server was read.
 */
export function worldRows(home, count, complete) {
    return Object.fromEntries(
        PLAYER_BOARDS.map((slug) => [
            slug,
            {
                cutoff: count.cutoff[slug],
                rows: (home[slug] ?? []).map(([id, score, name, abbr, avatar = ''], index) => [
                    id,
                    name,
                    abbr,
                    score,
                    1 + count.above[slug][index],
                    complete && score >= count.cutoff[slug] ? 1 : 0,
                    avatar,
                ]),
            },
        ]),
    );
}

/** What a day keeps of the ranks, for the history: `{ <slug>: { <id>: [worldRank, exact] } }`. */
export function dayRanks(boards) {
    return Object.fromEntries(
        Object.entries(boards).map(([slug, { rows }]) => [slug, Object.fromEntries(rows.map(([id, , , , rank, exact]) => [id, [rank, exact]]))]),
    );
}
