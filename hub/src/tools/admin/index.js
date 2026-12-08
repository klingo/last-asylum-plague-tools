/**
 * The admin page's data, shown by `public/admin/`: `GET /api/admin/status` (action password) says when each scheduled job
 * starts (cron.js) and what its last run came to, and what is left of every API key today. A key is told by its place in
 * `LAT_API_KEYS`, never by its text. Asking the tracker about a key (`/v1/quota`) is itself one request, so the answer is
 * reused for `QUOTA_MAX_AGE`.
 */
import { ACTION } from '../../auth.js';
import { SCHEDULE } from '../../cron.js';
import { getTexts } from '../../db.js';
import { fail, json } from '../../http.js';
import { keyStatus } from '../../tracker/index.js';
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
    const { at, ok, read, failed, removed, error, stopped } = run;
    return { at, state: ok && !stopped ? 'ok' : 'failed', read, failed, removed, error: error ?? (stopped ? `tracker_${stopped}` : undefined) };
}

async function status(env, now) {
    const docs = new Map((await getTexts(env.DB, 'runs', 'squads')).map((row) => [`${row.tool}/${row.id}`, JSON.parse(row.json)]));
    const last = {
        plunder: dailyRun(docs.get('runs/plunder')),
        arena: dailyRun(docs.get('runs/arena')),
        cleanup: dailyRun(docs.get('runs/cleanup')),
        squads: squadRun(docs.get('squads/job'), now),
    };
    return json({
        jobs: Object.entries(SCHEDULE).map(([name, at]) => ({ name, at, last: last[name] })),
        keys: await keyStatus(env, { maxAge: QUOTA_MAX_AGE, now }),
    });
}

export const levelFor = () => ACTION;

/** `/api/admin/<path>`. */
export async function handle(request, env, path, now = new Date()) {
    if (request.method !== 'GET' || path !== '/status') return fail('not_found', 404);
    return status(env, now);
}
