import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COOLDOWN_MS, JOB_STALE_MS, POLL_MIN_MS, PROBLEM_MS, afterJob, afterStart, emptyState, isActive, pollDelayMs, publicState, settle } from '../../src/tools/caravans/update.js';

const NOW = 1_800_000_000_000;
const queued = { job_id: 36500, status: 'queued', queue_position: 1, eta_sec: 38 };

test('a scan that is started is a job, and the server has its ten minutes from then', () => {
    const state = afterStart(202, queued, NOW);
    assert.deepEqual(state.job, { id: 36500, status: 'queued', progressPct: 0, queuePosition: 1, etaSec: 38, pollAfterMs: null, error: null, readAt: NOW });
    assert.equal(state.nextAt, NOW + COOLDOWN_MS);
    assert.equal(isActive(state), true);
});

test("joining somebody else's scan does not use the cooldown, and no job id is not a job", () => {
    const before = { ...emptyState(), nextAt: NOW + 5000 };
    assert.equal(afterStart(202, { ...queued, joined: true }, NOW, before).nextAt, NOW + 5000);
    assert.equal(afterStart(202, { status: 'queued' }, NOW), null);
});

test("a fresh map ends the question: no job, the next scan when the tracker says, and the views older than now are read again", () => {
    const state = afterStart(200, { fresh: true, next_update_after_sec: 240 }, NOW, afterStart(202, queued, NOW - 60_000));
    assert.deepEqual([state.job, state.nextAt, state.doneAt], [null, NOW + 240_000, NOW]);
    assert.equal(afterStart(200, { fresh: true }, NOW).nextAt, NOW + COOLDOWN_MS);
});

test('the cooldown of this key (429) says when the next scan is possible, in the detail or at the top', () => {
    assert.equal(afterStart(429, { detail: { error: 'update_cooldown', retry_after_sec: 300 } }, NOW).nextAt, NOW + 300_000);
    assert.equal(afterStart(429, { error: 'update_cooldown', retry_after_sec: 60 }, NOW).nextAt, NOW + 60_000);
    assert.equal(afterStart(429, { detail: { error: 'update_cooldown' } }, NOW).nextAt, NOW + COOLDOWN_MS);
});

test('an outage or paused updates (503) are shown for a few minutes and change nothing else', () => {
    const state = afterStart(503, { detail: { error: 'game_outage' } }, NOW, { ...emptyState(), nextAt: 5 });
    assert.deepEqual([state.problem, state.nextAt], [{ code: 'game_outage', until: NOW + PROBLEM_MS }, 5]);
    assert.equal(afterStart(503, { error: 'map_updates_unavailable' }, NOW).problem.code, 'map_updates_unavailable');
});

test('an answer that is none of the documented ones is null', () => {
    for (const [status, body] of [[200, { ok: true }], [429, { detail: { error: 'rate_limited' } }], [503, { detail: { error: 'busy' } }], [500, {}], [202, null], [200, 'x']]) {
        assert.equal(afterStart(status, body, NOW), null, `${status} ${JSON.stringify(body)}`);
    }
});

test('a job moves on with what the tracker says of it, and the job id stays', () => {
    const started = afterStart(202, queued, NOW);
    const running = afterJob(started, 200, { status: 'scanning', progress_pct: 41.6, eta_sec: 14, poll_after_ms: 1500 }, NOW + 20_000);
    assert.deepEqual([running.job.id, running.job.status, running.job.progressPct, running.job.etaSec, running.job.readAt], [36500, 'scanning', 42, 14, NOW + 20_000]);
    assert.equal(pollDelayMs(running.job), 1500);
    assert.equal(pollDelayMs(started.job), POLL_MIN_MS); // never faster than the tracker allows
    assert.equal(isActive(running), true);
});

test('a job that is done sets doneAt and stops being active; the cooldown stays', () => {
    const done = afterJob(afterStart(202, queued, NOW), 200, { status: 'done', progress_pct: 100 }, NOW + 30_000);
    assert.deepEqual([isActive(done), done.doneAt, done.nextAt], [false, NOW + 30_000, NOW + COOLDOWN_MS]);
});

test('a failed scan gives the cooldown back, and a game outage is shown', () => {
    const failed = afterJob(afterStart(202, queued, NOW), 200, { status: 'failed', error: 'game_outage' }, NOW + 10_000);
    assert.deepEqual([isActive(failed), failed.nextAt, failed.problem.code, failed.doneAt], [false, null, 'game_outage', null]);
    assert.equal(afterJob(afterStart(202, queued, NOW), 200, { status: 'failed', error: 'scan_failed' }, NOW).problem, null);
});

test('a look that cannot be read, or came too fast, changes nothing; a job the tracker does not know is lost', () => {
    const state = afterStart(202, queued, NOW);
    assert.equal(afterJob(state, 429, { detail: { error: 'poll_too_fast' } }, NOW + 500), state);
    assert.equal(afterJob(state, 502, null, NOW + 500), state);
    assert.equal(afterJob(state, 200, 'text', NOW + 500), state);
    const lost = afterJob(state, 404, { detail: { error: 'job_not_found' } }, NOW + 500);
    assert.deepEqual([lost.job.status, isActive(lost), lost.doneAt], ['lost', false, NOW + 500]);
    assert.equal(afterJob(emptyState(), 200, { status: 'done' }, NOW).job, null); // no job followed
});

test('a job nobody follows is given up after a few minutes: lost, and the map may be newer', () => {
    const state = afterStart(202, queued, NOW);
    assert.equal(settle(state, NOW + JOB_STALE_MS - 1), state);
    const lost = settle(state, NOW + JOB_STALE_MS);
    assert.deepEqual([lost.job.status, lost.doneAt], ['lost', NOW + JOB_STALE_MS]);
    assert.equal(settle(lost, NOW + 10 * JOB_STALE_MS), lost); // only once
    const idle = emptyState();
    assert.equal(settle(idle, NOW), idle); // nothing to give up
});

test('what the page gets: the job while it goes and a little after, the seconds left of the cooldown, a problem while it lasts', () => {
    const state = afterJob(afterStart(202, queued, NOW), 200, { status: 'scanning', progress_pct: 50 }, NOW + 10_000);
    assert.deepEqual(publicState(88, state, NOW + 11_000, false), {
        kid: 88,
        job: { status: 'scanning', progressPct: 50, queuePosition: null, etaSec: null },
        cooldownSec: 589,
        problem: null,
        budgetUsed: false,
    });
    const done = afterJob(state, 200, { status: 'done' }, NOW + 30_000);
    assert.equal(publicState(88, done, NOW + 31_000, true).job.status, 'done');
    assert.equal(publicState(88, done, NOW + 30_000 + PROBLEM_MS, true).job, null); // a finished job is not kept on the page for ever
    assert.equal(publicState(88, done, NOW + COOLDOWN_MS + 1, false).cooldownSec, 0);
    const outage = afterStart(503, { detail: { error: 'game_outage' } }, NOW);
    assert.deepEqual([publicState(88, outage, NOW + 1, false).problem, publicState(88, outage, NOW + PROBLEM_MS + 1, false).problem], ['game_outage', null]);
    assert.deepEqual(publicState(88, emptyState(), NOW, true), { kid: 88, job: null, cooldownSec: 0, problem: null, budgetUsed: true });
});
