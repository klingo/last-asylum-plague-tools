import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RESET_HOUR_UTC, gameDay, gameDayEnd, serverClock, serverDate } from '../../public/shell/game-time.js';

test('the game clock is UTC−2: its day resets at 02:00 UTC', () => {
    assert.equal(RESET_HOUR_UTC, 2);
    assert.equal(serverDate(Date.UTC(2026, 11, 8, 1, 30)).toISOString(), '2026-12-07T23:30:00.000Z');
    assert.equal(serverClock(Date.UTC(2026, 11, 8, 1, 30)), '23:30 ST');
    assert.equal(gameDay(Date.UTC(2026, 11, 8, 1, 59)), '2026-12-07');
    assert.equal(gameDay(Date.UTC(2026, 11, 8, 2, 0)), '2026-12-08');
    assert.equal(gameDayEnd('2026-12-31'), Date.UTC(2027, 0, 1, 2)); // over a month's end
});
