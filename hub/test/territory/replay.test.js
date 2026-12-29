import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changedTiles, ownersAt, replaySteps } from '../../public/territory/replay.js';

const utc = (day, hour, minute = 0) => Date.UTC(2026, 11, day, hour, minute); // December 2026
const SOIM = 16_805_095;
const FLOK = 16_806_461;
const WINK = 16_806_738;
const holder = (aid, tag) => ({ aid, tag, source: 'api' });
const take = (id, tag, from, at, aid = null, fromAid = null) => ({ id, kind: 'take', tag, from, aid, fromAid, at, since: at - 600_000 });
const abandon = (id, tag, at, aid = null) => ({ id, kind: 'abandon', tag, from: null, aid, fromAid: null, at, since: at - 600_000 });

test('the steps are the daily resets (02:00 UTC) from the oldest change on up to now, none without changes', () => {
    assert.deepEqual(replaySteps([], utc(29, 13)), []);
    const changes = [take('962:337', 'SOIM', null, utc(29, 9)), take('887:262', 'WINK', 'WLV', utc(27, 12, 58))]; // newest first, as the route gives them
    assert.deepEqual(replaySteps(changes, utc(29, 13)), [utc(28, 2), utc(29, 2)]);
    assert.deepEqual(replaySteps(changes, utc(29, 1, 59)), [utc(28, 2)], 'a reset still to come is no step');
    assert.deepEqual(replaySteps(changes, utc(29, 2)), [utc(28, 2), utc(29, 2)], 'a reset that is just now is a step');
    assert.deepEqual(replaySteps(changes, utc(27, 20)), [], 'no reset since the first change yet');
    assert.deepEqual(replaySteps([take('962:337', 'SOIM', null, utc(28, 2))], utc(28, 3)), [utc(28, 2)], 'a change exactly at a reset is in the map of that reset');
    assert.deepEqual(replaySteps([take('962:337', 'SOIM', null, utc(28, 2, 1))], utc(29, 3)), [utc(29, 2)], 'a change a minute after a reset is in the next one');
});

test('the owners at a moment are the current ones with the later changes undone: a take gives the tile back to who it was taken from, an abandon to who gave it up', () => {
    const current = { '962:337': holder(SOIM, 'SOIM'), '887:262': holder(FLOK, 'FLOK'), '812:337': holder(SOIM, 'SOIM') };
    const changes = [
        take('887:262', 'FLOK', 'SOIM', utc(29, 10), FLOK, SOIM), // FLOK took it from SoIM
        take('962:337', 'SOIM', null, utc(29, 5), SOIM, null), // SoIM took it from nobody
        abandon('737:337', 'NSK', utc(28, 20), 13), // NSK gave it up: nobody holds it now
    ];
    const before = ownersAt(current, changes, utc(29, 2)); // after the abandon, before the two takes
    assert.deepEqual(before['887:262'], holder(SOIM, 'SOIM'));
    assert.equal(before['962:337'], undefined);
    assert.deepEqual(before['812:337'], holder(SOIM, 'SOIM')); // untouched
    assert.equal(before['737:337'], undefined);
    const earlier = ownersAt(current, changes, utc(28, 2)); // before the abandon too
    assert.deepEqual(earlier['737:337'], holder(13, 'NSK'));
    assert.deepEqual(ownersAt(current, changes, utc(29, 12)), current, 'nothing after the moment: the same owners');
    assert.deepEqual(current['962:337'], holder(SOIM, 'SOIM'), 'the current owners are not changed');
});

test('a tile that changed hands several times is undone in order, whatever the order of the list', () => {
    const current = { '887:262': holder(FLOK, 'FLOK') };
    const changes = [
        take('887:262', 'FLOK', 'NSK', utc(29, 9), FLOK, 13), // NSK to FLOK
        take('887:262', 'NSK', 'SOIM', utc(28, 20), 13, SOIM), // SoIM to NSK
        take('887:262', 'SOIM', null, utc(28, 4), SOIM, null), // nobody to SoIM
    ];
    for (const list of [changes, [...changes].reverse()]) {
        assert.deepEqual(ownersAt(current, list, utc(29, 2))['887:262'], holder(13, 'NSK'));
        assert.deepEqual(ownersAt(current, list, utc(28, 12))['887:262'], holder(SOIM, 'SOIM'));
        assert.equal(ownersAt(current, list, utc(28, 2))['887:262'], undefined);
    }
});

test('the Royal City is a tile like the others, and an alliance that renamed itself wears the tag the map gives it now through the whole history', () => {
    const current = { '500:500': holder(FLOK, 'FLOK'), '962:337': holder(WINK, 'WINK') };
    const changes = [
        take('500:500', 'FLOK', 'SOIM', utc(29, 6), FLOK, SOIM),
        take('962:337', 'WINK', null, utc(28, 22), WINK, null),
        abandon('887:262', 'WLV', utc(28, 18), WINK), // stored while the alliance was still WLV
    ];
    const old = ownersAt(current, changes, utc(28, 12));
    assert.deepEqual(old['500:500'], holder(SOIM, 'SOIM'));
    assert.equal(old['962:337'], undefined);
    assert.deepEqual(old['887:262'], holder(WINK, 'WINK'), 'WLV is WINK: the same id, the live tag');
    assert.deepEqual(ownersAt(current, changes, utc(28, 12)), ownersAt(current, [...changes].reverse(), utc(28, 12)));
});

test('a holder without an alliance id keeps the tag stored with the change', () => {
    const current = { '887:262': holder(null, 'NEW') };
    const changes = [take('887:262', 'NEW', 'OLD', utc(29, 9))];
    assert.deepEqual(ownersAt(current, changes, utc(29, 2))['887:262'], holder(null, 'OLD'));
});

test('the changed tiles are the net difference: a tile taken and given up again in the day is not outlined, one that went to another alliance is', () => {
    const start = { '962:337': holder(SOIM, 'SOIM'), '887:262': holder(FLOK, 'FLOK'), '812:337': holder(SOIM, 'SOIM') };
    const end = { '962:337': holder(SOIM, 'SOIM'), '887:262': holder(SOIM, 'SOIM'), '737:337': holder(FLOK, 'FLOK') };
    assert.deepEqual([...changedTiles(start, end)].sort(), ['737:337', '812:337', '887:262']); // changed hands, given up, newly held
    assert.equal(changedTiles(start, start).size, 0);
    assert.equal(changedTiles({}, {}).size, 0);
    // by id: a new tag on the same alliance is no change; without ids the tags are compared
    assert.equal(changedTiles({ a: holder(WINK, 'WLV') }, { a: holder(WINK, 'WINK') }).size, 0);
    assert.equal(changedTiles({ a: holder(null, 'X') }, { a: holder(null, 'X') }).size, 0);
    assert.equal(changedTiles({ a: holder(null, 'X') }, { a: holder(null, 'Y') }).size, 1);
    assert.equal(changedTiles({ a: holder(SOIM, 'X') }, { a: holder(null, 'X') }).size, 0, 'one side has no id: the tags decide');
});
