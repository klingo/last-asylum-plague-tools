/**
 * Pumpkin Caravans and Visitors, shown by `public/caravans/`: for a server number, the Pumpkin Caravans (the
 * top tier) nobody has plundered yet and that are still on the way (`GET /api/caravans/list?kid=`), and the players on a
 * server's map who are from another server (`GET /api/caravans/foreigners?kid=`, the visitors page, about our own server:
 * the player's own profile's kingdom, else `SERVER`, handed to the pages by `/api/config`). `GET /api/caravans/update?kid=` answers the status of the server's map
 * update, read from the tracker: the page shows it and links to the site's own "Update Map" button. This Worker never
 * starts an update (the tracker refuses that from anywhere but its own site).
 *
 * Both views come from the tracker website's map (`GET /api/map?kid=`: about 1 MB, no key, undocumented), of which only
 * the filtered answer is kept: the raw map would cost more CPU to store than a free Worker has.
 *
 * There is no password: nothing here is private. So that the Worker is no free way to hammer the tracker's site, every
 * answer goes through the cache: a server's view is reused for `CACHE_SECONDS`, the status of its update for
 * `STATUS_CACHE_SECONDS`, and `nocache=1` (the page's look right after a map update) only asks the tracker again when the
 * kept answer is at least `REFRESH_MIN_AGE_MS` old. Don't add a way around these.
 */
import { PUBLIC } from '../../auth.js';
import { fail, json } from '../../http.js';
import { readCache, writeCache } from '../../tracker/cache.js';
import { SITE, get } from '../../tracker/client.js';
import { CACHE_SECONDS, REFRESH_MIN_AGE_MS, findCaravans, parseKid } from './caravans.js';
import { findForeigners } from './foreigners.js';
import { STATUS_CACHE_SECONDS, normalizeUpdate } from './update.js';

// The status's `token` is not a credential: the website makes up a random one per browser; one text of our own does.
const UPDATE_TOKEN = 't_caravanfinder';

const warn = (what, kid, result) =>
    console.warn(`${what} of server ${kid} failed: ${result.status || 'no response'}${result.error ? ` (${result.error})` : ''}`);

// The views of a server's map: how each is built from the tracker's map, and how a look at it is logged.
const VIEWS = {
    list: { build: findCaravans, log: (found) => `${found.caravans.length} caravans of ${found.total} on the map` },
    foreigners: { build: findForeigners, log: (found) => `${found.players.length} players from another server of ${found.total}` },
};

/** The kept answer of a key, if it is newer than `maxAge`. */
const kept = async (env, key, maxAge, now) => (await readCache(env.DB, [key], maxAge, now)).get(key)?.body;

/**
 * Server `kid` in one view of its map, from the cache while it is fresh enough (also the thieves' page: `src/tools/thieves/`).
 * `view` is `{ build, log }` as in `VIEWS`, `name` the key it is kept under; the request's `nocache=1` is the look after a map update.
 */
export async function handleView(name, view, kid, request, env, now) {
    const { build, log } = view;
    const params = new URL(request.url).searchParams;

    const key = `view:${name}:${kid}`;
    const cached = await kept(env, key, params.get('nocache') === '1' ? REFRESH_MIN_AGE_MS : CACHE_SECONDS * 1000, now);
    if (cached) return json(cached);

    const result = await get(`${SITE}/api/map?kid=${kid}`);
    if (!result.ok) {
        warn('map', kid, result);
        return fail('upstream_failed', 502, { upstream: result.status });
    }
    const found = build(result.body, now.getTime());
    if (!found) {
        console.error(`map of server ${kid} has an unknown format for the ${name} view`);
        return fail('upstream_changed', 502);
    }
    if (!found.known) return fail('unknown_server', 404);

    const answer = { ...found, fetchedAt: now.getTime() };
    await writeCache(env.DB, [[key, answer]], now);
    console.log(`server ${kid}: ${log(found)}`);
    return json(answer);
}

/** The status of the server's map update, as the page needs it (see update.js), kept for a few seconds. */
async function handleUpdate(request, env, now) {
    const kid = parseKid(new URL(request.url).searchParams.get('kid'));
    if (kid === null) return fail('bad_kid', 400);

    const key = `view:update:${kid}`;
    const cached = await kept(env, key, STATUS_CACHE_SECONDS * 1000, now);
    if (cached) return json(cached);

    const result = await get(`${SITE}/api/map/update/status?kid=${kid}&token=${UPDATE_TOKEN}`);
    if (!result.ok) {
        warn('update status', kid, result);
        return fail('upstream_failed', 502, { upstream: result.status });
    }
    const update = normalizeUpdate(result.body);
    if (!update) {
        console.error(`update status of server ${kid} has an unknown format`);
        return fail('upstream_changed', 502);
    }
    const answer = { kid, ...update };
    await writeCache(env.DB, [[key, answer]], now);
    return json(answer);
}

export const levelFor = () => PUBLIC;

/** `/api/caravans/<path>`. */
export async function handle(request, env, path, now = new Date()) {
    if (request.method !== 'GET') return fail('not_found', 404);
    if (path === '/list' || path === '/foreigners') {
        const kid = parseKid(new URL(request.url).searchParams.get('kid'));
        if (kid === null) return fail('bad_kid', 400);
        const name = path.slice(1);
        return handleView(name, VIEWS[name], kid, request, env, now);
    }
    if (path === '/update') return handleUpdate(request, env, now);
    return fail('not_found', 404);
}
