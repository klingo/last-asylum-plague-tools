/**
 * The admin page's data, shown by `public/admin/`: `GET /api/admin/status` (admin password) says when each scheduled job
 * starts (cron.js; `jobs`) or that it runs every minute (`recurring`: the home map's scan and Player Watch: whether the scans are on, whether Player Watch's notifications are, the key it scans with and the map it last handled) and what its last run came to, and what is left of every API key today. A key is told by its place in
 * `LAT_API_KEYS`, never by its text. Asking the tracker about a key (`/v1/quota`) is itself one request, so the answer is
 * reused for `QUOTA_MAX_AGE`. `version` is the deployed version of the Worker (the `CF_VERSION_METADATA` binding of wrangler.toml: its `id`, the `Current Version ID` that a deploy prints, and when it was uploaded), null where there is no binding (a local run). `usage` is today's key usage per key and five minutes (tracker/keys.js), for the chart of the day. `maps` is the day's map calls (looks and scans) against their budget of their own, from `../map/usage.js`.
 */
import { ADMIN } from '../../auth.js';
import { RECURRING, SCHEDULE } from '../../cron.js';
import { getDoc, getTexts, putDoc } from '../../db.js';
import { fail, json } from '../../http.js';
import { keyStatus } from '../../tracker/index.js';
import { keysOf, readLog, watchKeyIndex } from '../../tracker/keys.js';
import { scansOn, setScans } from '../map/cron-switch.js';
import { notProToday, withoutNotPro } from '../map/keys.js';
import { mapBudget, callsLeft, readUsage } from '../map/usage.js';
import { isNotifying, loadDocs } from '../playerwatch/list.js';
import { slotOf } from '../squads/job.js';

export const QUOTA_MAX_AGE = 10 * 60_000;

/** The deployed version, `{ id, tag, uploadedAt }`, or null where the Worker has none (the binding is Cloudflare's, so a local run or a test has none). */
const versionOf = (env) => (env.CF_VERSION_METADATA?.id ? { id: env.CF_VERSION_METADATA.id, tag: env.CF_VERSION_METADATA.tag || null, uploadedAt: env.CF_VERSION_METADATA.timestamp || null } : null);
/** The usage rows of today (one per key and five minutes) as the points of each key's chart, in the keys' order: `[at, used, remaining]`. */
function pointsOf(rows, keyCount) {
    const points = Array.from({ length: keyCount }, () => []);
    for (const { key, at, used, remaining } of rows) points[key]?.push([at, used, remaining]); // a key that is not in the secret any more has no list
    return points.map((list) => ({ points: list }));
}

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
    return { budget: mapBudget(env), views: usage.views, scans: usage.scans, left: callsLeft(env, usage), recent: usage.recent };
}

/**
 * The recurring jobs (cron.js `RECURRING`) as `{ name, everyMinutes, ...state }`. Player Watch: `scans` (the cron scans the home server, the switch of this page), `on` (Player Watch's notifications are switched on and there are players to watch), `key` (the number of the key its scans use, 1-based like the keys table;
 * null where it has no key of its own and takes any), `last` the map it last handled: `ok`, or `stalled` while no new map came for a long time.
 */
async function recurringJobs(env) {
    const { list, seen } = await loadDocs(env);
    const key = watchKeyIndex(env);
    const state = {
        playerwatch: { scans: await scansOn(env), on: isNotifying(list), key: key === null ? null : key + 1, last: seen.scanAt ? { at: new Date(seen.scanAt).toISOString(), state: seen.stalledAt === null ? 'ok' : 'stalled' } : null },
    };
    return Object.entries(RECURRING).map(([name, { everyMinutes }]) => ({ name, everyMinutes, ...state[name] }));
}

async function status(env, now) {
    const docs = new Map((await getTexts(env.DB, 'runs', 'squads')).map((row) => [`${row.tool}/${row.id}`, JSON.parse(row.json)]));
    const last = {
        plunder: dailyRun(docs.get('runs/plunder')),
        caravanRides: dailyRun(docs.get('runs/caravanRides')),
        cleanup: dailyRun(docs.get('runs/cleanup')),
        squads: squadRun(docs.get('squads/job'), now),
    };
    const keys = await keyStatus(env, { maxAge: QUOTA_MAX_AGE, now });
    const noPro = notProToday((await getDoc(env.DB, 'map', 'slots'))?.notPro, now);
    return json({
        jobs: Object.entries(SCHEDULE).map(([name, at]) => ({ name, at, last: last[name] })),
        recurring: await recurringJobs(env),
        keys: keys.map((key, index) => ({ ...key, noPro: noPro.includes(index) })),
        usage: pointsOf(await readLog(env, now), keys.length), // after the keys: asking them is a request too, and is in it
        maps: await mapCalls(env, now),
        version: versionOf(env),
    });
}

export const levelFor = () => ADMIN;

/**
 * `/api/admin/<path>`: `GET /status`, `PUT /scans` `{ on }`, the switch of the cron's scans of the home server (the answer is the new state, `{ scans }`), and `POST /keys/pro` `{ key }`
 * (the key's place, 0-based like `keys` of the status): a key that answered `pro_required` is left out of the scans until the next UTC day, and this takes it back at once (after its
 * Patreon was renewed). It is tried on the next scan and left out again if the tracker still refuses it. The answer is `{ key, noPro: false }`.
 */
export async function handle(request, env, path, now = new Date()) {
    if (request.method === 'POST' && path === '/keys/pro') {
        const body = await request.json().catch(() => null);
        if (!Number.isInteger(body?.key) || body.key < 0 || body.key >= keysOf(env).length) return fail('bad_request', 400);
        const slots = (await getDoc(env.DB, 'map', 'slots')) ?? {};
        await putDoc(env.DB, 'map', 'slots', { nextAt: {}, ...slots, notPro: withoutNotPro(slots.notPro, body.key, now) });
        return json({ key: body.key, noPro: false });
    }
    if (request.method === 'PUT' && path === '/scans') {
        const body = await request.json().catch(() => null);
        if (typeof body?.on !== 'boolean') return fail('bad_request', 400);
        await setScans(env, body.on);
        return json({ scans: body.on });
    }
    if (request.method !== 'GET' || path !== '/status') return fail('not_found', 404);
    return status(env, now);
}
