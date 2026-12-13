/**
 * The admin page's data, shown by `public/admin/`: `GET /api/admin/status` (admin password) says when each scheduled job
 * starts (cron.js) and what its last run came to, and what is left of every API key today. A key is told by its place in
 * `LAT_API_KEYS`, never by its text. Asking the tracker about a key (`/v1/quota`) is itself one request, so the answer is
 * reused for `QUOTA_MAX_AGE`. `maps` is the day's map calls (looks and scans) against their budget of their own, from `../caravans/usage.js`.
 */
import { ADMIN } from '../../auth.js';
import { SCHEDULE } from '../../cron.js';
import { getTexts } from '../../db.js';
import { fail, json } from '../../http.js';
import { keyStatus } from '../../tracker/index.js';
import { budgetOf, callsLeft, readUsage } from '../caravans/usage.js';
import { slotOf } from '../squads/job.js';

export const QUOTA_MAX_AGE = 10 * 60_000;

/** The squad job's document as a run: `ok`, `failed`, `running` (this hour's) or `unfinished` (its hour is over). */
function squadRun(job, now) {
    if (!job) return null;
    const at = `${job.slot}:00:00.000Z`;
    if (job.phase === 'done') return { at, state: 'ok', read: job.read, failed: job.failed };
    if (job.phase === 'failed') return { at, state: 'failed', error: job.error };
    return { at, state: job.slot === slotOf(now) ? 'running' : 'unfinished' };
}

/** A daily run as cron.js kept it. */
function dailyRun(run) {
    if (!run) return null;
    const { at, ok, read, failed, failures, removed, error, stopped } = run;
    return { at, state: ok && !stopped ? 'ok' : 'failed', read, failed, failures, removed, error: error ?? (stopped ? `tracker_${stopped}` : undefined) };
}

/** The day's map calls: what the budget is, how many looks and scans there were, what is left, and the last ones (newest last). */
async function mapCalls(env, now) {
    const usage = await readUsage(env, now);
    return { budget: budgetOf(env), views: usage.views, scans: usage.scans, left: callsLeft(env, usage), recent: usage.recent };
}

async function status(env, now) {
    const docs = new Map((await getTexts(env.DB, 'runs', 'squads')).map((row) => [`${row.tool}/${row.id}`, JSON.parse(row.json)]));
    const last = {
        plunder: dailyRun(docs.get('runs/plunder')),
        cleanup: dailyRun(docs.get('runs/cleanup')),
        squads: squadRun(docs.get('squads/job'), now),
    };
    return json({
        jobs: Object.entries(SCHEDULE).map(([name, at]) => ({ name, at, last: last[name] })),
        keys: await keyStatus(env, { maxAge: QUOTA_MAX_AGE, now }),
        maps: await mapCalls(env, now),
    });
}

export const levelFor = () => ADMIN;

/** `/api/admin/<path>`. */
export async function handle(request, env, path, now = new Date()) {
    if (request.method !== 'GET' || path !== '/status') return fail('not_found', 404);
    return status(env, now);
}
