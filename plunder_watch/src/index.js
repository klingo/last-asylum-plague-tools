/**
 * Plunder Watch: a Cloudflare Worker that keeps a watchlist of plunder targets and serves the page that shows it
 * (`public/`, static assets; only `/api/*` runs this Worker).
 *
 * After Saturday's big fight players get relocated, so a good target found earlier is hard to find again. The Worker
 * keeps the list in KV (one entry, `state`) and reads every target's profile from the Last Asylum Tracker API once a day
 * (cron, 30 minutes after the game's reset) or when the page asks (a manual refresh, at most one every 5 minutes). The
 * player's own base (`ME`, by name, then by id) is read the same way, and the list is sorted by distance from it. The
 * tracker has no resource data: the Grain / Timber / Herb share of a target is the user's own note.
 *
 * Every `/api/*` route needs `Authorization: Bearer <ACCESS_TOKEN>` (a secret; without one set, nothing is allowed): the
 * list is private and a refresh spends requests. A refresh costs targets + 1 requests (`?fresh=1`, same cost) of the
 * `LAT_API_KEY`; it stops at a 401 (key rejected) or 429 (limit used up). The profiles are fetched first and merged into
 * the state as it is at the end, so a slider saved or a target removed meanwhile isn't lost.
 *
 * Secrets (`wrangler secret put`): `LAT_API_KEY`, `ACCESS_TOKEN`. State: KV `STATE`, key `state`.
 */
import { getPlayer, getPlayerByName } from './api.js';
import {
    MAX_TARGETS,
    REFRESH_COOLDOWN,
    cleanRatio,
    entryFromProfile,
    nextRefreshAllowedAt,
    parseQuery,
    ratioFromAmounts,
    sortTargets,
    validRatio,
} from './watchlist.js';

const STATE_KEY = 'state';
// Profiles fetched at the same time (the API is a small service, don't hit it with 40 at once).
const CONCURRENCY = 5;

const emptyState = () => ({ me: null, meName: null, targets: {}, refreshedAt: null, lastAttemptAt: null });

async function loadState(env) {
    return { ...emptyState(), ...(await env.STATE.get(STATE_KEY, 'json')) };
}

const saveState = (env, state) => env.STATE.put(STATE_KEY, JSON.stringify(state));

function json(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
}

const fail = (error, status) => json({ error }, status);

/** What the page gets: the player's base, the targets by distance, when they were refreshed and when a refresh may be asked again. */
function listOf(state) {
    return {
        me: state.me,
        targets: sortTargets(state.targets, state.me),
        refreshedAt: state.refreshedAt,
        nextRefreshAllowedAt: nextRefreshAllowedAt(state.lastAttemptAt),
    };
}

/** Whether the request carries the access token: digests of both are compared, so the length and content don't show in the time. */
async function authorized(request, env) {
    const expected = env.ACCESS_TOKEN;
    if (!expected) return false;
    const given = (request.headers.get('Authorization') ?? '').replace(/^Bearer /, '');
    const digest = async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    const [a, b] = await Promise.all([digest(given), digest(expected)]);
    let difference = 0;
    for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
    return difference === 0;
}

/**
 * Reads the base and every target from the tracker and writes what came of it. A failed profile keeps its old entry
 * (and gets `failed_at`); a 401 or 429 stops the run, the rest stay as they were.
 * Returns `{ ok: false, error }` when nothing could be tried, else `{ ok: true, stopped }` (the status that stopped it, or null).
 */
export async function refreshAll(env, now = new Date()) {
    const apiKey = String(env.LAT_API_KEY ?? '').trim();
    if (!apiKey) {
        console.error('no LAT_API_KEY set: nothing can be refreshed');
        return { ok: false, error: 'no_key' };
    }
    const before = await loadState(env);
    const server = Number(env.SERVER);
    const meName = String(env.ME ?? '').trim();
    let remaining = null;
    let stopped = null;

    /** One request; a 401 or 429 ends the run (later requests are not sent, `null`). */
    const read = async (lookup) => {
        if (stopped) return null;
        const result = await lookup();
        if (result.remaining !== null) remaining = result.remaining;
        if (result.status === 401 || result.status === 429) stopped = result.status;
        return result;
    };

    let me = null;
    if (meName) {
        const byName = !before.me || before.meName !== meName;
        const result = await read(() =>
            byName ? getPlayerByName(apiKey, server, meName, true) : getPlayer(apiKey, before.me.uid, true),
        );
        if (result?.ok) me = result.body;
        else if (result) console.warn(`own base lookup failed: ${result.status || 'no response'}`);
    }
    const profiles = new Map(); // uid > profile
    const failed = new Set(); // uids whose read failed
    const uids = Object.keys(before.targets);
    for (let i = 0; i < uids.length; i += CONCURRENCY) {
        const batch = uids.slice(i, i + CONCURRENCY);
        const results = await Promise.all(batch.map((uid) => read(() => getPlayer(apiKey, uid, true))));
        results.forEach((result, j) => {
            if (!result) return;
            if (result.ok) return profiles.set(batch[j], result.body);
            failed.add(batch[j]);
            const label = before.targets[batch[j]].nick ?? batch[j];
            console.warn(`profile ${label} (${batch[j]}) failed: ${result.status || 'no response'}`);
        });
    }

    // Merge into the state as it is now: a slider or a removal during the run stays.
    const state = await loadState(env);
    let moved = 0;
    for (const [uid, profile] of profiles) {
        if (!state.targets[uid]) continue;
        const entry = entryFromProfile(profile, state.targets[uid], now);
        if (entry.moved?.at === now.toISOString()) moved++;
        state.targets[uid] = entry;
    }
    for (const uid of failed) if (state.targets[uid]) state.targets[uid].failed_at = now.toISOString();
    if (me) {
        state.me = entryFromProfile(me, state.meName === meName ? state.me : null, now);
        state.meName = meName;
    }
    state.lastAttemptAt = now.toISOString();
    if (profiles.size > 0 || me) state.refreshedAt = now.toISOString();
    await saveState(env, state);

    console.log(
        [
            `refreshed ${profiles.size} of ${uids.length} targets`,
            `${failed.size} failed`,
            `${moved} moved`,
            stopped ? `stopped by the tracker (${stopped})` : null,
            remaining === null ? null : `${remaining} requests left at the API`,
        ]
            .filter(Boolean)
            .join(' · '),
    );
    return { ok: true, stopped };
}

/**
 * Adds the player the page's text names (an id or a name). `amounts` (optional: `{ grain, timber, herb }`, what the player
 * holds of each resource) is turned into a share and only that is kept; checked before any request is spent.
 */
async function addTarget(request, env, now) {
    const body = await request.json().catch(() => null);
    const query = parseQuery(body?.query);
    if (!query) return fail('bad_query', 400);
    const ratio = body.amounts === undefined || body.amounts === null ? null : ratioFromAmounts(body.amounts);
    if (body.amounts !== undefined && body.amounts !== null && !ratio) return fail('bad_amounts', 400);
    const apiKey = String(env.LAT_API_KEY ?? '').trim();
    if (!apiKey) return fail('no_key', 500);
    const before = await loadState(env);
    if (Object.keys(before.targets).length >= MAX_TARGETS) return fail('full', 400);
    if (query.uid && before.targets[query.uid]) return fail('exists', 409);

    const result = query.uid
        ? await getPlayer(apiKey, query.uid, true)
        : await getPlayerByName(apiKey, Number(env.SERVER), query.name, true);
    if (!result.ok) {
        if (result.status === 404) return fail('not_found', 404);
        const reason = { 401: 'tracker_rejected', 429: 'tracker_limit' }[result.status] ?? 'lookup_failed';
        return fail(reason, 502);
    }
    const uid = String(result.body.uid ?? result.body.player_id);
    const state = await loadState(env);
    if (state.targets[uid]) return fail('exists', 409);
    if (Object.keys(state.targets).length >= MAX_TARGETS) return fail('full', 400);
    state.targets[uid] = { ...entryFromProfile(result.body, null, now), ratio };
    await saveState(env, state);
    return json(listOf(state));
}

async function handleApi(request, env, now) {
    const { pathname } = new URL(request.url);
    const method = request.method;
    if (method === 'GET' && pathname === '/api/list') return json(listOf(await loadState(env)));
    if (method === 'POST' && pathname === '/api/targets') return addTarget(request, env, now);
    if (method === 'POST' && pathname === '/api/refresh') {
        const state = await loadState(env);
        if (state.lastAttemptAt && now.getTime() - new Date(state.lastAttemptAt).getTime() < REFRESH_COOLDOWN) {
            return json({ ...listOf(state), error: 'cooldown' }, 429);
        }
        const result = await refreshAll(env, now);
        if (!result.ok) return fail(result.error, 500);
        return json({ ...listOf(await loadState(env)), stopped: result.stopped });
    }
    const target = pathname.match(/^\/api\/targets\/(\d+)(\/ratio)?$/);
    if (target) {
        const [, uid, ratioRoute] = target;
        const state = await loadState(env);
        if (!state.targets[uid]) return fail('unknown_target', 404);
        if (method === 'DELETE' && !ratioRoute) {
            delete state.targets[uid];
            await saveState(env, state);
            return json(listOf(state));
        }
        if (method === 'PUT' && ratioRoute) {
            const ratio = await request.json().catch(() => null);
            if (!validRatio(ratio)) return fail('bad_ratio', 400);
            state.targets[uid].ratio = cleanRatio(ratio);
            await saveState(env, state);
            return json({ ratio: state.targets[uid].ratio });
        }
    }
    return fail('not_found', 404);
}

export default {
    async scheduled(_event, env, ctx) {
        ctx.waitUntil(refreshAll(env));
    },
    async fetch(request, env) {
        if (!new URL(request.url).pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
        if (!(await authorized(request, env))) return fail('unauthorized', 401);
        return handleApi(request, env, new Date());
    },
};
