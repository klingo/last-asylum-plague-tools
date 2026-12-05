import assert from 'node:assert/strict';
import test from 'node:test';
import trigger, { dispatchRequest, startRun } from '../trigger/index.js';

const ENV = { REPO: 'owner/repo', WORKFLOW: 'squads.yml', REF: 'main', GITHUB_TOKEN: 'secret-token' };
const reply = (status, text = '') => ({ status, text: async () => text });
const noWait = async () => {};

test('the dispatch request names the workflow file and the branch, and carries the token', () => {
    const [url, init] = dispatchRequest(ENV);
    assert.equal(url, 'https://api.github.com/repos/owner/repo/actions/workflows/squads.yml/dispatches');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, 'Bearer secret-token');
    assert.ok(init.headers['User-Agent'], 'GitHub rejects a request without a User-Agent');
    assert.deepEqual(JSON.parse(init.body), { ref: 'main' });
});

test('a missing setting or secret is named, not sent', () => {
    assert.throws(() => dispatchRequest({ ...ENV, GITHUB_TOKEN: undefined }), /GITHUB_TOKEN/);
    assert.throws(() => dispatchRequest({ ...ENV, REPO: '' }), /REPO/);
});

test('204 is a started run: one request', async () => {
    let calls = 0;
    await startRun(ENV, async () => (calls++, reply(204)), noWait);
    assert.equal(calls, 1);
});

test('a server error or a network error is tried again, up to three attempts', async () => {
    const answers = [reply(502, 'bad gateway'), () => { throw new Error('network down'); }, reply(204)];
    let calls = 0;
    await startRun(ENV, async () => { const next = answers[calls++]; return typeof next === 'function' ? next() : next; }, noWait);
    assert.equal(calls, 3);

    calls = 0;
    await assert.rejects(startRun(ENV, async () => (calls++, reply(503, 'busy')), noWait), /not started.*503.*busy/);
    assert.equal(calls, 3);
});

test('an answer that retrying cannot change fails at once, with the reason', async () => {
    let calls = 0;
    await assert.rejects(startRun(ENV, async () => (calls++, reply(401, 'Bad credentials')), noWait), /401.*Bad credentials/);
    assert.equal(calls, 1);
    await assert.rejects(startRun(ENV, async () => reply(404, 'Not Found'), noWait), /404/);
});

test('the cron handler starts the run and lets a failure through, so that the invocation counts as failed', async () => {
    const realFetch = globalThis.fetch;
    const realError = console.error;
    try {
        console.error = () => {};
        globalThis.fetch = async () => reply(204);
        await trigger.scheduled({}, ENV);
        globalThis.fetch = async () => reply(401, 'Bad credentials');
        await assert.rejects(trigger.scheduled({}, ENV), /401/);
    } finally {
        globalThis.fetch = realFetch;
        console.error = realError;
    }
});
