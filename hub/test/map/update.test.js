import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEY_GAP_MS, KINGDOM_GAP_MS } from '../../public/caravans/servers.js';
import { JOB_STALE_MS, POLL_MIN_MS, PROBLEM_MS, afterJob, afterStart, bodyForLog, emptyState, isActive, keyWait, pollDelayMs, publicState, scanMapPath, settle } from '../../src/tools/map/update.js';

const NOW = 1_800_000_000_000;
const queued = { job_id: 36500, status: 'queued', queue_position: 1, eta_sec: 38 };

test('a scan that is started is a job, and the kingdom has its ten minutes from then', () => {
    const state = afterStart(202, queued, NOW);
    assert.deepEqual(state.job, { id: 36500, status: 'queued', progressPct: 0, queuePosition: 1, etaSec: 38, pollAfterMs: null, error: null, mapUrl: null, readAt: NOW, startedAt: NOW });
    assert.equal(state.nextAt, NOW + KINGDOM_GAP_MS);
    assert.equal(isActive(state), true);
});

test("joining somebody else's scan does not use the kingdom's wait, and no job id is not a job", () => {
    const before = { ...emptyState(), nextAt: NOW + 5000 };
    assert.equal(afterStart(202, { ...queued, joined: true }, NOW, before).nextAt, NOW + 5000);
    assert.equal(afterStart(202, { status: 'queued' }, NOW), null);
});

test("a fresh map ends the question: no job, the next scan when the tracker says, and the views older than now are read again", () => {
    const state = afterStart(200, { fresh: true, next_update_after_sec: 240 }, NOW, afterStart(202, queued, NOW - 60_000));
    assert.deepEqual([state.job, state.nextAt, state.doneAt], [null, NOW + 240_000, NOW]);
    assert.equal(afterStart(200, { fresh: true }, NOW).nextAt, NOW + KINGDOM_GAP_MS);
});

test("the cooldown of this key (429) is the key's wait, not the kingdom's: the server stays as it was", () => {
    const before = { ...emptyState(), nextAt: 5 };
    for (const body of [{ detail: { error: 'update_cooldown', retry_after_sec: 300 } }, { error: 'update_cooldown', retry_after_sec: 60 }, { detail: { error: 'update_cooldown' } }]) {
        assert.deepEqual(afterStart(429, body, NOW, before), before);
    }
});

test('when a key may start its next scan: ten minutes after one it started, what a 429 says, nothing where no slot was used', () => {
    assert.equal(keyWait(202, queued, NOW), NOW + KEY_GAP_MS);
    assert.equal(keyWait(202, { ...queued, joined: true }, NOW), null); // somebody else's scan: ours is not used
    assert.equal(keyWait(429, { detail: { error: 'update_cooldown', retry_after_sec: 300 } }, NOW), NOW + 300_000);
    assert.equal(keyWait(429, { error: 'update_cooldown', retry_after_sec: 60 }, NOW), NOW + 60_000);
    assert.equal(keyWait(429, { detail: { error: 'update_cooldown' } }, NOW), NOW + KEY_GAP_MS);
    for (const [status, body] of [[200, { fresh: true }], [503, { detail: { error: 'game_outage' } }], [429, { detail: { error: 'rate_limited' } }], [202, null]]) assert.equal(keyWait(status, body, NOW), null);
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
    assert.deepEqual([isActive(done), done.doneAt, done.nextAt], [false, NOW + 30_000, NOW + KINGDOM_GAP_MS]);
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

test('what the page gets: the job while it goes and a little after, the seconds left to wait, a problem while it lasts, and what the countdown shows', () => {
    const state = afterJob(afterStart(202, queued, NOW), 200, { status: 'scanning', progress_pct: 50 }, NOW + 10_000);
    const keyReadyAt = NOW + KEY_GAP_MS;
    assert.deepEqual(publicState(88, state, NOW + 11_000, false, { keyReadyAt }), {
        kid: 88,
        job: { status: 'scanning', progressPct: 50, queuePosition: null, etaSec: null },
        cooldownSec: 589, // the kingdom's ten minutes and the key's ten run alike
        problem: null,
        budgetUsed: false,
        doneAt: null,
        nextAutoSec: null,
        behindHome: false,
        manual: false,
    });
    const done = afterJob(state, 200, { status: 'done' }, NOW + 30_000);
    assert.equal(publicState(88, done, NOW + 31_000, true).job.status, 'done');
    assert.equal(publicState(88, done, NOW + 30_000 + PROBLEM_MS, true).job, null); // a finished job is not kept on the page for ever
    assert.equal(publicState(88, done, NOW + KINGDOM_GAP_MS + 1, false).cooldownSec, 0);
    assert.equal(publicState(88, done, NOW + KINGDOM_GAP_MS + 1, false, { keyReadyAt: NOW + KINGDOM_GAP_MS + 300_000 }).cooldownSec, 300); // a key that is busy longer
    const outage = afterStart(503, { detail: { error: 'game_outage' } }, NOW);
    assert.deepEqual([publicState(88, outage, NOW + 1, false).problem, publicState(88, outage, NOW + PROBLEM_MS + 1, false).problem], ['game_outage', null]);
    assert.deepEqual(publicState(88, emptyState(), NOW, true), { kid: 88, job: null, cooldownSec: 0, problem: null, budgetUsed: true, doneAt: null, nextAutoSec: null, behindHome: false, manual: false });
    const plan = publicState(88, emptyState(), NOW, false, { nextAutoAt: NOW + 90_500, intervalMs: KEY_GAP_MS, behindHome: true });
    assert.deepEqual([plan.nextAutoSec, plan.behindHome], [91, true]); // seconds are rounded up
});

test("the finished job's map_url is read only where it is an address of the key API's own map, with the layers asked for", () => {
    const done = afterJob(afterStart(202, queued, NOW), 200, { status: 'done', map_url: '/v1/map/98?v=abc' }, NOW + 30_000);
    assert.equal(done.job.mapUrl, '/v1/map/98?v=abc');
    assert.equal(scanMapPath('/v1/map/98?v=abc', 'caravans'), '/v1/map/98?v=abc&layers=caravans');
    assert.equal(scanMapPath('https://api.lastasylumtracker.com/v1/map/127?layers=cities', 'cities,thieves'), '/v1/map/127?layers=cities%2Cthieves');
    for (const bad of [null, undefined, '', 42, 'https://evil.example/v1/map/98', 'https://api.lastasylumtracker.com/v1/players/1', '/api/map?kid=98', '//evil.example/v1/map/98', 'http://[']) assert.equal(scanMapPath(bad, 'caravans'), null, String(bad));
});

test("a tracker answer is logged as its JSON, cut when it is long, so fields the docs leave open show up", () => {
    assert.equal(bodyForLog({ job_id: 7, status: 'queued', eta_sec: 30 }), '{"job_id":7,"status":"queued","eta_sec":30}');
    assert.equal(bodyForLog(undefined), 'undefined');
    const long = bodyForLog({ text: 'x'.repeat(2000) });
    assert.equal(long.length, 603);
    assert.ok(long.endsWith('...'));
});
