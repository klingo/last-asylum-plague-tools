/**
 * Plunder Watch: a watchlist of plunder targets, shown by `public/plunder/`.
 *
 * After Saturday's big fight players get relocated, so a good target found earlier is hard to find again. The list is one
 * document (`documents`, 'plunder' / 'state'); every target's profile is read from the key API once a day (cron, 30
 * minutes after the game's reset) or when the page asks (a manual refresh, at most one every 5 minutes). The player's own
 * base (`ME`, by name, then by id) is read the same way, and the list is sorted by distance from it. The tracker has no
 * resource data: the Grain / Herb / Timber share of a target is what the user typed in when adding it (only the share is
 * kept, read-only afterwards).
 *
 * Every route below `/api/plunder` needs the admin password, reading the list too (it is where the targets are, and what
 * they hold). A refresh costs targets + 1 requests of the key pool; a request that found no key left isn't sent.
 * The profiles are fetched first and merged into the state as it is at the end, so a target added or removed meanwhile
 * isn't lost.
 */
import { ADMIN } from '../../auth.js';
import { getDoc, putDoc } from '../../db.js';
import { fail, json } from '../../http.js';
import { askApi } from '../../tracker/index.js';
import { keysOf } from '../../tracker/keys.js';
import {
    MAX_TARGETS,
    REFRESH_COOLDOWN,
    entryFromProfile,
    nextRefreshAllowedAt,
    parseQuery,
    ratioFromAmounts,
    sortTargets,
} from './watchlist.js';

/** How old a profile another tool read the daily run still takes (ms). */
const DAILY_MAX_AGE = 60 * 60_000;

const emptyState = () => ({ me: null, meName: null, targets: {}, refreshedAt: null, lastAttemptAt: null });

const loadState = async (env) => ({ ...emptyState(), ...(await getDoc(env.DB, 'plunder', 'state')) });

const saveState = (env, state) => putDoc(env.DB, 'plunder', 'state', state);

const byName = (server, name) => `/v1/players/${server}/${encodeURIComponent(name)}`;
const byUid = (uid) => `/v1/players/${encodeURIComponent(uid)}`;

/** What the tracker answered to a failed read, as text for the log and the admin page: its JSON, or what came back that wasn't JSON (a proxy's page, a network error). */
const answerText = (result) => (result.body !== null ? JSON.stringify(result.body) : (result.error ?? '')).slice(0, 300);

/** What the page gets: the player's base, the targets by distance, when they were refreshed and when a refresh may be asked again. */
function listOf(state) {
    return {
        me: state.me,
        targets: sortTargets(state.targets, state.me),
        refreshedAt: state.refreshedAt,
        nextRefreshAllowedAt: nextRefreshAllowedAt(state.lastAttemptAt),
    };
}

/**
 * Reads the base and every target and writes what came of it. A failed profile keeps its old entry (and gets
 * `failed_at`); one that wasn't sent (no key left) stays as it was. `maxAge`: how old a cached profile still counts.
 * Returns `{ ok: false, error }` when nothing could be tried, else `{ ok: true, stopped, read, failed, failures }` (`stopped`: 401 /
 * 429 when the keys were rejected or ran out, else null; the targets read and failed; `failures`: for each failed target its
 * `uid`, `nick`, the answer's `status` and `answer` text, which the cron keeps in its run record).
 */
export async function refreshAll(env, now = new Date(), maxAge = DAILY_MAX_AGE) {
    if (!keysOf(env).length) {
        console.error('no LAT_API_KEYS set: nothing can be refreshed');
        return { ok: false, error: 'no_key' };
    }
    const before = await loadState(env);
    const meName = String(env.ME ?? '').trim();
    const uids = Object.keys(before.targets);
    const lookUpName = !before.me || before.meName !== meName;
    const minePath = meName ? (lookUpName ? byName(Number(env.SERVER), meName) : byUid(before.me.uid)) : null;
    const paths = [...(minePath ? [minePath] : []), ...uids.map(byUid)];
    const answers = await askApi(env, paths, { maxAge, now });

    const refused = answers.find((result) => result?.status === 401 || result?.status === 429);
    const stopped = refused?.status ?? (answers.includes(null) ? 429 : null);
    const mine = minePath ? answers.shift() : null;
    const profiles = new Map(); // uid > profile
    const failed = new Set(); // uids whose read failed
    const failures = []; // what the tracker answered to each: the admin page shows them
    if (mine && !mine.ok) console.warn(`own base lookup failed: ${mine.status || 'no response'} ${answerText(mine)}`);
    answers.forEach((result, i) => {
        if (!result) return;
        if (result.ok) return profiles.set(uids[i], result.body);
        failed.add(uids[i]);
        const nick = before.targets[uids[i]].nick ?? null;
        failures.push({ uid: uids[i], nick, status: result.status, answer: answerText(result) });
        console.warn(`profile ${nick ?? uids[i]} (${uids[i]}) failed: ${result.status || 'no response'} ${answerText(result)}`);
    });

    // Merge into the state as it is now: an addition or a removal during the run stays.
    const state = await loadState(env);
    let moved = 0;
    for (const [uid, profile] of profiles) {
        if (!state.targets[uid]) continue;
        const entry = entryFromProfile(profile, state.targets[uid], now);
        if (entry.moved?.at === now.toISOString()) moved++;
        state.targets[uid] = entry;
    }
    for (const uid of failed) if (state.targets[uid]) state.targets[uid].failed_at = now.toISOString();
    if (mine?.ok) {
        state.me = entryFromProfile(mine.body, state.meName === meName ? state.me : null, now);
        state.meName = meName;
    }
    state.lastAttemptAt = now.toISOString();
    if (profiles.size > 0 || mine?.ok) state.refreshedAt = now.toISOString();
    await saveState(env, state);

    console.log(
        [`refreshed ${profiles.size} of ${uids.length} targets`, `${failed.size} failed`, `${moved} moved`, stopped ? `stopped (${stopped})` : null]
            .filter(Boolean)
            .join(' · '),
    );
    return { ok: true, stopped, read: profiles.size, failed: failed.size, failures };
}

/**
 * Adds the player the page's text names (an id or a name). `amounts` (optional: `{ grain, herb, timber }`, what the player
 * holds of each resource) is turned into a share and only that is kept; checked before any request is spent.
 */
async function addTarget(request, env, now) {
    const body = await request.json().catch(() => null);
    const query = parseQuery(body?.query);
    if (!query) return fail('bad_query', 400);
    const ratio = body.amounts === undefined || body.amounts === null ? null : ratioFromAmounts(body.amounts);
    if (body.amounts !== undefined && body.amounts !== null && !ratio) return fail('bad_amounts', 400);
    if (!keysOf(env).length) return fail('no_key', 500);
    const before = await loadState(env);
    if (Object.keys(before.targets).length >= MAX_TARGETS) return fail('full', 400);
    if (query.uid && before.targets[query.uid]) return fail('exists', 409);

    const path = query.uid ? byUid(query.uid) : byName(Number(env.SERVER), query.name);
    const [result] = await askApi(env, [path], { maxAge: REFRESH_COOLDOWN, now });
    if (!result) return fail('keys_used_up', 502); // no key had a request left: nothing was sent
    if (!result.ok) {
        if (result.status === 404) return fail('not_found', 404);
        const reason = { 401: 'tracker_rejected', 429: 'tracker_limit' }[result.status] ?? 'lookup_failed';
        return fail(reason, 502, { upstream: result.status });
    }
    const uid = String(result.body.uid ?? result.body.player_id);
    const state = await loadState(env);
    if (state.targets[uid]) return fail('exists', 409);
    if (Object.keys(state.targets).length >= MAX_TARGETS) return fail('full', 400);
    state.targets[uid] = { ...entryFromProfile(result.body, null, now), ratio };
    await saveState(env, state);
    return json(listOf(state));
}

async function refresh(env, now) {
    const state = await loadState(env);
    if (state.lastAttemptAt && now.getTime() - new Date(state.lastAttemptAt).getTime() < REFRESH_COOLDOWN) {
        return json({ ...listOf(state), error: 'cooldown' }, 429);
    }
    // the button is for where the targets are now: nothing older than the cooldown is taken from the cache
    const result = await refreshAll(env, now, REFRESH_COOLDOWN);
    if (!result.ok) return fail(result.error, 500);
    return json({ ...listOf(await loadState(env)), stopped: result.stopped });
}

export const levelFor = () => ADMIN;

/** `/api/plunder/<path>`. */
export async function handle(request, env, path, now = new Date()) {
    const method = request.method;
    if (method === 'GET' && path === '/list') return json(listOf(await loadState(env)));
    if (method === 'POST' && path === '/targets') return addTarget(request, env, now);
    if (method === 'POST' && path === '/refresh') return refresh(env, now);
    const target = path.match(/^\/targets\/(\d+)$/);
    if (target && method === 'DELETE') {
        const state = await loadState(env);
        if (!state.targets[target[1]]) return fail('unknown_target', 404);
        delete state.targets[target[1]];
        await saveState(env, state);
        return json(listOf(state));
    }
    return fail('not_found', 404);
}
