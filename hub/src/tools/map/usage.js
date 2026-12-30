/**
 * The map calls of the day: every look at a map (`list`, `foreigners`, `thieves`, `raid`) and every scan started (`scan`) costs a request of
 * the key, and everybody can cause looks, so they have a budget of their own (`MAP_DAILY_BUDGET` in wrangler.toml), under the
 * key's, which the squad snapshot and the Plunder Watch need as well; a scan the Worker starts itself for a watched page counts too (auto.js). When it is used up a page shows the last map kept, marked
 * old, and no scan is started. The counts are `documents` 'map' / 'usage' = `{ day, views, scans, recent }` (`recent`: the last
 * `RECENT` calls, newest last, `{ at, what, kid }`), counted before the call is sent. Concurrent runs may miss each other's count
 * by a call; it is a guard, not an account (the key's own count is `key_usage`). The Admin page shows it (`GET /api/admin/status`).
 */
import { getDoc, getTexts, putDoc } from '../../db.js';
import { utcDay } from '../../tracker/keys.js';

const DEFAULT_MAP_BUDGET = 1000;
export const RECENT = 20;

/** The day's budget: `MAP_DAILY_BUDGET`, else `DEFAULT_MAP_BUDGET`. */
export function mapBudget(env) {
    const budget = Number(env.MAP_DAILY_BUDGET);
    return env.MAP_DAILY_BUDGET !== undefined && Number.isFinite(budget) && budget >= 0 ? budget : DEFAULT_MAP_BUDGET;
}


const usageOf = (stored, now) => (stored?.day === utcDay(now) ? stored : { day: utcDay(now), views: 0, scans: 0, recent: [] });

/** Today's usage (zeros where nothing was counted today yet). */
export async function readUsage(env, now) {
    return usageOf(await getDoc(env.DB, 'map', 'usage'), now);
}

/**
 * Everything the map tool keeps in `documents` (tool 'map'), in one query instead of one per document: `usage` (today's, zeros where none), `slots` (the keys' next
 * scan and the keys without Pro, null where none), `watch` and `armed` (the servers' presence, null where none) and `scansOn` (the admin page's switch for the cron's scans).
 */
export async function readMapDocs(env, now) {
    const docs = new Map((await getTexts(env.DB, 'map')).map((row) => [row.id, JSON.parse(row.json)]));
    return { usage: usageOf(docs.get('usage'), now), slots: docs.get('slots') ?? null, watch: docs.get('watch') ?? null, armed: docs.get('armed') ?? null, scansOn: docs.get('cron')?.off !== true };
}

/** What is left of today's budget. */
export const callsLeft = (env, usage) => Math.max(0, mapBudget(env) - usage.views - usage.scans);

/** Counts a call (`what`: `list`, `foreigners`, `thieves`, `raid` or `scan`, on server `kid`) and keeps the count; returns the new usage. */
export async function countCall(env, usage, what, kid, now) {
    const recent = [...usage.recent, { at: now.toISOString(), what, kid }].slice(-RECENT);
    const next = { ...usage, views: usage.views + (what === 'scan' ? 0 : 1), scans: usage.scans + (what === 'scan' ? 1 : 0), recent };
    await putDoc(env.DB, 'map', 'usage', next);
    return next;
}
