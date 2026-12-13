/**
 * Arena Compare: the player's own arena teams and Raven against chosen players, shown by `public/arena/`.
 *
 * The daily refresh (`refreshAll`, 40 minutes after the game's reset) is paused since 2026-12-13, so cron.js doesn't call it:
 * the tracker's website routes answer a Cloudflare challenge (403). When it runs it reads every listed player's arena teams
 * (`/api/players/{uid}/arena`) and profile from the tracker website, keeps one snapshot per game day for 30 days
 * (state.js, snapshot.js) and keeps the own player (`ME`, by name on `SERVER`, then by id) in the list. Adding a player
 * reads them right away; there is no manual refresh. The comparison itself is `public/arena/compare.js`, which the page
 * runs too. No tracker key is needed (the website's routes have none, and no quota), but every arena read is a live lookup
 * at the tracker, so a run asks once per player and the list is capped (`MAX_PLAYERS`) to stay under a Worker's 50
 * outgoing requests (two reads per player).
 *
 * Stored as one document per player (`documents`, 'arena_players' / uid: 30 days of all of them in one would pass D1's
 * row limit) and 'arena' / 'meta'. The reads are made first and merged into the state as it is at the end, so a player
 * added or removed meanwhile isn't lost. Every route below `/api/arena` needs the admin password, reading the list too:
 * it is the user's own teams against others.
 */
import { changeOf, dayAtLeast, metricsOf, series } from '../../../public/arena/compare.js';
import { ADMIN } from '../../auth.js';
import { deleteStatement, getTexts, putStatement } from '../../db.js';
import { fail, json } from '../../http.js';
import { askSite } from '../../tracker/index.js';
import { ravenNames, snapshotFromArena } from './snapshot.js';
import { MAX_PLAYERS, emptyState, isFull, latestDay, markFailed, parseQuery, playerFromProfile, recordDay } from './state.js';

/** How old an answer read before is still used (ms). */
const MAX_AGE = 60 * 60_000;

const arenaPath = (uid) => `/api/players/${encodeURIComponent(uid)}/arena`;
const profilePath = (uid) => `/api/players/${encodeURIComponent(uid)}`;
const searchPath = (name) => `/api/search?q=${encodeURIComponent(name)}`;

export async function loadState(env) {
    const state = emptyState();
    for (const row of await getTexts(env.DB, 'arena', 'arena_players')) {
        if (row.tool === 'arena') Object.assign(state, JSON.parse(row.json));
        else state.players[row.id] = JSON.parse(row.json);
    }
    return state;
}

/** Writes the meta document and the `uids`' players, and deletes `removed`, in one batch. */
async function saveState(env, { players, ...meta }, uids, removed = []) {
    await env.DB.batch([
        putStatement(env.DB, 'arena', 'meta', meta),
        ...uids.map((uid) => putStatement(env.DB, 'arena_players', uid, players[uid])),
        ...removed.map((uid) => deleteStatement(env.DB, 'arena_players', uid)),
    ]);
}

/** What the page gets: every player with the latest snapshot, the change since a day and a week ago, and the 30-day trend. */
export function listOf(state) {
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
    return { meUid: state.meUid, names: state.names, maxPlayers: MAX_PLAYERS, players, refreshedAt: state.refreshedAt };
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
        const [search] = await askSite(env, [searchPath(meName)]);
        const found = exactMatch(search.body, meName, server);
        if (found) meUid = String(found.uid ?? found.player_id);
        else console.warn(`own player ${meName} not found on server ${server}`);
    }
    const uids = [...new Set([...Object.keys(before.players), ...(meUid ? [meUid] : [])])];
    if (!uids.length) return { ok: false, error: 'no_players' };

    const answers = await askSite(env, uids.flatMap((uid) => [arenaPath(uid), profilePath(uid)]), { maxAge: MAX_AGE, now });

    // Merge into the state as it is now: an addition or a removal during the run stays.
    const state = await loadState(env);
    const written = [];
    let read = 0;
    let failed = 0;
    uids.forEach((uid, i) => {
        const [arena, profile] = [answers[i * 2], answers[i * 2 + 1]];
        let player = state.players[uid];
        if (!player && uid === meUid && profile.ok) player = playerFromProfile(profile.body, null, now);
        if (!player) return;
        if (profile.ok) player = playerFromProfile(profile.body, player, now);
        player = withArena(player, arena, now);
        player.failed_at ? failed++ : read++;
        if (!player.failed_at) state.names = ravenNames(arena.body) ?? state.names;
        else console.warn(`arena of ${player.name ?? uid} (${uid}) failed: ${arena.status || 'no answer'}`);
        state.players[uid] = player;
        written.push(uid);
    });
    if (meUid && state.players[meUid]) {
        state.meUid = meUid;
        state.meName = meName;
    }
    if (read > 0) state.refreshedAt = now.toISOString();
    await saveState(env, state, written);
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
        const [result] = await askSite(env, [profilePath(query.uid)], { maxAge: MAX_AGE, now });
        if (!result.ok) return result.status === 404 ? fail('not_found', 404) : fail('lookup_failed', 502, { upstream: result.status });
        profile = result.body;
    } else {
        const [result] = await askSite(env, [searchPath(query.name)]);
        if (!result.ok) return fail('lookup_failed', 502, { upstream: result.status });
        profile = exactMatch(result.body, query.name, Number(env.SERVER));
        if (!profile) return fail('not_found', 404);
    }
    const uid = String(profile.uid ?? profile.player_id);
    if (before.players[uid]) return fail('exists', 409);
    const [arena] = await askSite(env, [arenaPath(uid)], { maxAge: MAX_AGE, now });

    const state = await loadState(env);
    if (state.players[uid]) return fail('exists', 409);
    if (isFull(state)) return fail('full', 400);
    state.players[uid] = withArena(playerFromProfile(profile, null, now), arena, now);
    if (!state.players[uid].failed_at) state.names = ravenNames(arena.body) ?? state.names;
    await saveState(env, state, [uid]);
    return json(listOf(state));
}

export const levelFor = () => ADMIN;

/** `/api/arena/<path>`. */
export async function handle(request, env, path, now = new Date()) {
    const method = request.method;
    if (method === 'GET' && path === '/list') return json(listOf(await loadState(env)));
    if (method === 'POST' && path === '/players') return addPlayer(request, env, now);
    const target = path.match(/^\/players\/(\d+)$/);
    if (target && method === 'DELETE') {
        const state = await loadState(env);
        if (!state.players[target[1]]) return fail('unknown_player', 404);
        if (target[1] === state.meUid) return fail('cannot_remove_me', 400);
        delete state.players[target[1]];
        await saveState(env, state, [], [target[1]]);
        return json(listOf(state));
    }
    return fail('not_found', 404);
}
