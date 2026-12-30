import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lookupFailure, parseQuery, playerByNamePath, playerPath, queryPath } from '../src/tracker/players.js';

test('parseQuery: nine digits or more is an id, other text a name, nothing is null', () => {
    assert.deepEqual(parseQuery(' 114812657791 '), { uid: '114812657791' });
    assert.deepEqual(parseQuery('QueenSirox'), { name: 'QueenSirox' });
    assert.deepEqual(parseQuery('1234'), { name: '1234' });
    assert.equal(parseQuery('   '), null);
    assert.equal(parseQuery(undefined), null);
});

test('the paths of a player: by id, or by name on a server, and the one a query names', () => {
    assert.equal(playerPath('114812657791'), '/v1/players/114812657791');
    assert.equal(playerByNamePath(88, 'Queen Sirox'), '/v1/players/88/Queen%20Sirox');
    assert.equal(queryPath({ uid: '114812657791' }, 88), '/v1/players/114812657791');
    assert.equal(queryPath({ name: 'Queen' }, 88), '/v1/players/88/Queen');
});

test('a failed lookup becomes the answer the pages have a text for, a profile none', async () => {
    const answer = async (result) => {
        const failure = lookupFailure(result);
        return failure && [failure.status, await failure.json()];
    };
    assert.equal(lookupFailure({ ok: true, status: 200 }), null);
    assert.deepEqual(await answer(null), [502, { error: 'keys_used_up' }]);
    assert.deepEqual(await answer({ ok: false, status: 404 }), [404, { error: 'not_found' }]);
    assert.deepEqual(await answer({ ok: false, status: 401 }), [502, { error: 'tracker_rejected', upstream: 401 }]);
    assert.deepEqual(await answer({ ok: false, status: 429 }), [502, { error: 'tracker_limit', upstream: 429 }]);
    assert.deepEqual(await answer({ ok: false, status: 500 }), [502, { error: 'lookup_failed', upstream: 500 }]);
});
