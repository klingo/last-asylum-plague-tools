/**
 * The pool of API keys every tool draws from. `LAT_API_KEYS` (secret) lists the keys, `DAILY_BUDGETS` (var) how many
 * requests of each the hub may use per UTC day: a list in the order of the keys, or one number for all. Every `/v1` call
 * counts, errors included, so a request is counted before it is sent (D1 table `key_usage`). Each request goes to the key
 * with the most left; the tracker's own `x-ratelimit-remaining` caps it. A key it rejects (401) or finds used up (429)
 * gets nothing more from that pool, the others carry on; a used up one also stays out for the day, a rejected one is
 * tried again by the next run (the secret may have been put right).
 */

export const DEFAULT_BUDGET = 900;

/** The keys of the secret: one, or several separated by commas. */
export const keysOf = (env) => String(env.LAT_API_KEYS ?? '').split(',').map((key) => key.trim()).filter(Boolean);

/** The budget of the key at `index` (a single number stands for every key; a list too short repeats its last). */
export function budgetOf(env, index) {
    const list = [env.DAILY_BUDGETS].flat().map(Number).filter((n) => Number.isFinite(n) && n >= 0);
    return list.length ? (list[index] ?? list.at(-1)) : DEFAULT_BUDGET;
}

export const dayOf = (now) => now.toISOString().slice(0, 10);

/**
 * Today's pool. `take()` gives the key for one request (null when no key has any left; `take(index)` only that key),
 * `usage()` says per key what the hub used and may still use, `report(index, result)` takes in what the tracker said, `save()` writes the counts. Call `save` after taking and before sending, and after the answers.
 */
export async function openPool(env, now = new Date()) {
    const keys = keysOf(env);
    const day = dayOf(now);
    const { results } = await env.DB.prepare('SELECT key_index, used, remaining FROM key_usage WHERE day = ?1').bind(day).all();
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
        return Math.max(0, Math.min(budgetOf(env, index) - used, remaining ?? Infinity));
    };
    return {
        size: keys.length,
        left: () => keys.reduce((sum, _, index) => sum + left(index), 0),
        usage: () => usage.map(({ used }, index) => ({ budget: budgetOf(env, index), used, left: left(index) })),
        take(only) {
            let best = -1;
            for (let i = 0; i < keys.length; i++) {
                if ((only === undefined || i === only) && left(i) > 0 && (best < 0 || left(i) > left(best))) best = i;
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
                `INSERT INTO key_usage (day, key_index, used, remaining) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (day, key_index) DO UPDATE SET used = excluded.used, remaining = excluded.remaining`,
            );
            const changed = usage.map((entry, index) => ({ entry, index })).filter(({ entry }) => entry.changed);
            if (changed.length) await env.DB.batch(changed.map(({ entry, index }) => put.bind(day, index, entry.used, entry.remaining)));
            for (const { entry } of changed) entry.changed = false;
        },
    };
}
