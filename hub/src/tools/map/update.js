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
 * The state is kept per server (index.js): `{ job, nextAt, doneAt, scanSeenAt, scanStartedAt, problem }`. `nextAt` is when the kingdom may be scanned again
 * (10 minutes after a scan we started, or what a `fresh` answer said; joining somebody's scan and a failed scan don't use it), `doneAt` when a scan
 * was seen to finish (the kept views older than that are read again), `scanSeenAt` when a scan's job was seen `done` and `scanStartedAt` when that job was started (its map is waited for: `scanMissing`), `problem` a game outage or paused updates for a few minutes.
 * The key's own cooldown (10 minutes after it started a scan of any server) is not here but in the slots (auto.js, `keyWait`).
 * Anybody who has the page open follows the job, so one nobody follows is given up after `JOB_STALE_MS`.
 */
import { KEY_GAP_MS, KINGDOM_GAP_MS } from '../../../public/caravans/servers.js';
import { API, errorCodeOf } from '../../tracker/client.js';
/** A job nobody has followed for this long is given up as lost (a scan takes 20 to 40 seconds). */
export const JOB_STALE_MS = 180_000;
/** The least time between two looks at one job (the tracker answers `poll_too_fast` below about a second). */
export const POLL_MIN_MS = 1000;
/** How long an outage, and how long the end of a scan, stays in what the page shows. */
export const PROBLEM_MS = 300_000;
/** The statuses of a job that is still going. */
const ACTIVE = new Set(['queued', 'logging_in', 'scanning', 'saving']);

/**
 * The tracker seems to answer a map from a copy it reuses for about 30 seconds (not documented, seen once: `cache-control: private, max-age=30`; two reads 21 s apart had the same
 * `age_sec`), so a map read right after a scan can still be the old one. A scan that was seen to finish (`scanSeenAt`) is therefore asked for again,
 * not faster than that, until the map's own scan time shows it: `scanMissing`. A map is the scan's own when it was scanned after the job started (the moment it was seen
 * to finish says nothing: a scan nobody followed may have finished minutes before it was seen).
 */
export const API_REUSE_MS = 30_000;
/** How long after a scan was seen to finish its map is still waited for, and how far before that moment a scan time still counts as that scan. */
export const SCAN_WAIT_MS = 600_000;
const SCAN_SLACK_MS = 90_000;

export const emptyState = () => ({ job: null, nextAt: null, doneAt: null, scanSeenAt: null, scanStartedAt: null, problem: null });

/**
 * Whether a map (its `scanAt`, ms, on the tracker's clock; null where unknown) still lacks the scan seen to finish, which it is waited for: it was scanned before
 * that scan's job started (`scanStartedAt`, else the moment it was seen to finish), less the slack.
 */
export function scanMissing(state, scanAt, nowMs) {
    const seen = state.scanSeenAt ?? null;
    const since = state.scanStartedAt ?? seen;
    return seen !== null && scanAt !== null && scanAt !== undefined && nowMs - seen < SCAN_WAIT_MS && scanAt < since - SCAN_SLACK_MS;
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
        mapUrl: typeof body.map_url === 'string' ? body.map_url : null,
        readAt: nowMs,
    };
}

/**
 * The state after the start request's answer (`previous` the state before it), or null where the answer isn't one of the documented ones.
 * A refusal for the key's cooldown (429) leaves the server as it was: it is the key's wait, not the kingdom's (`keyWait`).
 */
export function afterStart(status, body, nowMs, previous = emptyState()) {
    if (!body || typeof body !== 'object') return null;
    if (status === 202) {
        const job = jobOf(body, nowMs);
        return job ? { ...previous, job: { ...job, startedAt: nowMs }, nextAt: body.joined ? previous.nextAt : nowMs + KINGDOM_GAP_MS, problem: null } : null;
    }
    if (status === 200 && body.fresh === true) {
        const after = number(body.next_update_after_sec);
        return { ...previous, job: null, nextAt: nowMs + (after === null ? KINGDOM_GAP_MS : after * 1000), doneAt: nowMs, problem: null };
    }
    const code = errorCodeOf(body);
    if (status === 429 && code === 'update_cooldown') return { ...previous, problem: null };
    if (status === 503 && (code === 'game_outage' || code === 'map_updates_unavailable')) {
        return { ...previous, problem: { code, until: nowMs + PROBLEM_MS } };
    }
    return null;
}

/**
 * When the key that sent a start request may start its next scan (ms), from the answer: 10 minutes after a scan it really started (not one it
 * joined), what a 429 `update_cooldown` says (`retry_after_sec`); null where the answer used no slot (a fresh kingdom, an outage, anything else).
 */
export function keyWait(status, body, nowMs) {
    if (!body || typeof body !== 'object') return null;
    if (status === 202) return body.joined ? null : nowMs + KEY_GAP_MS;
    if (status === 429 && errorCodeOf(body) === 'update_cooldown') {
        const detail = body.detail && typeof body.detail === 'object' ? body.detail : body;
        const retry = number(detail.retry_after_sec ?? body.retry_after_sec);
        return nowMs + (retry === null ? KEY_GAP_MS : retry * 1000);
    }
    return null;
}

/**
 * A tracker answer as one short log line (its JSON, cut at `LOG_BODY_MAX` characters): the start and job answers may carry fields the docs leave open
 * (`additionalProperties: true`), which the logs show so a later change can use them (a time when the next scan is allowed). An answer has no key or name in it.
 */
const LOG_BODY_MAX = 600;
export function bodyForLog(body) {
    let text;
    try {
        text = JSON.stringify(body);
    } catch {
        text = undefined;
    }
    if (text === undefined) return String(body);
    return text.length > LOG_BODY_MAX ? `${text.slice(0, LOG_BODY_MAX)}...` : text;
}

/**
 * Where to read the map of a finished scan: the job's `map_url` (the docs say "when it is done, read `map_url`"; its shape was not seen yet), as a path on the
 * key API with the layers asked for, or null where there is none or it is not an address of the key API's own map (the key is never sent anywhere else).
 */
export function scanMapPath(mapUrl, layers) {
    if (typeof mapUrl !== 'string' || !mapUrl) return null;
    let url;
    try {
        url = new URL(mapUrl, API);
    } catch {
        return null;
    }
    if (url.origin !== API || !/^\/v1\/map\/\d+$/.test(url.pathname)) return null;
    url.searchParams.set('layers', layers);
    return `${url.pathname}${url.search}`;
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
    const read = jobOf({ job_id: state.job.id, ...body }, nowMs);
    if (!read) return state;
    const job = { ...read, startedAt: state.job.startedAt ?? null }; // when the job was started (by us, or first seen: a joined one may be older)
    if (job.status === 'done') return { ...state, job, doneAt: nowMs, scanSeenAt: nowMs, scanStartedAt: job.startedAt };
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
 * What the page gets: the job while it goes and for `PROBLEM_MS` after it ended, the seconds until a scan may be asked (0: now; the later of
 * the kingdom's wait and the key's, `keyReadyAt`), a game outage or paused updates (`game_outage`, `map_updates_unavailable`) while it
 * lasts, whether the day's map calls are used up and when a scan was last seen to end (`doneAt`: the page loads the map again when it changes). `plan` (auto.js, `planFor`) adds what the countdown shows: `nextAutoSec`, the seconds
 * until the Worker starts this server's next scan by itself (null while none is to come: a scan is going, the budget is used up, no key may
 * scan), `behindHome`, that the home server goes first, and `manual`, that this page waits for a first manual scan (auto.js, `ARM_MS`).
 */
export function publicState(kid, state, nowMs, budgetUsed, plan = {}) {
    const { job, nextAt, problem } = state;
    const shown = job && (ACTIVE.has(job.status) || nowMs - job.readAt < PROBLEM_MS) ? job : null;
    const waitUntil = Math.max(nextAt ?? 0, plan.keyReadyAt ?? 0);
    const secondsTo = (at) => (at === null || at === undefined ? null : Math.max(0, Math.ceil((at - nowMs) / 1000)));
    return {
        kid,
        job: shown && { status: shown.status, progressPct: shown.progressPct, queuePosition: shown.queuePosition, etaSec: shown.etaSec },
        cooldownSec: waitUntil > nowMs ? Math.ceil((waitUntil - nowMs) / 1000) : 0,
        problem: problem && problem.until > nowMs ? problem.code : null,
        budgetUsed,
        doneAt: state.doneAt ?? null,
        nextAutoSec: secondsTo(plan.nextAutoAt),
        behindHome: Boolean(plan.behindHome),
        manual: Boolean(plan.manual),
    };
}
