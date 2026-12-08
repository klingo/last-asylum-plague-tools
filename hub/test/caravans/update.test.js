import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeUpdate } from '../../src/tools/caravans/update.js';

const body = (extra = {}) => ({
    updates_paused: false,
    game_outage: false,
    job: null,
    queue_position: null,
    queue_length: 2,
    cooldown_remaining_sec: 316,
    ip_cooldown_remaining_sec: 282,
    ...extra,
});

test('normalizeUpdate keeps the server cooldown and leaves out the IP one', () => {
    assert.deepEqual(normalizeUpdate(body()), {
        paused: false,
        outage: false,
        job: null,
        queuePosition: null,
        queueLength: 2,
        cooldownSec: 316,
        cooldownTotalSec: 1800,
    });
    assert.equal(normalizeUpdate(body({ cooldown_remaining_sec: 0, ip_cooldown_remaining_sec: 900 })).cooldownSec, 0);
});

test('the total length of the cooldown is kept, 1800 where the tracker does not say', () => {
    assert.equal(normalizeUpdate(body({ cooldown_total_sec: 900 })).cooldownTotalSec, 900);
    assert.equal(normalizeUpdate(body()).cooldownTotalSec, 1800);
    assert.equal(normalizeUpdate(body({ cooldown_total_sec: 'x' })).cooldownTotalSec, 1800);
});

test('a job has its status and a whole percentage; a missing progress is 0', () => {
    assert.deepEqual(normalizeUpdate(body({ job: { status: 'running', progress_pct: 12.4 } })).job, { status: 'running', progressPct: 12 });
    assert.deepEqual(normalizeUpdate(body({ job: { status: 'queued' } })).job, { status: 'queued', progressPct: 0 });
    assert.deepEqual(normalizeUpdate(body({ job: { status: 'queued', progress_pct: null } })).job, { status: 'queued', progressPct: 0 });
});

test('the pauses and the queue are read as they are', () => {
    const paused = normalizeUpdate(body({ updates_paused: true, game_outage: true, queue_position: '3', queue_length: 5 }));
    assert.deepEqual([paused.paused, paused.outage, paused.queuePosition, paused.queueLength], [true, true, 3, 5]);
    assert.equal(normalizeUpdate(body({ cooldown_remaining_sec: -5 })).cooldownSec, 0);
    assert.equal(normalizeUpdate(body({ queue_length: undefined })).queueLength, 0);
});

test('what is not a status is null', () => {
    for (const bad of [null, undefined, 'text', 5, [], {}, { kid: 99 }, { job: null }]) assert.equal(normalizeUpdate(bad), null);
});
