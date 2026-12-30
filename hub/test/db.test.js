import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getDoc, getDocField, getDocIds, getTextsById, putDoc } from '../src/db.js';
import { isolate, makeEnv } from './helpers.js';

isolate();

test('getDocField reads one field of a document, parsed, and null for what is missing', async () => {
    const { DB } = makeEnv();
    await putDoc(DB, 'plunder', 'state', { me: { nick: 'Ann', x: 1, y: 2, list: [1, 'two'] }, targets: [1, 2, 3], text: 'a "quoted" word', nothing: null });
    assert.deepEqual(await getDocField(DB, 'plunder', 'state', '$.me'), { nick: 'Ann', x: 1, y: 2, list: [1, 'two'] });
    assert.equal(await getDocField(DB, 'plunder', 'state', '$.me.x'), 1);
    assert.equal(await getDocField(DB, 'plunder', 'state', '$.text'), 'a "quoted" word');
    assert.equal(await getDocField(DB, 'plunder', 'state', '$.nothing'), null);
    assert.equal(await getDocField(DB, 'plunder', 'state', '$.absent'), null);
    assert.equal(await getDocField(DB, 'plunder', 'other', '$.me'), null);
    assert.deepEqual(await getDocField(DB, 'plunder', 'state', '$'), await getDoc(DB, 'plunder', 'state'));
});

test('getDocIds lists the ids of one tool, getTextsById gives the texts of the ids asked for', async () => {
    const { DB } = makeEnv();
    for (const id of ['c', 'a', 'b']) await putDoc(DB, 'files', id, { id });
    await putDoc(DB, 'other', 'z', { id: 'z' });
    assert.deepEqual(await getDocIds(DB, 'files'), ['a', 'b', 'c']);
    assert.deepEqual(await getDocIds(DB, 'none'), []);
    assert.deepEqual((await getTextsById(DB, 'files', ['c', 'a', 'missing'])).map((row) => ({ ...row })), [
        { id: 'a', json: '{"id":"a"}' },
        { id: 'c', json: '{"id":"c"}' },
    ]);
    assert.deepEqual(await getTextsById(DB, 'files', []), []);
});
