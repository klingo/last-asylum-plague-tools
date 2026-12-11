/**
 * The hub's one cron and what each firing does. A free account has 5 cron triggers for all its Workers, so the hub takes
 * one: every 2 minutes during the 02:00 to 07:00, 09:00 and 21:00 UTC hours, and the time of the firing picks the job
 * (`SCHEDULE`, which the admin page shows too):
 *
 *   02:30          the Plunder Watch's refresh
 *   02:40          the Arena Compare's refresh (a run of its own: each stays under 50 outgoing requests), then the cache
 *                  clean-up: tracker answers older than a day are dropped (tracker/cache.js)
 *   03:xx to 07:xx the next part of the world rank sweep (tools/ranks/job.js, which records its own state); it starts at 03:00
 *                  and has until 07:59
 *   09:xx, 21:xx   the next part of the squad snapshot (tools/squads/job.js, which records its own state)
 *
 * The other firings of the 02:00 hour do nothing. What the daily runs came to is kept ('runs' / name).
 * (Not in index.js: the Worker's entry may only export its handlers.)
 */
import { putDoc } from './db.js';
import * as arena from './tools/arena/index.js';
import * as plunder from './tools/plunder/index.js';
import { tick as ranksTick } from './tools/ranks/job.js';
import { tick as squadsTick } from './tools/squads/job.js';
import { prune } from './tracker/cache.js';

export const CRON = '*/2 2,3,4,5,6,7,9,21 * * *';

/** When each job starts, UTC. A new job goes here and into `runCron`; its hour must be one of `CRON`'s. */
export const SCHEDULE = { plunder: ['02:30'], arena: ['02:40'], cleanup: ['02:40'], ranks: ['03:00'], squads: ['09:00', '21:00'] };

/** The hours (UTC) in which the world rank sweep may run, the firings after its start included. */
const RANKS_HOURS = [3, 4, 5, 6, 7];

/** Runs a daily job and keeps what came of it, a crash included. */
async function recorded(env, name, now, run) {
    const keep = (result) => putDoc(env.DB, 'runs', name, { at: now.toISOString(), ...result });
    try {
        const result = await run(env, now);
        await keep(result);
        return result;
    } catch (error) {
        await keep({ ok: false, error: String(error?.message ?? error) });
        throw error;
    }
}

const cleanUp = async (env, now) => ({ ok: true, removed: await prune(env.DB, now) });

export async function runCron(now, env) {
    const time = now.toISOString().slice(11, 16);
    // the squad snapshot takes the whole hour it starts in, a part per firing
    if (SCHEDULE.squads.some((start) => start.slice(0, 2) === time.slice(0, 2))) return squadsTick(env, now);
    if (RANKS_HOURS.includes(Number(time.slice(0, 2)))) return ranksTick(env, now);
    if (SCHEDULE.plunder.includes(time)) return recorded(env, 'plunder', now, plunder.refreshAll);
    if (!SCHEDULE.arena.includes(time)) return undefined;
    try {
        return await recorded(env, 'arena', now, arena.refreshAll);
    } finally {
        await recorded(env, 'cleanup', now, cleanUp); // even when the arena's run crashed
    }
}
