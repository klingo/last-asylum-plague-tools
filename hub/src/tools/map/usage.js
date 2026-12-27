/**
 * The map calls of the day: every look at a map (`list`, `foreigners`, `thieves`, `raid`) and every scan started (`scan`) costs a request of
 * the key, and everybody can cause looks, so they have a budget of their own (`MAP_DAILY_BUDGET` in wrangler.toml), under the
 * key's, which the squad snapshot and the Plunder Watch need as well; a scan the Worker starts itself for a watched page counts too (auto.js). When it is used up a page shows the last map kept, marked
 * old, and no scan is started. The counts are `documents` 'map' / 'usage' = `{ day, views, scans, recent }` (`recent`: the last
 * `RECENT` calls, newest last, `{ at, what, kid }`), counted before the call is sent. Concurrent runs may miss each other's count
 * by a call; it is a guard, not an account (the key's own count is `key_usage`). The Admin page shows it (`GET /api/admin/status`).
 */
import { getDoc, putDoc } from '../../db.js';

export const DEFAULT_MAP_BUDGET = 1000;
export const RECENT = 20;

/** The day's budget: `MAP_DAILY_BUDGET`, else `DEFAULT_MAP_BUDGET`. */
export function budgetOf(env) {
    const budget = Number(env.MAP_DAILY_BUDGET);
    return env.MAP_DAILY_BUDGET !== undefined && Number.isFinite(budget) && budget >= 0 ? budget : DEFAULT_MAP_BUDGET;
}

const dayOf = (now) => now.toISOString().slice(0, 10);

/** Today's usage (zeros where nothing was counted today yet). */
export async function readUsage(env, now) {
    const stored = await getDoc(env.DB, 'map', 'usage');
    const day = dayOf(now);
    return stored?.day === day ? stored : { day, views: 0, scans: 0, recent: [] };
}

/** What is left of today's budget. */
export const callsLeft = (env, usage) => Math.max(0, budgetOf(env) - usage.views - usage.scans);

/** Counts a call (`what`: `list`, `foreigners`, `thieves`, `raid` or `scan`, on server `kid`) and keeps the count; returns the new usage. */
export async function countCall(env, usage, what, kid, now) {
    const recent = [...usage.recent, { at: now.toISOString(), what, kid }].slice(-RECENT);
    const next = { ...usage, views: usage.views + (what === 'scan' ? 0 : 1), scans: usage.scans + (what === 'scan' ? 1 : 0), recent };
    await putDoc(env.DB, 'map', 'usage', next);
    return next;
}
