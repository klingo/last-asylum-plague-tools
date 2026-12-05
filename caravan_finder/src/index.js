/**
 * Pumpkin Caravan Finder: a Cloudflare Worker that serves a page (`public/`, static assets; only `/api/*` runs this
 * Worker) where you enter a server number and get the top-quality caravans that nobody has plundered yet and that are still
 * on the way, soonest to arrive first, with their owner, route and arrival time.
 *
 * The data is the tracker's map of the server (`GET /api/map?kid=`, see api.js and caravans.js). A browser can't read it
 * (no CORS headers), so the Worker fetches it, keeps only what the page shows (`findCaravans`) and answers
 * `GET /api/caravans?kid=<server>`. The answer of a server is reused for `CACHE_SECONDS` (Cloudflare's cache), so the
 * tracker's site is asked at most once a minute per server whatever the page does (`nocache=1` skips the reuse, once, for the
 * look right after a map update). `GET /api/update?kid=` answers the status of the server's map update (a job running or
 * waiting, the cooldown), read from the tracker: the page shows it and links to the site's own "Update Map" button. This
 * Worker never starts an update (the tracker refuses that from anywhere but its own site; see api.js). Nothing is stored and
 * no API key is used.
 *
 * Every `/api/*` route needs `Authorization: Bearer <ACCESS_TOKEN>` (a secret; without one set, nothing is allowed): the
 * Worker would otherwise pass anyone's requests on to the tracker's site.
 */
import { getMap, getUpdateStatus } from './api.js';
import { CACHE_SECONDS, findCaravans, parseKid } from './caravans.js';
import { normalizeUpdate } from './update.js';

function json(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
}

const fail = (error, status) => json({ error }, status);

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

// The cache's key for a server: a request that is never sent, only used as a name.
const cacheKey = (kid) => new Request(`https://caravan-finder.invalid/caravans/${kid}`);

/**
 * `GET /api/caravans?kid=`: the finder's answer for one server (from the cache when it is less than a minute old; with
 * `nocache=1` the tracker is asked anyway, and the new answer replaces the cached one).
 */
async function handleCaravans(request, now) {
    const params = new URL(request.url).searchParams;
    const kid = parseKid(params.get('kid'));
    if (kid === null) return fail('bad_kid', 400);

    const cache = globalThis.caches?.default; // not in Node's test runs
    const hit = cache && params.get('nocache') !== '1' ? await cache.match(cacheKey(kid)) : undefined;
    if (hit) return json(await hit.json());

    const result = await getMap(kid);
    if (!result.ok) {
        console.warn(`map of server ${kid} failed: ${result.status || 'no response'}${result.error ? ` (${result.error})` : ''}`);
        return fail('upstream_failed', 502);
    }
    const found = findCaravans(result.body, now.getTime());
    if (!found) {
        console.error(`map of server ${kid} has an unknown format: no escorts / cities lists`);
        return fail('upstream_changed', 502);
    }
    if (!found.known) return fail('unknown_server', 404);

    if (cache) {
        const headers = { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${CACHE_SECONDS}` };
        await cache.put(cacheKey(kid), new Response(JSON.stringify(found), { headers }));
    }
    console.log(`server ${kid}: ${found.caravans.length} caravans of ${found.total} on the map`);
    return json(found);
}

/** `GET /api/update?kid=`: the status of the server's map update, as the page needs it (see update.js). */
async function handleUpdate(request) {
    const kid = parseKid(new URL(request.url).searchParams.get('kid'));
    if (kid === null) return fail('bad_kid', 400);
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
    return json({ kid, ...update });
}

export default {
    async fetch(request, env) {
        const { pathname } = new URL(request.url);
        if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
        if (!(await authorized(request, env))) return fail('unauthorized', 401);
        if (request.method === 'GET' && pathname === '/api/ping') return json({ ok: true }); // the login's check of the token
        if (request.method === 'GET' && pathname === '/api/caravans') return handleCaravans(request, new Date());
        if (request.method === 'GET' && pathname === '/api/update') return handleUpdate(request);
        return fail('not_found', 404);
    },
};
