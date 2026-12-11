import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addServer, dayRanks, newCount, probesOf, worldRows } from '../../src/tools/ranks/count.js';
import { compactBoards } from '../../src/tools/ranks/snapshot.js';

const rows = (scores, first = 1) => scores.map((score, index) => [first + index, score, `P${first + index}`, 'TAG']);
const descending = (from, length) => Array.from({ length }, (_, index) => from - index);

/** A home server whose four boards are the same list, and a count against it. */
function setup(homeScores) {
    const home = { power: rows(homeScores), kills: rows(homeScores), heroes: rows(homeScores), castle: rows(homeScores) };
    const probes = probesOf(home);
    const count = newCount(probes);
    addServer(count, probes, home);
    return { home, probes, count };
}

test('a board is kept as ids, numeric scores, names and tags; a row without a usable id or score is left out; no boards list is no answer', () => {
    const compact = compactBoards({
        boards: [
            {
                slug: 'power',
                pulled_at: 200,
                rows: [
                    { rank: 1, id: 7, name: 'A', score: '1500', abbr: 'TAG', avatar_url: 'x' },
                    { rank: 2, id: 'x', name: 'B', score: '10' },
                    { rank: 3, id: 9, name: 'C', score: 'many' },
                    { rank: 4, id: 11, name: 'D', score: '5' },
                ],
            },
            { slug: 'alliance_power', pulled_at: 100, rows: [{ rank: 1, id: 20000001, name: 'Alliance', score: '99', abbr: 'AL' }] },
            { rows: [] },
        ],
    });
    assert.deepEqual(compact, { pulled_at: 100, boards: { power: [[7, 1500, 'A', 'TAG'], [11, 5, 'D', '']], alliance_power: [[20000001, 99, 'Alliance', 'AL']] } });
    assert.deepEqual(compactBoards({ boards: [{ slug: 'power', rows: [{ id: 7, name: 'A', score: '5', abbr: 'T', avatar_url: 'https://x.test/a.jpg' }, { id: 8, name: 'B', score: '4' }] }] }, { avatars: true }).boards.power, [[7, 5, 'A', 'T', 'https://x.test/a.jpg'], [8, 4, 'B', '', '']]);
    assert.equal(compactBoards({ error: 'x' }), null);
    assert.equal(compactBoards(null), null);
    assert.deepEqual(compactBoards({ boards: [] }), { pulled_at: null, boards: {} });
});

test('the home server alone: every place is its own place, equal scores share one', () => {
    const { home, count } = setup([50, 40, 40, 30]);
    const ranks = worldRows(home, count, true).power.rows.map((row) => row[4]);
    assert.deepEqual(ranks, [1, 2, 2, 4]);
});

test('another server adds the players above a probe; a tie is not above', () => {
    const { home, probes, count } = setup([100, 90, 80]);
    addServer(count, probes, { power: rows([95, 90, 85, 10], 500) });
    assert.deepEqual(worldRows(home, count, true).power.rows.map((row) => row[4]), [1, 3, 6]);
    // the other boards of that server were empty: their ranks stay the home server's
    assert.deepEqual(worldRows(home, count, true).kills.rows.map((row) => row[4]), [1, 2, 3]);
});

test('a rank is exact only where the score reaches the 100th score of every full board', () => {
    const { home, probes, count } = setup(descending(1000, 100)); // 1000 down to 901
    addServer(count, probes, { power: rows(descending(1024, 100), 500) }); // 1024 down to 925: a full board, its 100th is 925
    const { cutoff, rows: ranked } = worldRows(home, count, true).power;
    assert.equal(cutoff, 925);
    assert.deepEqual([ranked[0][4], ranked[0][5]], [25, 1]); // 1000: 24 above on the other server, exact
    assert.equal(ranked.find((row) => row[3] === 925)[5], 1); // equal to the cutoff: nobody outside is above
    assert.equal(ranked.find((row) => row[3] === 924)[5], 0); // below it: somebody outside may be above
    assert.equal(ranked.filter((row) => row[5] === 1).length, 76);
});

test('a board with fewer than 100 rows is complete: it sets no cutoff', () => {
    const { home, probes, count } = setup(descending(1000, 100));
    addServer(count, probes, { power: rows(descending(5000, 99), 500) });
    assert.equal(worldRows(home, count, true).power.cutoff, 901); // only the home server's own 100th
    assert.ok(worldRows(home, count, true).power.rows.every((row) => row[5] === 1));
});

test('with a server that could not be read, no rank is exact', () => {
    const { home, count } = setup([30, 20, 10]);
    assert.ok(worldRows(home, count, false).power.rows.every((row) => row[5] === 0));
});

test('a day keeps the world rank and exactness by player id', () => {
    const { home, count } = setup([30, 20]);
    assert.deepEqual(dayRanks(worldRows(home, count, true)).power, { 1: [1, 1], 2: [2, 1] });
});
