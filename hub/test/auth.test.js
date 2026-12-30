import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/index.js';
import { COOKIE, LOCK_MS, MAX_FAILURES, authorize, pruneFailures } from '../src/auth.js';
import { ACTION, ADMIN, VIEW, call, isolate, makeEnv } from './helpers.js';

isolate();

const request = (headers = {}, url = 'https://hub.test/api/auth') => new Request(url, { headers });

test('the level: none, the view, action or admin password; a secret that is not set opens nothing', async () => {
    const env = makeEnv();
    const level = async (password, e = env) => (await call(e, '/api/auth', { password })).body.level;
    assert.equal(await level(null), 'public');
    assert.equal(await level(VIEW), 'view');
    assert.equal(await level(ACTION), 'action');
    assert.equal(await level(ADMIN), 'admin');
    assert.equal(await level('nope'), 'public');
    assert.equal((await call(env, '/api/auth', { password: null })).body.alliance, 'SoIM'); // the navigation needs it for the page names: no second request
    const unset = makeEnv({ VIEW_PASSWORD: undefined, ACTION_PASSWORD: undefined, ADMIN_PASSWORD: undefined });
    assert.equal(await level('undefined', unset), 'public');
});

test('unlocking sets an HttpOnly, same-site cookie that carries the level; locking removes it', async () => {
    const env = makeEnv();
    const unlocked = await call(env, '/api/auth', { method: 'POST', body: { password: VIEW }, password: null });
    assert.deepEqual([unlocked.status, unlocked.body], [200, { level: 'view' }]);
    const cookie = unlocked.headers.get('Set-Cookie');
    assert.match(cookie, new RegExp(`^${COOKIE}=${VIEW}; Path=/; Max-Age=\\d+; HttpOnly; SameSite=Strict; Secure$`));
    const [pair] = cookie.split(';');
    assert.equal((await call(env, '/api/auth', { password: null, headers: { Cookie: `other=1; ${pair}` } })).body.level, 'view');
    const locked = await call(env, '/api/auth', { method: 'DELETE', password: null });
    assert.match(locked.headers.get('Set-Cookie'), /Max-Age=0/);
});

test('a password with characters a cookie cannot hold comes through', async () => {
    const env = makeEnv({ VIEW_PASSWORD: 'a b;c=ä' });
    const unlocked = await call(env, '/api/auth', { method: 'POST', body: { password: 'a b;c=ä' }, password: null });
    assert.equal(unlocked.status, 200);
    const [pair] = unlocked.headers.get('Set-Cookie').split(';');
    assert.equal((await call(env, '/api/auth', { password: null, headers: { Cookie: pair } })).body.level, 'view');
    assert.equal((await call(env, '/api/auth', { password: null, headers: { Cookie: `${COOKIE}=%E0%A4%A` } })).body.level, 'public');
});

test('a wrong or missing password is refused', async () => {
    const env = makeEnv();
    for (const body of [{ password: 'nope' }, { password: '' }, 'x', {}]) {
        const answer = await call(env, '/api/auth', { method: 'POST', body, password: null });
        assert.deepEqual([answer.status, answer.body.error], [401, 'wrong_password']);
        assert.equal(answer.headers.get('Set-Cookie'), null);
    }
});

test('ten wrong passwords lock an address out for ten minutes, even for the right one; others are not affected', async () => {
    const env = makeEnv();
    const now = new Date('2026-12-08T12:00:00Z');
    const from = (ip, password) => request({ 'CF-Connecting-IP': ip, Authorization: `Bearer ${password}` });
    for (let i = 0; i < MAX_FAILURES; i++) await authorize(from('1.1.1.1', 'nope'), env, now);
    assert.deepEqual(await authorize(from('1.1.1.1', ADMIN), env, now), { level: 0, blocked: true });
    assert.deepEqual(await authorize(from('2.2.2.2', ADMIN), env, now), { level: 3 });
    assert.deepEqual(await authorize(from('1.1.1.1', ADMIN), env, new Date(now.getTime() + LOCK_MS + 1)), { level: 3 });
});

test('the failures whose lockout is over are pruned, the running ones kept', async () => {
    const env = makeEnv();
    const now = new Date('2026-12-08T12:00:00Z');
    const from = (ip) => request({ 'CF-Connecting-IP': ip, Authorization: 'Bearer nope' });
    await authorize(from('1.1.1.1'), env, new Date(now.getTime() - LOCK_MS - 1));
    await authorize(from('2.2.2.2'), env, now);
    await pruneFailures(env.DB, now);
    assert.deepEqual((await env.DB.prepare('SELECT ip FROM auth_failures').all()).results.map((row) => row.ip), ['2.2.2.2']);
});

test('a locked out address gets 429 from the routes and from unlocking', async () => {
    const env = makeEnv();
    for (let i = 0; i < MAX_FAILURES; i++) await call(env, '/api/plunder/list', { password: 'nope' });
    const answer = await call(env, '/api/plunder/list', { password: ADMIN });
    assert.deepEqual([answer.status, answer.body.error], [429, 'too_many']);
    assert.equal((await call(env, '/api/auth', { method: 'POST', body: { password: ADMIN }, password: null })).status, 429);
});

test('a request without a password costs no database query', async () => {
    const env = makeEnv();
    await worker.fetch(request({}, 'https://hub.test/api/auth'), env);
    assert.equal(env.DB.queries, 0);
});
