/**
 * The pool of API keys every tool draws from. `LAT_API_KEYS` (secret) lists the keys; `PRO_DAILY_BUDGET` and `FREE_DAILY_BUDGET` (vars) say how many
 * requests of a key the hub may use per UTC day, by whether the key has Pro (the keys of `MAP_KEYS`, all keys without it: `isPro`). Every `/v1` call
 * counts, errors included, so a request is counted before it is sent (D1 table `key_usage`). Each request goes to the key
 * with the most left; the tracker's own `x-ratelimit-remaining` caps it. A key it rejects (401) or finds used up (429)
 * gets nothing more from that pool, the others carry on; a used up one also stays out for the day, a rejected one is
 * tried again by the next run (the secret may have been put right).
 * The count is kept as one row per key and `LOG_BUCKET_MS` (`key_usage`: day, key, bucket, time, used, remaining), each save overwriting the
 * row of the current bucket, so the admin page can chart the day from the same rows (`readLog`) and the pool starts from the key's newest one;
 * only today's rows are kept (`pruneLog`, the nightly clean-up).
 */

export const DEFAULT_BUDGET = 900;
/** The rows of the usage are this long: the chart of the day has a point of each key per bucket (about 288 a day). */
const LOG_BUCKET_MS = 5 * 60_000;

/** The keys of the secret `LAT_API_KEYS`: one, or several separated by commas. */
export const latKeysOf = (env) => String(env.LAT_API_KEYS ?? '').split(',').map((key) => key.trim()).filter(Boolean);

const watchKeyOf = (env) => String(env.PLAYERWATCH_API_KEY ?? '').trim();

/** Every key of the pool, by index: those of `LAT_API_KEYS`, then Player Watch's own (`PLAYERWATCH_API_KEY`) unless it is one of them already. */
export function keysOf(env) {
    const keys = latKeysOf(env);
    const own = watchKeyOf(env);
    return own && !keys.includes(own) ? [...keys, own] : keys;
}

/** The pool index of Player Watch's own key (it is the only one that uses it, if it is not one of `LAT_API_KEYS` too), or null where none is set. */
export function watchKeyIndex(env) {
    const own = watchKeyOf(env);
    return own ? keysOf(env).indexOf(own) : null;
}

/** The key indexes of `MAP_KEYS` (`"0,1"`: the keys with a Pro membership), or null where it isn't set (every key counts as Pro). */
export function listedKeys(mapKeys) {
    const listed = String(mapKeys ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== '')
        .map(Number);
    return listed.length ? listed : null;
}

/** Whether the key at `index` is configured as a Pro key (`MAP_KEYS`; every key where it is unset). */
const isPro = (env, index) => index >= latKeysOf(env).length || (listedKeys(env.MAP_KEYS)?.includes(index) ?? true); // Player Watch's own key is Pro by definition

/** The budget of the key at `index`: `PRO_DAILY_BUDGET` for a Pro key, else `FREE_DAILY_BUDGET` (each `DEFAULT_BUDGET` where unset). */
export function keyBudget(env, index) {
    const value = isPro(env, index) ? env.PRO_DAILY_BUDGET : env.FREE_DAILY_BUDGET;
    const number = value === undefined || value === null || value === '' ? NaN : Number(value);
    return Number.isFinite(number) && number >= 0 ? number : DEFAULT_BUDGET;
}

/** The UTC day of a moment, `2026-12-08`: what the key usage and the map calls are counted per. */
export const utcDay = (now) => now.toISOString().slice(0, 10);

/** Today's rows of each key, oldest first: `{ key, at, used, remaining }` (`at` in ms, `remaining` null until the tracker has said). */
export async function readLog(env, now = new Date()) {
    const { results } = await env.DB.prepare('SELECT key_index AS key, at, used, remaining FROM key_usage WHERE day = ?1 ORDER BY at').bind(utcDay(now)).all();
    return results;
}

/** Drops the usage of the days before today; returns how many rows there were. */
export async function pruneLog(db, now = new Date()) {
    const { meta } = await db.prepare('DELETE FROM key_usage WHERE day < ?1').bind(utcDay(now)).run();
    return meta.changes;
}

/**
 * Today's pool. `take()` gives the key for one request (null when no key has any left; `take(index)` only that key, `take([a, b])` only those; Player Watch's own key is taken only by name),
 * `usage()` says per key what the hub used and may still use, `report(index, result)` takes in what the tracker said, `save()` writes the counts. Call `save` after taking and before sending, and after the answers.
 */
export async function openPool(env, now = new Date()) {
    const keys = keysOf(env);
    const general = latKeysOf(env).length; // what is asked for without naming a key uses these; Player Watch's own key beyond them only when named
    const day = utcDay(now);
    // each key's newest row of the day (the primary key's index finds it)
    const { results } = await env.DB.prepare(
        'SELECT key_index, used, remaining FROM key_usage AS k WHERE day = ?1 AND bucket = (SELECT MAX(bucket) FROM key_usage WHERE day = k.day AND key_index = k.key_index)',
    )
        .bind(day)
        .all();
    const rows = new Map(results.map((row) => [row.key_index, row]));
    const usage = keys.map((_, index) => ({
        used: rows.get(index)?.used ?? 0,
        remaining: rows.get(index)?.remaining ?? null,
        changed: false,
    }));
    const refused = new Set();
    const left = (index) => {
        if (refused.has(index)) return 0;
        const { used, remaining } = usage[index];
        return Math.max(0, Math.min(keyBudget(env, index) - used, remaining ?? Infinity));
    };
    return {
        size: keys.length,
        left: () => keys.reduce((sum, _, index) => sum + left(index), 0),
        usage: () => usage.map(({ used }, index) => ({ budget: keyBudget(env, index), used, left: left(index) })),
        take(only) {
            const allowed = only === undefined ? null : [].concat(only);
            let best = -1;
            for (let i = 0; i < keys.length; i++) {
                if ((allowed === null ? i < general : allowed.includes(i)) && left(i) > 0 && (best < 0 || left(i) > left(best))) best = i;
            }
            if (best < 0) return null;
            const entry = usage[best];
            entry.used += 1;
            if (entry.remaining !== null) entry.remaining -= 1;
            entry.changed = true;
            return { index: best, key: keys[best] };
        },
        isRefused: (index) => refused.has(index),
        report(index, { status, remaining }) {
            const entry = usage[index];
            if (status === 401 || status === 429) refused.add(index);
            if (status === 429) entry.remaining = 0;
            else if (status !== 401 && remaining !== null) entry.remaining = remaining;
            else return;
            entry.changed = true;
        },
        async save() {
            const put = env.DB.prepare(
                `INSERT INTO key_usage (day, key_index, bucket, at, used, remaining) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT (day, key_index, bucket) DO UPDATE SET at = excluded.at, used = excluded.used, remaining = excluded.remaining`,
            );
            const bucket = Math.floor(now.getTime() / LOG_BUCKET_MS);
            const changed = usage.map((entry, index) => ({ entry, index })).filter(({ entry }) => entry.changed);
            if (changed.length) {
                await env.DB.batch(changed.map(({ entry, index }) => put.bind(day, index, bucket, now.getTime(), entry.used, entry.remaining)));
            }
            for (const { entry } of changed) entry.changed = false;
        },
    };
}
