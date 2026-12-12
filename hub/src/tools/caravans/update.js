/**
 * The state of a server's map scan (pure, no I/O): what the tracker's update routes answered, as the page needs it.
 *
 * `POST /v1/map/<server>/update` (a Pro key, 1 request) asks for a fresh scan of the kingdom: 202 with a job (`job_id`, `status`,
 * `queue_position`, `eta_sec`; `joined: true` where somebody else had started it), 200 `fresh: true` (scanned less than 10 minutes
 * ago; `next_update_after_sec`), 429 `update_cooldown` (this key started a scan of it less than 10 minutes ago; `retry_after_sec`) or
 * 503 `game_outage` / `map_updates_unavailable`. `GET /v1/map/jobs/<job_id>` follows the job (free, at most once a second): `status`
 * (`queued`, `logging_in`, `scanning`, `saving`, `done`, `failed`), `progress_pct`, `queue_position`, `eta_sec`, `poll_after_ms`,
 * `error`. A scan takes 20 to 40 seconds. Where nothing was seen of these answers, how they are read is from the docs only.
 *
 * The state is kept per server (index.js): `{ job, nextAt, doneAt, problem }`. `nextAt` is when the next scan may be asked (the
 * cooldown is ten minutes per server; joining somebody's scan, a fresh answer and a failed scan don't use it), `doneAt` when a scan
 * was seen to finish (the kept views older than that are read again), `scanSeenAt` when a scan's job was seen `done` (its map is waited for: `scanMissing`), `problem` a game outage or paused updates for a few minutes.
 * Only a request that is allowed to follow the job moves it on, so one nobody follows is given up after `JOB_STALE_MS`.
 */
import { SCAN_GAP_MS } from '../../../public/caravans/servers.js';
import { errorCodeOf } from '../../tracker/client.js';

/** A server's scans are 10 minutes apart (the key's own cooldown; the kingdom's, from its last scan by anybody, is the same time). */
export const COOLDOWN_MS = SCAN_GAP_MS;
/** A job nobody has followed for this long is given up as lost (a scan takes 20 to 40 seconds). */
export const JOB_STALE_MS = 180_000;
/** The least time between two looks at one job (the tracker answers `poll_too_fast` below about a second). */
export const POLL_MIN_MS = 1000;
/** How long an outage, and how long the end of a scan, stays in what the page shows. */
export const PROBLEM_MS = 300_000;
/** The statuses of a job that is still going. */
const ACTIVE = new Set(['queued', 'logging_in', 'scanning', 'saving']);

/**
 * The tracker answers a map from a copy it reuses for about 30 seconds (`cache-control: private, max-age=30`; two reads 21 s apart had the same
 * `age_sec`), so a map read right after a scan can still be the old one. A scan that was seen to finish (`scanSeenAt`) is therefore asked for again,
 * not faster than that, until the map's own scan time shows it: `scanMissing`.
 */
export const API_REUSE_MS = 30_000;
/** How long after a scan was seen to finish its map is still waited for, and how far before that moment a scan time still counts as that scan. */
export const SCAN_WAIT_MS = 600_000;
const SCAN_SLACK_MS = 90_000;

export const emptyState = () => ({ job: null, nextAt: null, doneAt: null, scanSeenAt: null, problem: null });

/** Whether a map (its `scanAt`, ms, on the tracker's clock; null where unknown) still lacks the scan seen to finish, which it is waited for. */
export function scanMissing(state, scanAt, nowMs) {
    const seen = state.scanSeenAt ?? null;
    return seen !== null && scanAt !== null && scanAt !== undefined && nowMs - seen < SCAN_WAIT_MS && scanAt < seen - SCAN_SLACK_MS;
}

/** Whether a scan of the server is going (the state as `settle` returns it). */
export const isActive = (state) => Boolean(state.job && ACTIVE.has(state.job.status));

/** How long to wait before the job is looked at again (ms): what the tracker asked for, never under `POLL_MIN_MS`. */
export const pollDelayMs = (job) => Math.max(POLL_MIN_MS, job?.pollAfterMs ?? 0);

const number = (value) => (value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null);

/** A job from a start answer or a job answer (`body.job_id` is the job's id), or null without an id. */
function jobOf(body, nowMs) {
    const id = number(body.job_id ?? body.id);
    if (id === null) return null;
    return {
        id,
        status: String(body.status ?? 'queued'),
        progressPct: Math.round(number(body.progress_pct) ?? 0),
        queuePosition: number(body.queue_position),
        etaSec: number(body.eta_sec),
        pollAfterMs: number(body.poll_after_ms),
        error: body.error == null ? null : String(body.error),
        readAt: nowMs,
    };
}

/**
 * The state after the start request's answer (`previous` the state before it), or null where the answer isn't one of the documented ones.
 */
export function afterStart(status, body, nowMs, previous = emptyState()) {
    if (!body || typeof body !== 'object') return null;
    const detail = body.detail && typeof body.detail === 'object' ? body.detail : body;
    if (status === 202) {
        const job = jobOf(body, nowMs);
        return job ? { ...previous, job, nextAt: body.joined ? previous.nextAt : nowMs + COOLDOWN_MS, problem: null } : null;
    }
    if (status === 200 && body.fresh === true) {
        const after = number(body.next_update_after_sec);
        return { ...previous, job: null, nextAt: nowMs + (after === null ? COOLDOWN_MS : after * 1000), doneAt: nowMs, problem: null };
    }
    const code = errorCodeOf(body);
    if (status === 429 && code === 'update_cooldown') {
        const retry = number(detail.retry_after_sec ?? body.retry_after_sec);
        return { ...previous, nextAt: nowMs + (retry === null ? COOLDOWN_MS : retry * 1000), problem: null };
    }
    if (status === 503 && (code === 'game_outage' || code === 'map_updates_unavailable')) {
        return { ...previous, problem: { code, until: nowMs + PROBLEM_MS } };
    }
    return null;
}

/**
 * The state after a look at the job (`state.job` is the job followed). A look that can't be read, and `poll_too_fast`, change
 * nothing; a job the tracker no longer knows (404) is lost. A job that is `done` sets `doneAt`; one that failed gives the scan's
 * cooldown back (a failed scan doesn't use it) and, for a game outage, shows it.
 */
export function afterJob(state, status, body, nowMs) {
    if (!state.job) return state;
    if (status === 404) return { ...state, job: { ...state.job, status: 'lost', readAt: nowMs }, doneAt: nowMs };
    if (status !== 200 || !body || typeof body !== 'object') return state;
    const job = jobOf({ job_id: state.job.id, ...body }, nowMs);
    if (!job) return state;
    if (job.status === 'done') return { ...state, job, doneAt: nowMs, scanSeenAt: nowMs };
    if (job.status === 'failed') {
        const outage = job.error === 'game_outage' ? { code: 'game_outage', until: nowMs + PROBLEM_MS } : state.problem;
        return { ...state, job, nextAt: null, problem: outage };
    }
    return { ...state, job };
}

/** The state with a job nobody has followed for `JOB_STALE_MS` given up as lost (that also sets `doneAt`, as a map may be newer). */
export function settle(state, nowMs) {
    const { job } = state;
    if (job && ACTIVE.has(job.status) && nowMs - job.readAt >= JOB_STALE_MS) return { ...state, job: { ...job, status: 'lost' }, doneAt: nowMs };
    return state;
}

/**
 * What the page gets: the job while it goes and for `PROBLEM_MS` after it ended, the seconds until the next scan may be asked
 * (0: now), a game outage or paused updates (`game_outage`, `map_updates_unavailable`) while it lasts, and whether the day's map
 * calls are used up.
 */
export function publicState(kid, state, nowMs, budgetUsed) {
    const { job, nextAt, problem } = state;
    const shown = job && (ACTIVE.has(job.status) || nowMs - job.readAt < PROBLEM_MS) ? job : null;
    return {
        kid,
        job: shown && { status: shown.status, progressPct: shown.progressPct, queuePosition: shown.queuePosition, etaSec: shown.etaSec },
        cooldownSec: nextAt !== null && nextAt > nowMs ? Math.ceil((nextAt - nowMs) / 1000) : 0,
        problem: problem && problem.until > nowMs ? problem.code : null,
        budgetUsed,
    };
}
