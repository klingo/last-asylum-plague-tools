import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockSquads } from '../../dev/mock-squads.js';
import { rankingFrom } from '../../public/squads/ranking.js';

const TODAY = new Date('2027-03-01T12:00:00Z');

test('the mock squad players read back as a ranking with every special case in it', () => {
    const { players, meta } = mockSquads(TODAY);
    assert.equal(players.length, 40);
    assert.equal(meta.date, '2027-03-01');
    const files = players.map(({ text }) => JSON.parse(text));
    const { ranking, players: details } = rankingFrom({ alliance: 'SoIM', staleDays: 14, historyDays: 90, meta, players: files });
    const rows = ranking.members;
    assert.equal(rows.length, 39);
    assert.equal(ranking.former.length, 1, 'one member has left');
    assert.ok(rows.some((row) => row.total === null && row.place === null), 'a member without any squad comes last, with no place');
    assert.ok(rows.some((row) => row.change === 'new'), 'a new member');
    assert.ok(rows.some((row) => typeof row.change === 'number' && row.change !== 0), 'places that moved');
    const nowSeconds = TODAY.getTime() / 1000;
    assert.ok(rows.some((row) => row.seenAt !== null && nowSeconds - row.seenAt > 14 * 86_400), 'a row that is shown faint');
    assert.equal(rows.filter((row) => row.outdated).length, 1, 'a row with outdated squads');
    assert.equal(details.get(String(files[39].uid)).names.length, 1, 'a renamed player (the details list the earlier names)');
});

test('the mock squad players are the same every time, only the dates move', () => {
    const [a, b] = [mockSquads(TODAY), mockSquads(new Date(TODAY.getTime() + 86_400_000))];
    assert.deepEqual(a.players.map((p) => p.uid), b.players.map((p) => p.uid));
    assert.equal(mockSquads(TODAY).players[0].text, a.players[0].text);
});
