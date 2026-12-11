import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { lookup } from '../../public/shell/i18n.js';
import { BOARDS, boardRows, historyOf, playerRanks, rankText } from '../../public/shell/ranks.js';

// the saved rows are [id, name, tag, score, worldRank, exact, avatar]
const latest = {
    boards: {
        power: { cutoff: 900, rows: [[11, 'Ann', 'TAG', 1000, 26, 1, 'https://x.test/a.jpg'], [12, 'Bo', '', 950, 40, 0]] },
        kills: { cutoff: 0, rows: [[12, 'Bo', '', 70, 3, 1]] },
        heroes: { cutoff: 0, rows: [] },
        castle: { cutoff: 0, rows: [] },
    },
};

test('the rows of a board come in the server\'s order, with their place there', () => {
    assert.deepEqual(boardRows(latest, 'power'), [
        { uid: 11, name: 'Ann', tag: 'TAG', score: 1000, serverRank: 1, worldRank: 26, exact: true, avatar: 'https://x.test/a.jpg' },
        { uid: 12, name: 'Bo', tag: '', score: 950, serverRank: 2, worldRank: 40, exact: false, avatar: '' },
    ]);
    assert.deepEqual(boardRows(null, 'power'), []);
    assert.deepEqual(boardRows(latest, 'nothing'), []);
});

test('a player has a row on each board they are in, and none on the others', () => {
    const ranks = playerRanks(latest, 12);
    assert.deepEqual(BOARDS.filter((board) => ranks[board]), ['power', 'kills']);
    assert.equal(ranks.kills.serverRank, 1);
    assert.deepEqual(Object.values(playerRanks(latest, 99)), [null, null, null, null]);
    assert.deepEqual(Object.values(playerRanks(null, 12)), [null, null, null, null]);
});

test('a world place is written with apostrophe thousands, and a + where it is only a bound', () => {
    assert.equal(rankText(26, true), '#26');
    assert.equal(rankText(1234, true), "#1'234");
    assert.equal(rankText(1234, false), "#1'234+");
});

test('a player\'s days: the place, and whether it was only a bound; a day they were not ranked on is a gap', () => {
    const history = {
        days: [
            { date: '2026-12-10', ranks: { power: { 11: [30, 1], 12: [41, 0] } } },
            { date: '2026-12-11', ranks: { power: { 11: [26, 1] } } },
            { date: '2026-12-12', ranks: {} },
        ],
    };
    assert.deepEqual(historyOf(history, 12, 'power'), { dates: ['2026-12-10', '2026-12-11', '2026-12-12'], ranks: [41, null, null], inexact: [true, false, false] });
    assert.deepEqual(historyOf(history, 11, 'power').ranks, [30, 26, null]);
    assert.deepEqual(historyOf(null, 11, 'power'), { dates: [], ranks: [], inexact: [] });
});

test('every text key the page uses exists', () => {
    const read = (file) => readFileSync(new URL(`../../public/ranks/${file}`, import.meta.url), 'utf8');
    const english = JSON.parse(read('i18n/en.json'));
    const used = new Set([...read('app.js').matchAll(/\bt\('([\w.]+)'/g)].map((match) => match[1]));
    assert.ok(used.size > 15);
    for (const board of BOARDS) used.add(`board.${board}`); // used through a computed name
    for (const key of used) assert.notEqual(lookup(english, key), undefined, `missing text: ${key}`);
});
