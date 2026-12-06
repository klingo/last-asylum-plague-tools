/**
 * Arena Compare: a Cloudflare Worker that compares the player's own arena teams and Raven with chosen players and serves the
 * page that shows it (`public/`, static assets; only `/api/*` runs this Worker).
 *
 * Once a day (cron, 30 minutes after the game's reset) or when the page asks (a manual refresh, at most one every 10 minutes)
 * it reads every listed player's arena teams (`GET /api/players/{uid}/arena`) and profile from the tracker website, keeps one
 * snapshot per game day for 30 days (state.js, snapshot.js) and keeps the own player (`ME`, by name on `SERVER`, then by id)
 * in the list. The comparison itself is `public/compare.js`, which the page runs too. No tracker key is needed: these routes
 * of the website have none (and no quota), but every arena read is a live lookup at the tracker, so a run asks once per
 * player and the list is capped (`MAX_PLAYERS`) to stay under a Worker's 50 subrequests (two reads per player + the KV).
 *
 * Every `/api/*` route needs `Authorization: Bearer <ACCESS_TOKEN>` (a secret; without one set, nothing is allowed): the list
 * is private. The reads are made first and merged into the state as it is at the end, so a player added or removed meanwhile
 * isn't lost. Secret (`wrangler secret put`): `ACCESS_TOKEN`. State: KV `STATE`, key `state`.
 */
import { dayAtLeast, changeOf, metricsOf, series } from '../public/compare.js';
import { getArena, getProfile, searchPlayers } from './api.js';
import { ravenNames, snapshotFromArena } from './snapshot.js';
import { MAX_PLAYERS, REFRESH_COOLDOWN, emptyState, isFull, latestDay, markFailed, nextRefreshAllowedAt, parseQuery, playerFromProfile, recordDay } from './state.js';

const STATE_KEY = 'state';
// Players read at the same time (each is two requests; the tracker is a small service).
const CONCURRENCY = 3;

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

/** What the page gets: every player with the latest snapshot, the change since a day and a week ago, and the 30-day trend. */
export function listOf(state, now = new Date()) {
    const players = Object.values(state.players).map((player) => {
        const latest = latestDay(player);
        const metrics = metricsOf(latest?.snap ?? null);
        const before = (days) => {
            const entry = dayAtLeast(player.days, latest, days);
            return entry ? changeOf(metrics, metricsOf(entry.snap)) : null;
        };
        return {
            uid: player.uid,
            name: player.name,
            tag: player.tag,
            avatar_url: player.avatar_url,
            sid: player.sid,
            isMe: player.uid === state.meUid,
            failed_at: player.failed_at,
            latest: latest ? { day: latest.day, at: latest.at, snap: latest.snap } : null,
            change1: before(1),
            change7: before(7),
            trend: series(player.days),
        };
    });
    return {
        meUid: state.meUid,
        names: state.names,
        maxPlayers: MAX_PLAYERS,
        players,
        refreshedAt: state.refreshedAt,
        nextRefreshAllowedAt: nextRefreshAllowedAt(state.lastAttemptAt, now),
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

/** The profile row of the player named `name` on `server` in a search answer, or null (names are unique per server). */
function exactMatch(body, name, server) {
    const rows = Array.isArray(body?.results) ? body.results : [];
    const wanted = name.toLowerCase();
    return rows.find((row) => String(row.nick ?? row.nick_name ?? '').toLowerCase() === wanted && Number(row.sid ?? row.kid) === server) ?? null;
}

/** Puts an arena answer into a player's record (a failed or empty one marks the player failed and keeps the history). */
function withArena(player, arena, now) {
    const snap = arena?.ok ? snapshotFromArena(arena.body) : null;
    if (!snap) return markFailed(player, now);
    return recordDay(player, snap, arena.body.fetched_at, now);
}

/**
 * Reads every player's arena and profile and writes what came of it. A failed read keeps the player's history (and sets
 * `failed_at`). Returns `{ ok: false, error }` when nothing could be tried, else `{ ok: true, read, failed }`.
 */
export async function refreshAll(env, now = new Date()) {
    const before = await loadState(env);
    const server = Number(env.SERVER);
    const meName = String(env.ME ?? '').trim();
    let meUid = before.meUid;
    if (meName && (!meUid || before.meName !== meName)) {
        const found = exactMatch((await searchPlayers(meName)).body, meName, server);
        if (found) meUid = String(found.uid ?? found.player_id);
        else console.warn(`own player ${meName} not found on server ${server}`);
    }
    const uids = [...new Set([...Object.keys(before.players), ...(meUid ? [meUid] : [])])];
    if (!uids.length) return { ok: false, error: 'no_players' };

    const reads = new Map(); // uid > { arena, profile }
    for (let i = 0; i < uids.length; i += CONCURRENCY) {
        const batch = uids.slice(i, i + CONCURRENCY);
        const results = await Promise.all(batch.map((uid) => Promise.all([getArena(uid), getProfile(uid)])));
        results.forEach(([arena, profile], j) => reads.set(batch[j], { arena, profile }));
    }

    // Merge into the state as it is now: an addition or a removal during the run stays.
    const state = await loadState(env);
    let read = 0;
    let failed = 0;
    for (const [uid, { arena, profile }] of reads) {
        let player = state.players[uid];
        if (!player && uid === meUid && profile.ok) player = playerFromProfile(profile.body, null, now);
        if (!player) continue;
        if (profile.ok) player = playerFromProfile(profile.body, player, now);
        player = withArena(player, arena, now);
        player.failed_at ? failed++ : read++;
        if (!player.failed_at) state.names = ravenNames(arena.body) ?? state.names;
        else console.warn(`arena of ${player.name ?? uid} (${uid}) failed: ${arena.status || 'no answer'}`);
        state.players[uid] = player;
    }
    if (meUid && state.players[meUid]) {
        state.meUid = meUid;
        state.meName = meName;
    }
    state.lastAttemptAt = now.toISOString();
    if (read > 0) state.refreshedAt = now.toISOString();
    await saveState(env, state);
    console.log(`refreshed ${read} of ${uids.length} players · ${failed} failed`);
    return { ok: true, read, failed };
}

/** Adds the player the page's text names (an id, or a name on `SERVER`) and reads their arena. */
async function addPlayer(request, env, now) {
    const body = await request.json().catch(() => null);
    const query = parseQuery(body?.query);
    if (!query) return fail('bad_query', 400);
    const before = await loadState(env);
    if (isFull(before)) return fail('full', 400);
    if (query.uid && before.players[query.uid]) return fail('exists', 409);

    let profile;
    if (query.uid) {
        const result = await getProfile(query.uid);
        if (!result.ok) return fail(result.status === 404 ? 'not_found' : 'lookup_failed', result.status === 404 ? 404 : 502);
        profile = result.body;
    } else {
        const result = await searchPlayers(query.name);
        if (!result.ok) return fail('lookup_failed', 502);
        profile = exactMatch(result.body, query.name, Number(env.SERVER));
        if (!profile) return fail('not_found', 404);
    }
    const uid = String(profile.uid ?? profile.player_id);
    if (before.players[uid]) return fail('exists', 409);
    const arena = await getArena(uid);

    const state = await loadState(env);
    if (state.players[uid]) return fail('exists', 409);
    if (isFull(state)) return fail('full', 400);
    state.players[uid] = withArena(playerFromProfile(profile, null, now), arena, now);
    if (!state.players[uid].failed_at) state.names = ravenNames(arena.body) ?? state.names;
    await saveState(env, state);
    return json(listOf(state, now));
}

async function handleApi(request, env, now) {
    const { pathname } = new URL(request.url);
    const method = request.method;
    if (method === 'GET' && pathname === '/api/list') return json(listOf(await loadState(env), now));
    if (method === 'POST' && pathname === '/api/players') return addPlayer(request, env, now);
    if (method === 'POST' && pathname === '/api/refresh') {
        const state = await loadState(env);
        if (state.lastAttemptAt && now.getTime() - new Date(state.lastAttemptAt).getTime() < REFRESH_COOLDOWN) {
            return json({ ...listOf(state, now), error: 'cooldown' }, 429);
        }
        const result = await refreshAll(env, now);
        if (!result.ok) return fail(result.error, 400);
        return json(listOf(await loadState(env), now));
    }
    const target = pathname.match(/^\/api\/players\/(\d+)$/);
    if (target && method === 'DELETE') {
        const state = await loadState(env);
        if (!state.players[target[1]]) return fail('unknown_player', 404);
        if (target[1] === state.meUid) return fail('cannot_remove_me', 400);
        delete state.players[target[1]];
        await saveState(env, state);
        return json(listOf(state, now));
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
