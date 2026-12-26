/**
 * How the tools ask the tracker: through the shared cache first, and for the key API with a key of the pool. Each call
 * takes a list of paths and answers in the same order. A free Worker may send 50 requests per run: the callers keep their
 * lists short enough (`MAX_TARGETS`, `MAX_PLAYERS`, the squad job's batch).
 */
import { readCache, writeCache } from './cache.js';
import { API, SITE, errorCodeOf, get, send } from './client.js';
import { keysOf, openPool } from './keys.js';

// Requests sent at the same time: the tracker is a small service.
export const CONCURRENCY = 5;

const fromCache = (hit) => ({ ok: true, status: 200, body: hit.body, remaining: null, cached: true });

async function inBatches(items, task) {
    for (let i = 0; i < items.length; i += CONCURRENCY) await Promise.all(items.slice(i, i + CONCURRENCY).map(task));
}

/**
 * Key API paths (`/v1/...`). An answer newer than `maxAge` comes from the cache and costs nothing. `fresh` asks the
 * tracker for a live lookup (`?fresh=1`: slower, same cost; it shares the cache with the plain path). `keep: false` doesn't
 * write the answers to the cache (a map is several MB: its caller keeps what it needs of it). `only` (a key index or a list) limits the
 * keys that may be used. The answer of a path is `null` when it was not sent: no key has requests left; one that was sent says which key sent it (`keyIndex`).
 */
export async function askApi(env, paths, { maxAge = 0, fresh = true, keep = true, only, now = new Date() } = {}) {
    const urls = paths.map((path) => `${API}${path}`);
    const cached = await readCache(env.DB, urls, maxAge, now);
    const results = urls.map((url) => (cached.has(url) ? fromCache(cached.get(url)) : null));
    const wanted = urls.map((url, index) => ({ url, index })).filter(({ url }) => !cached.has(url));
    if (!wanted.length || !keysOf(env).length) return results;

    const pool = await openPool(env, now);
    const sendable = wanted.flatMap((item) => {
        const key = pool.take(only);
        return key ? [{ ...item, key }] : [];
    });
    if (!sendable.length) return results;
    await pool.save(); // counted before they are sent
    await inBatches(sendable, async (item) => {
        const { url, index } = item;
        const key = pool.isRefused(item.key.index) ? pool.take(only) : item.key;
        if (!key) return; // not sent: the answer stays null
        const result = await get(fresh ? `${url}${url.includes('?') ? '&' : '?'}fresh=1` : url, { 'X-API-Key': key.key });
        pool.report(key.index, result);
        results[index] = { ...result, keyIndex: key.index };
    });
    await pool.save();
    if (keep) await writeCache(env.DB, sendable.filter(({ index }) => results[index]?.ok).map(({ url, index }) => [url, results[index].body]), now);
    return results;
}

// A 429 of these says something other than "the key's day is used up".
const NOT_THE_DAILY_LIMIT = new Set(['update_cooldown', 'poll_too_fast']);

/**
 * One request of any method to the key API that is not a lookup to keep (a map update, a job's status): the answer, or `null`
 * when it was not sent (no key has requests left). It takes a request of the pool like every call; `counted: false` is for what
 * the tracker does not charge (a job's status): the first key, nothing counted, and no answer of it puts a key out of the pool.
 * A 429 that is only a cooldown doesn't use the key up either. `only` is the index of the key to use (null where it has no request left);
 * the answer says which key sent it (`keyIndex`).
 */
export async function sendApi(env, method, path, { counted = true, now = new Date(), only } = {}) {
    const url = `${API}${path}`;
    if (!counted) {
        const [key] = keysOf(env);
        return key ? send(method, url, { 'X-API-Key': key }) : null;
    }
    const pool = await openPool(env, now);
    const key = pool.take(only);
    if (!key) return null;
    await pool.save(); // counted before it is sent
    const result = await send(method, url, { 'X-API-Key': key.key });
    pool.report(key.index, result.status === 429 && NOT_THE_DAILY_LIMIT.has(errorCodeOf(result.body)) ? { ...result, status: 200 } : result);
    await pool.save();
    return { ...result, keyIndex: key.index };
}

const quotaError = { 401: 'rejected', 429: 'used_up' };

/**
 * Where every key stands today, in the keys' order: what the hub used and may still use (`usage`), and what the tracker
 * says of the key (`quota`: `{ limit, used, remaining, patron }`, everything counted, with `askedAt`). Asking is a request
 * of that key, so an answer is reused for `maxAge`. `error` says why a key could not be asked.
 */
export async function keyStatus(env, { maxAge = 0, now = new Date() } = {}) {
    const names = keysOf(env).map((_, index) => `quota:${index}`);
    const pool = await openPool(env, now);
    const cached = await readCache(env.DB, names, maxAge, now);
    const answers = names.map((name) => (cached.has(name) ? { quota: cached.get(name).body, askedAt: cached.get(name).fetchedAt } : null));
    const asked = names.flatMap((name, index) => {
        const key = cached.has(name) ? null : pool.take(index);
        return key ? [key] : [];
    });
    if (asked.length) {
        await pool.save();
        await inBatches(asked, async ({ index, key }) => {
            const result = await get(`${API}/v1/quota`, { 'X-API-Key': key });
            pool.report(index, result);
            answers[index] = result.ok && result.body.quota
                ? { quota: result.body.quota, askedAt: now.getTime() }
                : { error: quotaError[result.status] ?? 'unreachable' };
        });
        await pool.save();
        await writeCache(env.DB, asked.filter(({ index }) => answers[index].quota).map(({ index }) => [names[index], answers[index].quota]), now);
    }
    return pool.usage().map((usage, index) => {
        const key = { ...usage, quota: null, askedAt: null, error: null, ...answers[index] };
        // never more than the tracker says the key has left (a budget may be above a free key's limit)
        return { ...key, left: Math.min(key.left, key.quota?.remaining ?? Infinity) };
    });
}

/** Website paths (`/api/...`, no key). `maxAge` 0 always asks the tracker. */
export async function askSite(env, paths, { maxAge = 0, now = new Date() } = {}) {
    const urls = paths.map((path) => `${SITE}${path}`);
    const cached = await readCache(env.DB, urls, maxAge, now);
    const results = urls.map((url) => (cached.has(url) ? fromCache(cached.get(url)) : null));
    const wanted = urls.map((url, index) => ({ url, index })).filter(({ url }) => !cached.has(url));
    await inBatches(wanted, async ({ url, index }) => {
        results[index] = await get(url);
    });
    // a path nobody would take from the cache again (a search) isn't kept
    if (maxAge > 0) await writeCache(env.DB, wanted.filter(({ index }) => results[index].ok).map(({ url, index }) => [url, results[index].body]), now);
    return results;
}
