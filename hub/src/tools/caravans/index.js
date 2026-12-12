/**
 * Pumpkin Caravans and Visitors, shown by `public/caravans/`: for a bubble server (`SHORTCUT_SERVERS`), the Pumpkin Caravans (the
 * top tier) nobody has plundered yet and the top tier Golden Trains (alliance caravans) plundered fewer than twice that are still on the way
 * (`GET /api/caravans/list?kid=`), and the players on our own
 * server's map who are from another server (`GET /api/caravans/foreigners?kid=`, the visitors page; our own server is the player's
 * own profile's kingdom, else `SERVER`, handed to the pages by `/api/config`). The scan of a server's map is started with
 * `POST /api/caravans/update?kid=` and followed with `GET /api/caravans/update?kid=` (update.js).
 *
 * The maps come from the tracker's key API (`GET /v1/map/<server>?layers=...`, a Pro key, one request of the key each time,
 * a few MB for the cities), of which only the filtered answer is kept: the raw map would cost more CPU to store than a free
 * Worker has. The pages are public, so they must not decide what the key is spent on:
 *  - only the offered servers (`public/caravans/servers.js`) are looked at, anything else is `server_not_offered` before a cache or
 *    the tracker is touched; nothing is asked of the tracker for a request that can be answered from what is kept;
 *  - a view is kept until a newer map can exist by the map's own clock (`viewDueAt`: its scan plus five minutes), and ends early when a scan
 *    of the server was seen to finish (`doneAt`);
 *  - of several looks at once one reads the map (a lease, let go when the view is kept; after a failed read it runs out by itself, so the
 *    tracker is not asked over and over), the others get the kept view, marked `stale`;
 *  - looks and scans have a daily budget of their own (usage.js); used up, the kept view is shown, marked `stale`.
 * Only the action password starts a scan or follows its job (the tracker lets a key start one per server every 10 minutes); a public
 * request only reads what is stored. Don't add a way around any of this.
 */
import { ACTION, PUBLIC, levelOfRequest } from '../../auth.js';
import { homeServer } from '../../base.js';
import { fail, json } from '../../http.js';
import { KEEP_MS, claimLease, readCache, releaseLease, writeCache } from '../../tracker/cache.js';
import { errorCodeOf } from '../../tracker/client.js';
import { askApi, sendApi } from '../../tracker/index.js';
import { SCAN_GAP_MS, offered } from '../../../public/caravans/servers.js';
import { findCaravans, parseKid, viewDueAt } from './caravans.js';
import { findForeigners } from './foreigners.js';
import { API_REUSE_MS, afterJob, afterStart, emptyState, isActive, pollDelayMs, publicState, scanMissing, settle } from './update.js';
import { callsLeft, countCall, readUsage } from './usage.js';

/** How long one run holds the right to read a view's map, and one the right to start a scan (ms). */
const VIEW_LEASE_MS = 30_000;
const SCAN_LEASE_MS = 15_000;

// The views of a map: which layers it asks for, how each is built from the tracker's map, and how a look at it is logged.
const VIEWS = {
    list: { layers: 'caravans', build: findCaravans, log: (found) => `${found.caravans.length} caravans and ${found.trains.length} trains of ${found.total} on the map` },
    foreigners: { layers: 'cities', build: findForeigners, log: (found) => `${found.players.length} players from another server of ${found.total}` },
};

const stateKey = (kid) => `view:update:${kid}`;

const warn = (what, kid, result) =>
    console.warn(`${what} of server ${kid} failed: ${result?.status || 'no response'}${result?.error ? ` (${result.error})` : ''}`);

/** The answer for a call of the tracker that gave no usable result (`null`: no key had a request left, nothing was sent). */
function trackerFailure(what, kid, result) {
    if (!result) return fail('keys_used_up', 502);
    if (result.status === 404 && errorCodeOf(result.body) === 'unknown_server') return fail('unknown_server', 404);
    warn(what, kid, result);
    if (result.status === 403) return fail('pro_required', 502, { upstream: 403 }); // the key has no Pro membership
    if (result.status === 429) return fail('tracker_limit', 502, { upstream: 429 });
    return fail('upstream_failed', 502, { upstream: result.status });
}

/** A kept view as it is now: its clock has run on since it was made, and `readAgoSec` says how long ago the tracker was asked for it. */
const aged = (kept, now) => ({ ...kept.body, serverMs: kept.body.serverMs + (now.getTime() - kept.fetchedAt), readAgoSec: Math.round((now.getTime() - kept.fetchedAt) / 1000) });

/** The server's scan state from what `readCache` found, with a job nobody has followed given up (and that kept). */
async function settledState(env, found, kid, now) {
    const stored = found.get(stateKey(kid))?.body ?? emptyState();
    const state = settle(stored, now.getTime());
    if (state !== stored) await writeCache(env.DB, [[stateKey(kid), state]], now);
    return state;
}

/**
 * Server `kid` in one view of its map (also the thieves' page: `src/tools/thieves/`). `view` is `{ layers, build, log }` as in `VIEWS`,
 * `name` what it is kept under. The order of a look: a kept view that is young enough and newer than the last scan seen to finish is
 * answered; else, unless the day's budget is used up or another run is reading, the map is read (one request of the key) and the
 * filtered view kept; a failure, the budget or a busy lease answer the last kept view (up to a day old), `stale` saying why, if there is one.
 */
export async function handleView(name, view, kid, env, now) {
    const key = `view:${name}:${kid}`;
    const found = await readCache(env.DB, [key, stateKey(kid)], KEEP_MS, now);
    const kept = found.get(key);
    const state = await settledState(env, found, kid, now);
    const nowMs = now.getTime();
    const young = kept && nowMs < viewDueAt(kept.body, kept.fetchedAt);
    // a scan that was seen to finish and is not in the kept map yet (the tracker reuses its answers for a while): asked again, not faster than that
    const pending = kept && scanMissing(state, kept.body.scanAt, nowMs);
    if (young && !(state.doneAt !== null && state.doneAt > kept.fetchedAt) && !(pending && nowMs - kept.fetchedAt >= API_REUSE_MS)) {
        return json(pending ? { ...aged(kept, now), stale: 'pending' } : aged(kept, now));
    }

    /** The kept view, marked why it is old. */
    const stale = (reason) => json({ ...aged(kept, now), stale: reason });
    const usage = await readUsage(env, now);
    if (callsLeft(env, usage) <= 0) return kept ? stale('budget') : fail('map_budget_used', 503);
    if (!(await claimLease(env.DB, `lease:${key}`, VIEW_LEASE_MS, now))) return kept ? stale('busy') : fail('map_busy', 503);
    await countCall(env, usage, name, kid, now);

    const [result] = await askApi(env, [`/v1/map/${kid}?layers=${view.layers}`], { fresh: false, keep: false, now });
    let failure;
    if (result?.ok) {
        const built = view.build(result.body, now.getTime());
        if (built) {
            await writeCache(env.DB, [[key, built]], now);
            await releaseLease(env.DB, `lease:${key}`); // done: a scan that ends soon after must not find the map "being read"
            console.log(`server ${kid}: ${view.log(built)}`);
            return json({ ...built, readAgoSec: 0, ...(scanMissing(state, built.scanAt, nowMs) ? { stale: 'pending' } : {}) });
        }
        console.error(`map of server ${kid} has an unknown format for the ${name} view`);
        failure = fail('upstream_changed', 502);
    } else {
        failure = trackerFailure('map', kid, result);
    }
    return kept && failure.status !== 404 ? stale('failed') : failure; // an unknown server is not a failure to cover up
}

/**
 * How long (ms) the tracker will still refuse a scan of the server because the kingdom was scanned less than ten minutes ago (by anybody), as far as the
 * kept views know: their `scanAt` on the tracker's clock. 0 where they say nothing. Asking would cost a request to be told the same.
 */
async function freshLeftMs(env, kid, nowMs, now) {
    const views = await readCache(env.DB, ['list', 'foreigners', 'thieves'].map((name) => `view:${name}:${kid}`), KEEP_MS, now);
    let left = 0;
    for (const { body, fetchedAt } of views.values()) {
        if (body.scanAt == null) continue;
        left = Math.max(left, body.scanAt + SCAN_GAP_MS - (body.serverMs + (nowMs - fetchedAt)));
    }
    return left;
}

/**
 * `GET /update`: the scan state of the server as stored (a request that may follow the job, the action password, also looks the job up
 * once the tracker's pause between looks has passed). `POST /update` (the action password): starts a scan unless one is going, the
 * server's ten minutes are not over (the key's own, or the kingdom's from its last scan by anybody, as the kept views know it), or the day's budget
 * is used up.
 */
async function handleUpdate(request, env, kid, now) {
    const nowMs = now.getTime();
    const [found, usage] = await Promise.all([readCache(env.DB, [stateKey(kid)], KEEP_MS, now), readUsage(env, now)]);
    const stored = found.get(stateKey(kid))?.body ?? emptyState();
    let state = settle(stored, nowMs);
    const answer = () => json(publicState(kid, state, nowMs, callsLeft(env, usage) <= 0));
    const save = () => (state === stored ? undefined : writeCache(env.DB, [[stateKey(kid), state]], now));

    if (request.method === 'GET') {
        if (isActive(state) && (await levelOfRequest(request, env)) >= ACTION && (await claimLease(env.DB, `lease:job:${kid}`, pollDelayMs(state.job), now))) {
            const result = await sendApi(env, 'GET', `/v1/map/jobs/${state.job.id}`, { counted: false, now });
            if (result) state = afterJob(state, result.status, result.body, nowMs);
        }
        await save();
        return answer();
    }

    if (isActive(state) || (state.nextAt !== null && nowMs < state.nextAt)) {
        await save();
        return answer();
    }
    const fresh = await freshLeftMs(env, kid, nowMs, now);
    if (fresh > 0) {
        state = { ...state, nextAt: nowMs + fresh }; // scanned a short while ago, by somebody: no request to be told so
        await save();
        return answer();
    }
    if (callsLeft(env, usage) <= 0) return fail('map_budget_used', 503);
    if (!(await claimLease(env.DB, `lease:scan:${kid}`, SCAN_LEASE_MS, now))) return answer(); // somebody is asking right now
    await countCall(env, usage, 'scan', kid, now);
    const result = await sendApi(env, 'POST', `/v1/map/${kid}/update`, { now });
    const next = result && afterStart(result.status, result.body, nowMs, state);
    if (!next) return result?.ok ? fail('upstream_changed', 502) : trackerFailure('update', kid, result);
    state = next;
    await save();
    await releaseLease(env.DB, `lease:scan:${kid}`);
    return answer();
}

/** Starting a scan is the action password's; every look is public. */
export const levelFor = (method, path) => (method === 'POST' && path === '/update' ? ACTION : PUBLIC);

/** `/api/caravans/<path>`. */
export async function handle(request, env, path, now = new Date()) {
    const view = { '/list': 'list', '/foreigners': 'foreigners', '/update': 'update' }[path];
    if (!view || (request.method !== 'GET' && !(view === 'update' && request.method === 'POST'))) return fail('not_found', 404);
    const kid = parseKid(new URL(request.url).searchParams.get('kid'));
    const home = view === 'list' ? null : await homeServer(env);
    if (kid === null || !offered(view, kid, home)) return fail('server_not_offered', 400);
    return view === 'update' ? handleUpdate(request, env, kid, now) : handleView(view, VIEWS[view], kid, env, now);
}
