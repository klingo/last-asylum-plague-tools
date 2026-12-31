/**
 * The one read of a map that every page built on it shares (`handleView` / `readView`): Pumpkin Caravans and Visitors and the Alliance Duel Raid (`../caravans/index.js`), Thief Hunt (`../thieves/`),
 * the Territory Plan (`../territory/`) and Player Watch's cron (`../playerwatch/`) ask for their view of a server's map. Our own server is the player's
 * own profile's kingdom, else `SERVER`, handed to the pages by `/api/config`.
 *
 * The maps come from the tracker's key API (`GET /v1/map/<server>?layers=...`, a Pro key: only keys of `MAP_KEYS` that have not answered `pro_required` today are used, as for the scans, and a read that gets that answer takes its key out for the day; one request of the key each time,
 * a few MB for the cities), of which only the filtered answer is kept: the raw map would cost more CPU to store than a free
 * Worker has. Our own server is read in one request for everything its pages show (`HOME_VIEW`: the visitors, the thieves and the territories,
 * every layer: no `layers` parameter), so Visitors, Thief Hunt, the Territory Plan and Player Watch are always the same map; a bubble server is read for its caravans (`LIST_VIEW`) and a raid server for its cities (`raidView`), both in `../caravans/index.js`. The pages are public, so they must
 * not decide what the key is spent on:
 *  - only the offered servers (`public/caravans/servers.js`) are looked at, anything else is `server_not_offered` before a cache or
 *    the tracker is touched; nothing is asked of the tracker for a request that can be answered from what is kept;
 *  - a view is kept until a newer map can exist by the map's own clock (`viewDueAt`: its scan plus ten minutes), and ends early when a scan
 *    of the server was seen to finish (`doneAt`);
 *  - of several looks at once one reads the map (a lease, let go when the view is kept; after a failed read it runs out by itself, so the
 *    tracker is not asked over and over), the others get the kept view, marked `stale`;
 *  - looks and scans have a daily budget of their own (usage.js); used up, the kept view is shown, marked `stale`.
 */
import { putDoc } from '../../db.js';
import { fail, json } from '../../http.js';
import { KEEP_MS, claimLease, readCache, releaseLease, writeCache } from '../../tracker/cache.js';
import { errorCodeOf } from '../../tracker/client.js';
import { latKeysOf, utcDay, watchKeyIndex } from '../../tracker/keys.js';
import { askApi } from '../../tracker/index.js';
import { usableKeys } from './auto.js';
import { homeKeyReserved, lacksPro, withNotPro } from './keys.js';
import { viewDueAt } from './map.js';
import { findForeigners } from '../caravans/foreigners.js';
import { findWatched } from '../playerwatch/detect.js';
import { watchedUids } from '../playerwatch/list.js';
import { recordChanges } from '../territory/changes.js';
import { findTerritories } from '../territory/territory.js';
import { findThieves } from '../thieves/thieves.js';
import { API_REUSE_MS, emptyState, scanMapPath, scanMissing, settle } from './update.js';
import { callsLeft, countCall, readMapDocs } from './usage.js';

/** How long one run holds the right to read a view's map (ms). */
const VIEW_LEASE_MS = 30_000;

// What a read of a map is, a `group` of views: `layers` it asks for (a comma list; null asks for none, so the tracker answers with all of them), `builds` (view name > how the view is built from the tracker's map; all are kept from the one read; a build
// gets the map, the time and the group's `context`, if it has one, which is read only when the map is), `afterRead` (an optional hook, `(env, built)`, run once the views are kept: the home map's records the territories' changes) and `log` (how a look at each is logged). Our own
// server's map is read once, with every layer, for the visitors, the thieves, the territories and Player Watch's players and gatherings (`HOME_VIEW`: a new page of the home server adds its build here, never a read of its own:
// the home key's one read is what all of them share); the caravans' and the raid's groups for the other servers are in `../caravans/index.js`.
export const HOME_VIEW = {
    group: 'home',
    layers: null, // all of them: cities, resources, thieves, caravans, mechs and royal_city (the paid plan has the CPU for it; Player Watch needs `cities` and `resources`, the pages the rest)
    builds: { foreigners: findForeigners, thieves: findThieves, territory: findTerritories, playerwatch: findWatched },
    context: watchedUids, // the uids Player Watch follows: the view of them is built from the same read
    afterRead: (env, built) => recordChanges(env, built.territory),
    log: {
        foreigners: (found) => `${found.players.length} players from another server of ${found.total}`,
        thieves: (found) => `${found.thieves.length} thieves of ${found.total} on the map`,
        territory: (found) => `${found.tiles.length} territories of ${found.total} rows, Royal City ${found.royal ? `held by ${found.royal.tag || 'nobody'}` : 'not in the map'}`,
        playerwatch: (found) => `${found.players.length} watched players of ${found.total}`,
    },
};

/** Every view a map is kept as: any `view:<name>:<kid>` tells about the kingdom's last scan. */
export const VIEW_NAMES = ['list', 'foreigners', 'thieves', 'territory', 'playerwatch', 'raid'];

export const stateKey = (kid) => `view:update:${kid}`;

const warn = (what, kid, result) =>
    console.warn(`${what} of server ${kid} failed: ${result?.status || 'no response'}${result?.error ? ` (${result.error})` : ''}`);

/** The answer for a call of the tracker that gave no usable result (`null`: no key had a request left, nothing was sent). */
export function trackerFailure(what, kid, result) {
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
 * Server `kid` in one view of its map (the caravans', visitors', raid, thieves' and territories' pages) as the `Response` of its route: `readView` below
 * where the caller wants the view itself.
 */
export async function handleView(name, group, kid, env, now, options) {
    const { body, failure } = await readView(name, group, kid, env, now, options);
    return failure ?? json(body);
}

/**
 * Server `kid` in one view of its map: `{ body }`, or `{ failure }` with the answer to give (a `Response`). `group` is `HOME_VIEW`, the caravans' `LIST_VIEW` or a `raidView`, `name` the view asked for
 * (kept as `view:<name>:<kid>`; a group's other views are kept by the same read). The order of a look: a kept view that is young enough and newer
 * than the last scan seen to finish is answered; else, unless the day's budget is used up or another run is reading, the map is read (one request
 * of the key) and the filtered views kept; a failure, the budget or a busy lease answer the last kept view (up to a day old), `stale` saying why, if there is one.
 */
export async function readView(name, group, kid, env, now, { watch = false } = {}) {
    const key = `view:${name}:${kid}`;
    const found = await readCache(env.DB, [key, stateKey(kid)], KEEP_MS, now);
    const kept = found.get(key);
    const state = await settledState(env, found, kid, now);
    const nowMs = now.getTime();
    const young = kept && nowMs < viewDueAt(kept.body, kept.fetchedAt);
    // a scan that was seen to finish and is not in the kept map yet (the tracker reuses its answers for a while): asked again, not faster than that
    const pending = kept && scanMissing(state, kept.body.scanAt, nowMs);
    if (young && !(state.doneAt !== null && state.doneAt > kept.fetchedAt) && !(pending && nowMs - kept.fetchedAt >= API_REUSE_MS)) {
        return { body: pending ? { ...aged(kept, now), stale: 'pending' } : aged(kept, now) };
    }

    /** The kept view, marked why it is old. */
    const stale = (reason) => ({ body: { ...aged(kept, now), stale: reason } });
    const { usage, slots: storedSlots } = await readMapDocs(env, now);
    if (callsLeft(env, usage) <= 0) return kept ? stale('budget') : { failure: fail('map_budget_used', 503) };
    const lease = `lease:view:${group.group}:${kid}`;
    if (!(await claimLease(env.DB, lease, VIEW_LEASE_MS, now))) return kept ? stale('busy') : { failure: fail('map_busy', 503) };
    await countCall(env, usage, name, kid, now);

    // a scan that was seen to finish and is not in the kept map yet is read from the address its job gave (`map_url`), else from the usual one
    const scanPath = pending || (state.job?.status === 'done' && state.doneAt !== null && kept && state.doneAt > kept.fetchedAt) ? scanMapPath(state.job?.mapUrl, group.layers) : null;
    if (scanPath) console.log(`server ${kid}: the map after the scan is read from the job's map_url: ${scanPath}`);
    // a map is a Pro read: only the keys that have not answered `pro_required` today (the scans' list), unless none is left (then any, so that the failure says why)
    // the home server's map is read with Player Watch's own key, if it has one, and nothing else (whoever asks: the cron, or a page); every other map with the pool's keys
    const own = watch || (group === HOME_VIEW && homeKeyReserved(env, storedSlots, now)) ? watchKeyIndex(env) : null;
    const proKeys = own === null ? usableKeys(latKeysOf(env).length, env.MAP_KEYS, storedSlots?.notPro, utcDay(now)) : [own];
    const [result] = await askApi(env, [scanPath ?? (group.layers ? `/v1/map/${kid}?layers=${group.layers}` : `/v1/map/${kid}`)], { fresh: false, keep: false, only: proKeys.length ? proKeys : undefined, now });
    if (lacksPro(result)) await putDoc(env.DB, 'map', 'slots', { nextAt: {}, ...storedSlots, notPro: withNotPro(storedSlots?.notPro, result.keyIndex, now) });
    let failure;
    if (result?.ok) {
        const context = group.context ? await group.context(env) : undefined;
        const built = Object.fromEntries(Object.entries(group.builds).map(([view, build]) => [view, build(result.body, nowMs, context)]));
        if (built[name]) {
            const views = Object.entries(built).filter(([, body]) => body);
            await writeCache(env.DB, views.map(([view, body]) => [`view:${view}:${kid}`, body]), now);
            if (group.afterRead) await Promise.resolve(group.afterRead(env, built)).catch((error) => console.error(`server ${kid}: ${group.group} afterRead failed: ${error?.message ?? error}`)); // a failed record must not fail the read
            await releaseLease(env.DB, lease); // done: a scan that ends soon after must not find the map "being read"
            for (const [view, body] of views) console.log(`server ${kid}: ${group.log[view](body)}, scanned ${body.scanAt == null ? '?' : Math.round((body.serverMs - body.scanAt) / 1000)} s before it was read`);
            return { body: { ...built[name], readAgoSec: 0, ...(scanMissing(state, built[name].scanAt, nowMs) ? { stale: 'pending' } : {}) } };
        }
        console.error(`map of server ${kid} has an unknown format for the ${name} view`);
        failure = fail('upstream_changed', 502);
    } else {
        failure = trackerFailure('map', kid, result);
    }
    return kept && failure.status !== 404 ? stale('failed') : { failure }; // an unknown server is not a failure to cover up
}

/**
 * A view of server `kid` for a caller that has no use for a fresh read of its own (Player Watch's cron): the kept view, unless a scan was seen to finish that it
 * doesn't have yet, which `handleView` then reads (its budget, lease and failure rules apply). The body of the view, or null where none is kept and none could be read.
 */
export async function viewAfterScan(name, group, kid, env, now) {
    const key = `view:${name}:${kid}`;
    const found = await readCache(env.DB, [key, stateKey(kid)], KEEP_MS, now);
    const kept = found.get(key);
    const state = found.get(stateKey(kid))?.body ?? emptyState();
    if (kept && !(state.doneAt !== null && state.doneAt > kept.fetchedAt) && !scanMissing(state, kept.body.scanAt, now.getTime())) return kept.body;
    const { body } = await readView(name, group, kid, env, now, { watch: true });
    return body ?? kept?.body ?? null;
}
