/**
 * Pumpkin Caravan Finder: a Cloudflare Worker that serves a page (`public/`, static assets; only `/api/*` runs this
 * Worker) where you enter a server number and get the Pumpkin Caravans (the top tier) that nobody has plundered yet and
 * that are still on the way, soonest to arrive first, with their owner, route and arrival time.
 *
 * The data is the tracker's map of the server (`GET /api/map?kid=`, see api.js and caravans.js). A browser can't read it
 * (no CORS headers), so the Worker fetches it, keeps only what the page shows (`findCaravans`) and answers
 * `GET /api/caravans?kid=<server>`. The same map has a second view, `GET /api/foreigners?kid=` (the players on it who are from
 * another server, foreigners.js), which the visitors page shows for our own server (`SERVER` in wrangler.toml, handed to the pages by `GET /api/config`). `GET /api/update?kid=` answers the status of the server's map update (a job running or
 * waiting, the cooldown), read from the tracker: the page shows it and links to the site's own "Update Map" button. This
 * Worker never starts an update (the tracker refuses that from anywhere but its own site; see api.js). Nothing is stored and
 * no API key is used.
 *
 * There is no password: nothing here is private, and the address is public (the landing page links to it). So that the Worker
 * is no free way to hammer the tracker's site, every answer goes through Cloudflare's cache: the caravans of a server are
 * reused for `CACHE_SECONDS`, the status of its update for `STATUS_CACHE_SECONDS`, and `nocache=1` (the page's look right after a
 * map update) only asks the tracker again when the cached answer is at least `REFRESH_MIN_AGE_MS` old.
 */
import { getMap, getUpdateStatus } from './api.js';
import { CACHE_SECONDS, REFRESH_MIN_AGE_MS, findCaravans, parseKid } from './caravans.js';
import { findForeigners } from './foreigners.js';
import { STATUS_CACHE_SECONDS, normalizeUpdate } from './update.js';

function json(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
}

const fail = (error, status) => json({ error }, status);

/** `GET /api/config`: what the pages need from wrangler.toml: `{ homeServer }`, our own server (`SERVER`), the one the visitors page is about. */
function handleConfig(env) {
    const homeServer = parseKid(env.SERVER);
    return homeServer === null ? fail('not_configured', 500) : json({ homeServer });
}

// The cache's key for the answer of a kind (caravans, foreigners, update) for a server: a request that is never sent, only used as a name.
const cacheKey = (kind, kid) => new Request(`https://caravan-finder.invalid/${kind}/${kid}`);

/** The answer kept for a kind and server, or undefined (there is no cache in Node's test runs). */
async function recall(kind, kid) {
    const cache = globalThis.caches?.default;
    const hit = cache ? await cache.match(cacheKey(kind, kid)) : undefined;
    return hit ? hit.json() : undefined;
}

/** Keeps an answer for `seconds`. */
async function remember(kind, kid, answer, seconds) {
    const cache = globalThis.caches?.default;
    if (!cache) return;
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${seconds}` };
    await cache.put(cacheKey(kind, kid), new Response(JSON.stringify(answer), { headers }));
}

// The views of a server's map: how each is built from the tracker's map, and how a look at it is logged.
const VIEWS = {
    caravans: { build: findCaravans, log: (found) => `${found.caravans.length} caravans of ${found.total} on the map` },
    foreigners: { build: findForeigners, log: (found) => `${found.players.length} players from another server of ${found.total}` },
};

/**
 * `GET /api/caravans?kid=` and `GET /api/foreigners?kid=`: the finder's answer for one server in that view, from the cache while it
 * is less than a minute old. With `nocache=1` the tracker is asked again, and the new answer replaces the cached one, unless the
 * cached answer is less than `REFRESH_MIN_AGE_MS` old (then it is the answer: nobody can make the Worker ask the tracker more
 * often than that).
 */
async function handleView(kind, request, now) {
    const { build, log } = VIEWS[kind];
    const params = new URL(request.url).searchParams;
    const kid = parseKid(params.get('kid'));
    if (kid === null) return fail('bad_kid', 400);

    const cached = await recall(kind, kid);
    if (cached && (params.get('nocache') !== '1' || now.getTime() - cached.fetchedAt < REFRESH_MIN_AGE_MS)) return json(cached);

    const result = await getMap(kid);
    if (!result.ok) {
        console.warn(`map of server ${kid} failed: ${result.status || 'no response'}${result.error ? ` (${result.error})` : ''}`);
        return fail('upstream_failed', 502);
    }
    const found = build(result.body, now.getTime());
    if (!found) {
        console.error(`map of server ${kid} has an unknown format: no escorts / cities lists`);
        return fail('upstream_changed', 502);
    }
    if (!found.known) return fail('unknown_server', 404);

    const answer = { ...found, fetchedAt: now.getTime() };
    await remember(kind, kid, answer, CACHE_SECONDS);
    console.log(`server ${kid}: ${log(found)}`);
    return json(answer);
}

/** `GET /api/update?kid=`: the status of the server's map update, as the page needs it (see update.js), kept for a few seconds. */
async function handleUpdate(request) {
    const kid = parseKid(new URL(request.url).searchParams.get('kid'));
    if (kid === null) return fail('bad_kid', 400);

    const cached = await recall('update', kid);
    if (cached) return json(cached);

    const result = await getUpdateStatus(kid);
    if (!result.ok) {
        console.warn(`update status of server ${kid} failed: ${result.status || 'no response'}${result.error ? ` (${result.error})` : ''}`);
        return fail('upstream_failed', 502);
    }
    const update = normalizeUpdate(result.body);
    if (!update) {
        console.error(`update status of server ${kid} has an unknown format`);
        return fail('upstream_changed', 502);
    }
    const answer = { kid, ...update };
    await remember('update', kid, answer, STATUS_CACHE_SECONDS);
    return json(answer);
}

export default {
    async fetch(request, env) {
        const { pathname } = new URL(request.url);
        if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
        if (request.method === 'GET' && pathname === '/api/config') return handleConfig(env);
        if (request.method === 'GET' && pathname === '/api/caravans') return handleView('caravans', request, new Date());
        if (request.method === 'GET' && pathname === '/api/foreigners') return handleView('foreigners', request, new Date());
        if (request.method === 'GET' && pathname === '/api/update') return handleUpdate(request);
        return fail('not_found', 404);
    },
};
