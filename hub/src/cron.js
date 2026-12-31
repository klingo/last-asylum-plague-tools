/**
 * The hub's one cron and what each firing does. A free account has 5 cron triggers for all its Workers, so the hub takes
 * one: every minute, and the time of the firing picks the job. A daily job takes its (even) minute, during the 02:00, 09:00 and 21:00 UTC hours only; every
 * other firing is Player Watch's (`tick`, which makes its own scans, follows the watched players and posts, unless its notifications are switched off), so the two never share
 * a run's 50 requests and 50 queries (`SCHEDULE`, which the admin page shows too):
 *
 *   02:30          the Plunder Watch's refresh
 *   02:32          the Plunder Watch's own base, where its list is so full that it didn't fit into that run
 *   02:34          Caravan Rides: our alliance's caravan trips of the last days into the database (tools/caravan-rides/job.js)
 *   02:40          the cache clean-up: tracker answers older than a day are dropped (tracker/cache.js), as is the key usage log of earlier days (tracker/keys.js)
 *   09:xx, 21:xx   the next part of the squad snapshot (tools/squads/job.js, which records its own state)
 *
 * Player Watch's `tick` is the one recurring job (`RECURRING`): every firing that is no daily job's. The admin page lists it next to the daily ones, so a new
 * recurring job goes into `RECURRING` too, and the page shows it (tools/admin/index.js, public/admin/).
 *
 * The other firings of the 02:00 hour do nothing. What the daily runs came to is kept ('runs' / name).
 * Two jobs are paused since 2026-12-13, because the tracker's website routes they read (`/api/...`) answer the Worker a
 * Cloudflare challenge (403). To bring one back, put its time into `SCHEDULE`
 * and call it from `runCron`:
 *   - the world rank sweep (tools/ranks/job.js, `tick` every 2 minutes from 03:00 to 07:59: `ranks: ['03:00']`, hours 3 to 7)
 *   - the Arena Compare's refresh (tools/arena `refreshAll`, 02:40, a run of its own: it stays under 50 outgoing requests),
 *     kept with `recorded(env, 'arena', now, arena.refreshAll)`; the clean-up used to run after it, even when it crashed
 * (Not in index.js: the Worker's entry may only export its handlers.)
 */
import { pruneFailures } from './auth.js';
import { putDoc } from './db.js';
import { fetchRides } from './tools/caravan-rides/job.js';
import * as playerwatch from './tools/playerwatch/index.js';
import * as plunder from './tools/plunder/index.js';
import { tick as squadsTick } from './tools/squads/job.js';
import { prune } from './tracker/cache.js';
import { pruneLog } from './tracker/keys.js';

export const CRON = '* * * * *';

/** When each daily job starts, UTC. A new one goes here and into `runCron`, on an even minute. */
export const SCHEDULE = { plunder: ['02:30'], caravanRides: ['02:34'], cleanup: ['02:40'], squads: ['09:00', '21:00'] };

/**
 * The jobs that run on every firing that is no daily job's, not at a time of day (`everyMinutes`); the admin page lists them with the daily ones. A new one goes here, into `runCron`
 * and into `recurringJobs` (tools/admin/index.js), which tells the page whether it is on and what its last run came to.
 */
export const RECURRING = { playerwatch: { everyMinutes: 1 } };

/** The second run of the Plunder Watch's refresh (`refreshBase`): not a job of its own. */
const PLUNDER_BASE = '02:32';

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

const cleanUp = async (env, now) => {
    await pruneLog(env.DB, now); // the key usage of the days before today
    await pruneFailures(env.DB, now); // the wrong passwords whose lockout is over
    return { ok: true, removed: await prune(env.DB, now) };
};

export async function runCron(now, env) {
    const time = now.toISOString().slice(11, 16);
    if (now.getUTCMinutes() % 2 === 0) {
        // the squad snapshot takes the whole hour it starts in, a part per firing
        if (SCHEDULE.squads.some((start) => start.slice(0, 2) === time.slice(0, 2))) return squadsTick(env, now);
        if (SCHEDULE.plunder.includes(time)) return recorded(env, 'plunder', now, plunder.refreshAll);
        if (time === PLUNDER_BASE) return plunder.refreshBase(env, now);
        if (SCHEDULE.caravanRides.includes(time)) return recorded(env, 'caravanRides', now, fetchRides);
        if (SCHEDULE.cleanup.includes(time)) return recorded(env, 'cleanup', now, cleanUp);
    }
    return playerwatch.tick(env, now); // every other firing
}
