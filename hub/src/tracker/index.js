/**
 * How the tools ask the tracker: through the shared cache first, and for the key API with a key of the pool. Each call
 * takes a list of paths and answers in the same order. A free Worker may send 50 requests per run: the callers keep their
 * lists short enough (`MAX_TARGETS`, `MAX_PLAYERS`, the squad job's batch).
 */
import { readCache, writeCache } from './cache.js';
import { API, SITE, get } from './client.js';
import { keysOf, openPool } from './keys.js';

// Requests sent at the same time: the tracker is a small service.
export const CONCURRENCY = 5;

const fromCache = (hit) => ({ ok: true, status: 200, body: hit.body, remaining: null, cached: true });

async function inBatches(items, task) {
    for (let i = 0; i < items.length; i += CONCURRENCY) await Promise.all(items.slice(i, i + CONCURRENCY).map(task));
}

/**
 * Key API paths (`/v1/...`). An answer newer than `maxAge` comes from the cache and costs nothing. `fresh` asks the
 * tracker for a live lookup (`?fresh=1`: slower, same cost; it shares the cache with the plain path). The answer of a path
 * is `null` when it was not sent: no key has requests left.
 */
export async function askApi(env, paths, { maxAge = 0, fresh = true, now = new Date() } = {}) {
    const urls = paths.map((path) => `${API}${path}`);
    const cached = await readCache(env.DB, urls, maxAge, now);
    const results = urls.map((url) => (cached.has(url) ? fromCache(cached.get(url)) : null));
    const wanted = urls.map((url, index) => ({ url, index })).filter(({ url }) => !cached.has(url));
    if (!wanted.length || !keysOf(env).length) return results;

    const pool = await openPool(env, now);
    const sendable = wanted.flatMap((item) => {
        const key = pool.take();
        return key ? [{ ...item, key }] : [];
    });
    if (!sendable.length) return results;
    await pool.save(); // counted before they are sent
    await inBatches(sendable, async (item) => {
        const { url, index } = item;
        const key = pool.isRefused(item.key.index) ? pool.take() : item.key;
        if (!key) return; // not sent: the answer stays null
        const result = await get(`${url}${fresh ? '?fresh=1' : ''}`, { 'X-API-Key': key.key });
        pool.report(key.index, result);
        results[index] = result;
    });
    await pool.save();
    await writeCache(env.DB, sendable.filter(({ index }) => results[index]?.ok).map(({ url, index }) => [url, results[index].body]), now);
    return results;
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
