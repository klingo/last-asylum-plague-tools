import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    MAX_PER_TICK,
    alertLine,
    batchSize,
    configSignature,
    dayOf,
    detectChanges,
    formatAlerts,
    formatPower,
    nextBatch,
    nextMidnight,
    readConfig,
    ticksLeftToday,
    watchedUids,
} from '../src/watch.js';

const NOON = new Date('2026-11-30T12:00:00Z');

test('ticksLeftToday counts the 5-minute ticks to the UTC midnight, the current one included', () => {
    assert.equal(ticksLeftToday(new Date('2026-11-30T00:00:00Z')), 288);
    assert.equal(ticksLeftToday(NOON), 144);
    assert.equal(ticksLeftToday(new Date('2026-11-30T23:56:00Z')), 1);
    assert.equal(ticksLeftToday(new Date('2026-11-30T23:59:59Z')), 1);
});

test('dayOf and nextMidnight are on UTC days', () => {
    assert.equal(dayOf(new Date('2026-11-30T23:59:59Z')), '2026-11-30');
    assert.equal(nextMidnight(new Date('2026-11-30T23:59:59Z')), Date.parse('2026-12-01T00:00:00Z'));
});

test('batchSize spreads the budget left over the ticks left', () => {
    assert.equal(batchSize({ budget: 900, used: 0, now: new Date('2026-11-30T00:00:00Z') }), 4); // 900 / 288 = 3.1
    assert.equal(batchSize({ budget: 900, used: 450, now: NOON }), 4); // 450 / 144 = 3.1
    assert.equal(batchSize({ budget: 288, used: 0, now: new Date('2026-11-30T00:00:00Z') }), 1);
});

test('batchSize never overspends: nothing left, the API\'s remaining, the per-tick cap', () => {
    assert.equal(batchSize({ budget: 900, used: 900, now: NOON }), 0);
    assert.equal(batchSize({ budget: 900, used: 950, now: NOON }), 0);
    assert.equal(batchSize({ budget: 900, used: 0, remaining: 0, now: NOON }), 0);
    assert.equal(batchSize({ budget: 900, used: 0, remaining: 2, now: new Date('2026-11-30T23:56:00Z') }), 2);
    assert.equal(batchSize({ budget: 900, used: 0, now: new Date('2026-11-30T23:56:00Z') }), MAX_PER_TICK);
});

test('nextBatch takes the next n and wraps round', () => {
    const list = ['a', 'b', 'c', 'd', 'e'];
    assert.deepEqual(nextBatch(list, 0, 2), { batch: ['a', 'b'], cursor: 2 });
    assert.deepEqual(nextBatch(list, 4, 3), { batch: ['e', 'a', 'b'], cursor: 2 });
    assert.deepEqual(nextBatch(list, 3, 10), { batch: ['d', 'e', 'a', 'b', 'c'], cursor: 3 });
    assert.deepEqual(nextBatch(list, 1, 0), { batch: [], cursor: 1 });
    assert.deepEqual(nextBatch([], 3, 4), { batch: [], cursor: 0 });
});

test('readConfig takes lists as arrays or comma separated text', () => {
    const config = readConfig({ SERVER: '127', ALLIANCES: ['STBF', ' NML '], PLAYERS: 'Anna, Bob,', FRESH: 'true' });
    assert.deepEqual(config, {
        server: 127,
        alliances: ['STBF', 'NML'],
        players: ['Anna', 'Bob'],
        dailyBudget: 900,
        fresh: true,
    });
    const empty = readConfig({ SERVER: 1, DAILY_BUDGET: '500' });
    assert.deepEqual([empty.alliances, empty.players, empty.dailyBudget, empty.fresh], [[], [], 500, false]);
    assert.notEqual(configSignature(config), configSignature(empty));
});

test('watchedUids joins the rosters and the names, without twins, in a stable order', () => {
    const state = { alliances: { A: ['30', '10'], B: ['20', '10'] }, nameToUid: { x: '5', y: '30' } };
    assert.deepEqual(watchedUids(state), ['5', '10', '20', '30']);
});

const profile = (shielding, extra = {}) => ({
    shielding,
    nick: 'Anna',
    union_abbr: 'STBF',
    sid: 127,
    x: 537,
    y: 422,
    power: 189_599_950,
    map_updated_at: 1000,
    ...extra,
});

test('detectChanges alerts only on shielded > unshielded', () => {
    const shielded = detectChanges(undefined, profile(1));
    assert.equal(shielded.alert, false); // first sighting: stored only
    assert.equal(shielded.entry.shielding, 1);

    assert.equal(detectChanges(undefined, profile(0)).alert, false);
    assert.equal(detectChanges(shielded.entry, profile(1)).alert, false);
    assert.equal(detectChanges(shielded.entry, profile(0)).alert, true);

    const open = detectChanges(shielded.entry, profile(0)).entry;
    assert.equal(detectChanges(open, profile(0)).alert, false); // still open: no second alert
    assert.equal(detectChanges(open, profile(1)).alert, false); // shielded again: silent
});

test('detectChanges keeps what it knows when the profile lacks something', () => {
    const prev = detectChanges(undefined, profile(1)).entry;
    assert.equal(detectChanges(prev, { nick: 'Anna' }).entry, prev); // no shield field: nothing learned
    const moved = detectChanges(prev, profile(0, { x: null, y: null, union_abbr: undefined })).entry;
    assert.deepEqual([moved.x, moved.y, moved.abbr], [537, 422, 'STBF']);
    assert.equal(detectChanges(undefined, { nick: 'Anna' }).entry, undefined);
});

test('formatPower', () => {
    assert.deepEqual([189_599_950, 5_722_747_330, 42_000, 999, null].map(formatPower), [
        '189.6M',
        '5.7B',
        '42.0K',
        '999',
        '?',
    ]);
});

test('alertLine shows who, where, the server, the power and the age of the data', () => {
    const entry = detectChanges(undefined, profile(0, { map_updated_at: NOON.getTime() / 1000 - 2.3 * 3600 })).entry;
    assert.equal(
        alertLine(entry, NOON),
        '🔓 **Anna** [STBF] unshielded at **X 537 : Y 422** (K127) · power 189.6M · map data 2.3 h old',
    );
});

test('alertLine copes with missing coordinates and escapes markdown in names', () => {
    const entry = { x: null, y: null, nick: 'a_b*c', abbr: '', kid: null, power: null, map_updated_at: null };
    assert.equal(alertLine(entry, NOON), '🔓 **a\\_b\\*c** unshielded at unknown coordinates · power ?');
});

test('formatAlerts is one message, or several when too long', () => {
    const entry = detectChanges(undefined, profile(0)).entry;
    assert.deepEqual(formatAlerts([], NOON), []);
    assert.equal(formatAlerts([entry, entry], NOON).length, 1);
    const many = formatAlerts(Array(60).fill(entry), NOON);
    assert.ok(many.length > 1);
    assert.ok(many.every((message) => message.length <= 2000));
    assert.equal(many.join('\n').split('\n').length, 60);
});
