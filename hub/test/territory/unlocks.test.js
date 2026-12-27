import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UNLOCKS, countdown, gameTimeMs, pendingUnlocks } from '../../public/territory/unlocks.js';

test('game time is UTC-2: its 00:00 is 02:00 UTC, which is 03:00 CET', () => {
    assert.equal(gameTimeMs('2026-12-30 00:00'), Date.UTC(2026, 11, 30, 2, 0));
    assert.equal(new Date(gameTimeMs('2026-12-30 00:00')).toISOString(), '2026-12-30T02:00:00.000Z');
    assert.equal(gameTimeMs('2027-01-17 23:30'), Date.UTC(2027, 0, 18, 1, 30)); // past midnight UTC: the next UTC day
    assert.throws(() => gameTimeMs('2026-12-30'), /not a game time/);
});

test('the announced unlocks are Lv.3 to Lv.6 cities and the Royal City, all at 15:00 CET (12:00 game time), in order', () => {
    assert.deepEqual(UNLOCKS.map((u) => u.level ?? u.kind), [3, 4, 5, 6, 'royal']);
    const cet = UNLOCKS.map((u) => new Date(gameTimeMs(u.at) + 3_600_000).toISOString().slice(0, 16)); // CET is UTC+1
    assert.deepEqual(cet, ['2026-12-30T15:00', '2027-01-02T15:00', '2027-01-06T15:00', '2027-01-09T15:00', '2027-01-17T15:00']);
    assert.deepEqual(UNLOCKS.map((u) => gameTimeMs(u.at)), [...UNLOCKS.map((u) => gameTimeMs(u.at))].sort((a, b) => a - b));
});

test('an unlock leaves the list the moment it is reached, and the list ends empty', () => {
    const at = (u) => gameTimeMs(u.at);
    assert.equal(pendingUnlocks(at(UNLOCKS[0]) - 1).length, 5);
    assert.deepEqual(pendingUnlocks(at(UNLOCKS[0])).map((u) => u.level ?? u.kind), [4, 5, 6, 'royal']); // reached: gone
    assert.deepEqual(pendingUnlocks(at(UNLOCKS[3])).map((u) => u.level ?? u.kind), ['royal']);
    assert.deepEqual(pendingUnlocks(at(UNLOCKS[4])), []);
    assert.equal(pendingUnlocks(0)[0].atMs, at(UNLOCKS[0]));
});

test('the countdown is whole days and HH:MM:SS, never negative', () => {
    assert.deepEqual(countdown(0), { days: 0, time: '00:00:00' });
    assert.deepEqual(countdown(-5000), { days: 0, time: '00:00:00' });
    assert.deepEqual(countdown(59_999), { days: 0, time: '00:00:59' });
    assert.deepEqual(countdown(3_661_000), { days: 0, time: '01:01:01' });
    assert.deepEqual(countdown(2 * 86_400_000 + 5 * 3_600_000 + 12 * 60_000 + 3_000), { days: 2, time: '05:12:03' });
});
