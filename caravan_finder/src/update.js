/**
 * The status of a server's map update, from the tracker's `GET /api/map/update/status` (pure, no I/O).
 *
 * The answer (as the website's own page reads it) has: `updates_paused`, `game_outage`, `job` (null, or `{ status:
 * 'queued' | 'running', progress_pct, job_id }`), `queue_position` / `queue_length`, and two cooldowns in seconds: the
 * server's (`cooldown_remaining_sec`, of `cooldown_total_sec`, 1800: the same for everybody, since a new token sees it too,
 * so `total - remaining` is how long ago the last update was) and the caller's IP
 * (`ip_cooldown_remaining_sec`; the whole answer is in `tracker_api/openapi.json`, `MapUpdateStatus`). Only the server's is kept: the IP the tracker sees is this Worker's, not the user's, so its
 * cooldown says nothing about the user's own button. What the values mean is read from the data, not documented.
 */

/** How long the status of a server's update is reused (seconds): the page asks every few seconds while a job runs. */
// Longer than the page's idle poll gap (UPDATE_IDLE_MS in app.js), so a routine poll is answered from the cache, not the
// tracker; short enough that a running job's progress and a just-finished update are still seen soon.
export const STATUS_CACHE_SECONDS = 12;

/** What the page needs of the status, or null where the data isn't one. */
export function normalizeUpdate(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || !('cooldown_remaining_sec' in body)) return null;
    const job = body.job && typeof body.job === 'object' ? body.job : null;
    const number = (value) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : null);
    return {
        paused: Boolean(body.updates_paused),
        outage: Boolean(body.game_outage),
        job: job ? { status: String(job.status), progressPct: Math.round(number(job.progress_pct) ?? 0) } : null,
        queuePosition: number(body.queue_position),
        queueLength: number(body.queue_length) ?? 0,
        cooldownSec: Math.max(0, Math.round(number(body.cooldown_remaining_sec) ?? 0)),
        cooldownTotalSec: Math.max(0, Math.round(number(body.cooldown_total_sec) ?? 1800)),
    };
}
