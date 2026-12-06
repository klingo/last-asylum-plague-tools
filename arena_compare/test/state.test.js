import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HISTORY_DAYS, MAX_PLAYERS, REFRESH_COOLDOWN, emptyState, isFull, latestDay, markFailed, nextRefreshAllowedAt, parseQuery, playerFromProfile, recordDay } from '../src/state.js';
import { profileOf } from './helpers.js';

const NOW = new Date('2026-12-06T12:00:00Z');
const at = (iso) => Date.parse(iso) / 1000;
const snap = (power) => ({ power, teams: [], raven: null });

test('the add field: digits are an id, other text of 2 to 40 characters is a name', () => {
    assert.deepEqual(parseQuery(' 114509414527 '), { uid: '114509414527' });
    assert.deepEqual(parseQuery('Bella1401'), { name: 'Bella1401' });
    assert.deepEqual(parseQuery('12'), { name: '12' }); // too short for an id
    assert.equal(parseQuery(''), null);
    assert.equal(parseQuery('x'), null);
    assert.equal(parseQuery('a'.repeat(41)), null);
    assert.equal(parseQuery('<b>'), null);
    assert.equal(parseQuery(null), null);
});

test('a player record keeps the history and the added date across profile updates', () => {
    const first = playerFromProfile(profileOf(7, 'Anna'), null, NOW);
    assert.deepEqual([first.uid, first.name, first.tag, first.days], ['7', 'Anna', 'EXMP', []]);
    const withDay = recordDay(first, snap(1), at('2026-12-06T10:00:00Z'), NOW);
    const renamed = playerFromProfile({ ...profileOf(7, 'Anna2'), union_abbr: 'NEW' }, withDay, new Date('2026-12-07T12:00:00Z'));
    assert.deepEqual([renamed.name, renamed.tag, renamed.addedAt, renamed.days.length], ['Anna2', 'NEW', first.addedAt, 1]);
});

test('a read on the same game day replaces that day, a later one adds a day, newest first', () => {
    let player = playerFromProfile(profileOf(7, 'Anna'), null, NOW);
    player = recordDay(player, snap(1), at('2026-12-05T10:00:00Z'), NOW);
    player = recordDay(player, snap(2), at('2026-12-06T03:00:00Z'), NOW);
    player = recordDay(player, snap(3), at('2026-12-06T20:00:00Z'), NOW); // same game day
    assert.deepEqual(player.days.map((d) => [d.day, d.snap.power]), [['2026-12-06', 3], ['2026-12-05', 1]]);
    // a read just before the reset still belongs to the day before
    player = recordDay(player, snap(4), at('2026-12-06T01:00:00Z'), NOW);
    assert.deepEqual(player.days.map((d) => [d.day, d.snap.power]), [['2026-12-06', 3], ['2026-12-05', 4]]);
});

test('only the last 30 days are kept', () => {
    let player = playerFromProfile(profileOf(7, 'Anna'), null, NOW);
    for (let day = 0; day < 40; day++) {
        player = recordDay(player, snap(day), Date.parse('2026-11-01T12:00:00Z') / 1000 + day * 86400, NOW);
    }
    assert.equal(player.days.length, HISTORY_DAYS);
    assert.equal(player.days[0].snap.power, 39);
    assert.equal(player.days.at(-1).snap.power, 10);
});

test('a failed read marks the player and keeps the history; a good one clears the mark', () => {
    let player = recordDay(playerFromProfile(profileOf(7, 'Anna'), null, NOW), snap(1), at('2026-12-06T10:00:00Z'), NOW);
    player = markFailed(player, NOW);
    assert.equal(player.failed_at, NOW.toISOString());
    assert.equal(player.days.length, 1);
    assert.equal(recordDay(player, snap(2), at('2026-12-07T10:00:00Z'), NOW).failed_at, null);
});

test('latestDay skips a day without a snapshot', () => {
    const player = { days: [{ day: '2026-12-06', snap: null }, { day: '2026-12-05', snap: snap(5) }] };
    assert.equal(latestDay(player).day, '2026-12-05');
    assert.equal(latestDay({ days: [] }), null);
});

test('the list is full at MAX_PLAYERS others; the own player does not count', () => {
    const state = emptyState();
    state.meUid = '1';
    state.players['1'] = {};
    for (let i = 0; i < MAX_PLAYERS - 1; i++) state.players[String(100 + i)] = {};
    assert.equal(isFull(state), false);
    state.players['999'] = {};
    assert.equal(isFull(state), true);
});

test('a manual refresh waits for the cooldown', () => {
    const last = NOW.toISOString();
    assert.equal(nextRefreshAllowedAt(null, NOW), null);
    assert.equal(nextRefreshAllowedAt(last, new Date(NOW.getTime() + 60_000)), new Date(NOW.getTime() + REFRESH_COOLDOWN).toISOString());
    assert.equal(nextRefreshAllowedAt(last, new Date(NOW.getTime() + REFRESH_COOLDOWN)), null);
});
