/** The one-off scripts of step 2 (deleted with them). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareArena, comparePlunder, compareSquads } from '../scripts/compare.js';
import { CHUNK, documentsOf, statements } from '../scripts/import.js';
import { getDoc } from '../src/db.js';
import { loadState } from '../src/tools/arena/index.js';
import { fakeD1 } from './d1.js';

const file = `{"uid": 7, "name": "O'Neil", "names": [["2026-12-04","O'Neil"]], "days": [["2026-12-04",[]]]}`;

test('what the old tools stored is read back from the database as it was, long and awkward texts included', async () => {
    const long = `ü'"😀`.repeat(CHUNK / 2);
    const { documents, report } = documentsOf({
        plunder: { me: null, targets: { 5: { uid: '5', nick: long } } },
        arena: { meUid: '1', refreshedAt: null, lastAttemptAt: 'x', players: { 1: { uid: '1', days: [{}, {}] } } },
        squads: { files: [{ name: '7.json', text: file }], meta: { date: '2026-12-04' } },
    });
    assert.deepEqual(report, ['Plunder Watch: 1 targets', 'Arena Compare: 1 players, 2 days', 'Squad ranking: 1 players, data of 2026-12-04']);
    const db = fakeD1();
    for (const [tool, id, json] of documents) {
        const sql = statements(tool, id, json, 1);
        for (const one of sql) assert.ok(Buffer.byteLength(one) < 100_000, `${tool}: ${Buffer.byteLength(one)} bytes`);
        db.sqlite.exec(sql.join('\n'));
    }
    assert.equal((await getDoc(db, 'plunder', 'state')).targets[5].nick, long);
    assert.deepEqual(await loadState({ DB: db }), { meUid: '1', meName: null, names: null, refreshedAt: null, players: { 1: { uid: '1', days: [{}, {}] } } });
    assert.equal((await getDoc(db, 'squad_players', '7')).name, "O'Neil");
});

test('what is missing is left out and said so; what is not the right data stops the import', () => {
    const { documents, report } = documentsOf({ plunder: null, arena: null, squads: null });
    assert.deepEqual(documents, []);
    assert.equal(report.filter((line) => line.endsWith('nothing to import')).length, 3);
    assert.throws(() => documentsOf({ plunder: {} }), /no targets/);
    assert.throws(() => documentsOf({ arena: {} }), /no players/);
    assert.throws(() => documentsOf({ squads: { files: [{ name: '1.json', text: '{' }] } }));
});

test('the comparison says what is only on one side and what differs', () => {
    const target = (uid, x) => ({ uid, nick: `T${uid}`, kid: 127, x, y: 1, ratio: null });
    assert.deepEqual(comparePlunder({ targets: [target('1', 1)] }, { targets: [target('1', 1)] }), []);
    assert.equal(comparePlunder({ targets: [target('1', 1), target('2', 2)] }, { targets: [target('1', 9), target('3', 3)] }).length, 3);
    const player = { uid: '1', name: 'A', trend: [1], latest: null };
    assert.deepEqual(compareArena({ players: [player] }, { players: [{ ...player, trend: [1, 2] }] }).length, 1);
    const member = { uid: 1, name: 'A', place: 1, total: 5 };
    assert.deepEqual(compareSquads({ members: [member] }, { members: [member] }), []);
});
