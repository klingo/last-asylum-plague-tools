/**
 * The maps of the tracker (`GET /api/map/update?kid=`, the scan of a server's map followed, update.js, and started by `POST` of the same, the action password, or by the Worker itself, below)
 * and the one read of a map that every page built on it shares (`handleView`): Pumpkin Caravans and Visitors and the Alliance Duel Raid (`../caravans/index.js`), Thief Hunt (`../thieves/`),
 * the Territory Plan (`../territory/`) and Player Watch's cron (`../playerwatch/`) ask `handleView` for their view of a server's map. Our own server is the player's
 * own profile's kingdom, else `SERVER`, handed to the pages by `/api/config`.
 *
 * The maps come from the tracker's key API (`GET /v1/map/<server>?layers=...`, a Pro key: only keys of `MAP_KEYS` that have not answered `pro_required` today are used, as for the scans, and a read that gets that answer takes its key out for the day; one request of the key each time,
 * a few MB for the cities), of which only the filtered answer is kept: the raw map would cost more CPU to store than a free
 * Worker has. Our own server is read in one request for everything its pages show (`HOME_VIEW`: the visitors, the thieves and the territories,
 * `layers=cities,thieves,mechs,royal_city`), so Visitors, Thief Hunt and the Territory Plan are always the same map; a bubble server is read for its caravans (`LIST_VIEW`) and a raid server for its cities (`raidView`), both in `../caravans/index.js`. The pages are public, so they must
 * not decide what the key is spent on:
 *  - only the offered servers (`public/caravans/servers.js`) are looked at, anything else is `server_not_offered` before a cache or
 *    the tracker is touched; nothing is asked of the tracker for a request that can be answered from what is kept;
 *  - a view is kept until a newer map can exist by the map's own clock (`viewDueAt`: its scan plus ten minutes), and ends early when a scan
 *    of the server was seen to finish (`doneAt`);
 *  - of several looks at once one reads the map (a lease, let go when the view is kept; after a failed read it runs out by itself, so the
 *    tracker is not asked over and over), the others get the kept view, marked `stale`;
 *  - looks and scans have a daily budget of their own (usage.js); used up, the kept view is shown, marked `stale`.
 *
 * Scans: while somebody has a map page open its poll of `GET /update` marks the server as watched (auto.js), and that same request starts the
 * next scan when one is due: the kingdom's 10 minutes are over, a key's 10 minutes (the slots) are over, the budget has room. Nothing is scanned while nobody
 * watches (except for the cron, the one standing watcher: unless the admin page switched it off, `scanForWatch` scans the home server about every 10 minutes whether a page is open or not, and counts it as watched), and a request starts no more than that, so don't add a way around it. Where Player Watch has a key
 * of its own (`homeKeyReserved`) that key scans the home server and nothing else, and the other keys scan every server but home: a caravan page's poll neither starts a home scan nor waits behind one. While the cron can scan home (it is switched on, and its key, if it has its own,
 * answered no `pro_required` today: `cronScans`) the pages of the home server only follow, as with `auto=0`: they read the map when it is due and scan nothing; with the cron switched off, or without a key for it, they scan as every page does (the pool's keys if the own key has no Pro). A poll with `auto=0` (the Territory Plan, which leaves the scans to Player Watch's cron and the button) follows the job
 * but neither counts as watching nor starts a scan; for the home server it is answered `manual: false` while the cron can scan it (`cronScans`: it is switched on and
 * a key of the cron may scan), with the countdown to that scan, so the page can wait for the new map whoever the visitor is. Only a poll with the action password counts as watching and may start a scan
 * (a public visitor's poll is answered with `auto: false`, and the page then polls no more and shows only the link to the tracker's own site, unless it is a page with `auto=0` that waits for the cron). The button (`POST /update`, the action password) starts the same
 * scan a little early, never against the kingdom's wait or the key's slot. Anybody's poll follows the job (`GET /v1/map/jobs/<id>` is free) and moves
 * the stored state on.
 */
import { ACTION, PUBLIC, levelOfRequest } from '../../auth.js';
import { baseOf, homeServerOf } from '../../base.js';
import { putDoc } from '../../db.js';
import { fail, json } from '../../http.js';
import { KEEP_MS, claimLease, readCache, readClocks, releaseLease, writeCache } from '../../tracker/cache.js';
import { errorCodeOf } from '../../tracker/client.js';
import { keysOf, latKeysOf, utcDay, watchKeyIndex } from '../../tracker/keys.js';
import { askApi, sendApi } from '../../tracker/index.js';
import { offered } from '../../../public/caravans/servers.js';
import { ARM_MS, WATCH_MS, WATCH_WRITE_MS, firstSlot, kingdomLeftMs, lastScanOf, pickScan, planFor, usableKeys } from './auto.js';
import { parseKid, viewDueAt } from './map.js';
import { findForeigners } from '../caravans/foreigners.js';
import { findWatched } from '../playerwatch/detect.js';
import { watchedUids } from '../playerwatch/list.js';
import { recordChanges } from '../territory/changes.js';
import { findTerritories } from '../territory/territory.js';
import { findThieves } from '../thieves/thieves.js';
import { API_REUSE_MS, afterJob, afterStart, emptyState, isActive, keyWait, pollDelayMs, publicState, scanMapPath, scanMissing, settle } from './update.js';
import { callsLeft, countCall, readMapDocs } from './usage.js';

/** How long one run holds the right to read a view's map, and one the right to start a scan (ms). */
const VIEW_LEASE_MS = 30_000;
const SCAN_LEASE_MS = 15_000;
/** After a scan could not be started (the tracker failed), the server is left alone this long. */
const FAILED_RETRY_MS = 60_000;

// What a read of a map is, a `group` of views: `layers` it asks for, `builds` (view name > how the view is built from the tracker's map; all are kept from the one read; a build
// gets the map, the time and the group's `context`, if it has one, which is read only when the map is), `afterRead` (an optional hook, `(env, built)`, run once the views are kept: the home map's records the territories' changes) and `log` (how a look at each is logged). Our own
// server's map is read once for the visitors, the thieves, the territories and Player Watch's players (`HOME_VIEW`: a new page of the home server adds its layer and its build here, never a read of its own:
// the home key's one read is what all of them share); the caravans' and the raid's groups for the other servers are in `../caravans/index.js`.
export const HOME_VIEW = {
    group: 'home',
    layers: 'cities,thieves,mechs,royal_city',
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
const VIEW_NAMES = ['list', 'foreigners', 'thieves', 'territory', 'playerwatch', 'raid'];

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
    const [result] = await askApi(env, [scanPath ?? `/v1/map/${kid}?layers=${group.layers}`], { fresh: false, keep: false, only: proKeys.length ? proKeys : undefined, now });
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

// ---- scans ------------------------------------------------------------------------------------------------------


/** The key's answer says it has no Pro membership (a 403 `pro_required`; any other 403 is not held against the key). */
const lacksPro = (result) => result?.status === 403 && errorCodeOf(result.body) === 'pro_required';

/** `notPro` (the keys that answered `pro_required` today) with key `index` added. */
const withNotPro = (notPro, index, now) => ({ day: utcDay(now), keys: [...new Set([...(notPro?.day === utcDay(now) ? notPro.keys : []), index])] });

/**
 * What decides the scans, read for the servers somebody watches (and `kid`, which is the one asking): per server whether it is watched, a scan of
 * it is going, when its kingdom may be scanned and when it was last (auto.js), and the key slot that is first free. `watching` is the stored
 * presence (`kid` is marked as seen now); `standing` says that the cron scans the home server, which watches it whether a page is open or not. `only` is the
 * keys that may scan (null: the pool's). Where Player Watch has a key of its own (`homeKeyReserved`) the two don't mix: the own key (`only`) scans the home server
 * and nothing else, the pool's keys every other server and never home.
 */
async function overview(env, kid, home, watching, slots, usage, standing, now, only = null) {
    const nowMs = now.getTime();
    let watched = Object.keys(watching).map(Number).filter((other) => nowMs - watching[other] < WATCH_MS && offered('update', other, home, nowMs));
    if (standing && home !== null && !watched.includes(home)) watched.push(home);
    if (homeKeyReserved(env, slots, now)) watched = watched.filter((other) => (other === home) === (only !== null));
    const kids = [...new Set([...watched, kid])];
    // the scan states whole, the views only by their clock: nothing here needs a view's rows, and a view of the home server is a few hundred KB of JSON
    const [found, clocks] = await Promise.all([
        readCache(env.DB, kids.map(stateKey), KEEP_MS, now),
        readClocks(env.DB, kids.flatMap((other) => VIEW_NAMES.map((name) => `view:${name}:${other}`)), KEEP_MS, now),
    ]);
    const viewsOf = (other) => VIEW_NAMES.flatMap((name) => clocks.get(`view:${name}:${other}`) ?? []);
    const servers = {};
    for (const other of kids) {
        const state = settle(found.get(stateKey(other))?.body ?? emptyState(), nowMs);
        const views = viewsOf(other);
        const left = kingdomLeftMs(views, nowMs);
        const problemUntil = state.problem?.until ?? 0;
        servers[other] = {
            watched: watched.includes(other),
            busy: isActive(state),
            readyAt: Math.max(state.nextAt ?? 0, problemUntil, left > 0 ? nowMs + left : 0),
            lastScan: lastScanOf(views),
        };
    }
    const keys = only ?? usableKeys(latKeysOf(env).length, env.MAP_KEYS, slots.notPro, utcDay(now));
    const slot = callsLeft(env, usage) > 0 ? firstSlot(keys, slots.nextAt) : null;
    return { servers, keys, slot, found, viewsOf };
}

/**
 * Starts a scan of server `kid` with the key of `slot` (the caller has checked the budget, the kingdom's wait and the slot, and holds the scan lease), and
 * keeps what came of it: the server's state, the key's next slot, a key without Pro taken out for the day. `{ state, slots }`, or `{ failure }` with the answer
 * for a request that wants one (the server is left alone for `FAILED_RETRY_MS` then).
 */
async function startScan(env, kid, { state, slots, slot, usage, now }) {
    const nowMs = now.getTime();
    await countCall(env, usage, 'scan', kid, now);
    const result = await sendApi(env, 'POST', `/v1/map/${kid}/update`, { now, only: slot.key });
    const next = result && afterStart(result.status, result.body, nowMs, state);
    const nextSlots = { ...slots, nextAt: { ...slots.nextAt } };
    if (lacksPro(result)) {
        nextSlots.notPro = withNotPro(nextSlots.notPro, result.keyIndex, now);
    }
    const wait = result ? keyWait(result.status, result.body, nowMs) : null;
    if (wait !== null) nextSlots.nextAt[result.keyIndex] = wait;
    if (!next) {
        const retry = { ...state, nextAt: Math.max(state.nextAt ?? 0, nowMs + FAILED_RETRY_MS) };
        await Promise.all([writeCache(env.DB, [[stateKey(kid), retry]], now), putDoc(env.DB, 'map', 'slots', nextSlots)]);
        return { failure: result?.ok ? fail('upstream_changed', 502) : trackerFailure('update', kid, result) };
    }
    await Promise.all([writeCache(env.DB, [[stateKey(kid), next]], now), putDoc(env.DB, 'map', 'slots', nextSlots)]);
    const fresh = result.body?.fresh === true ? `, fresh: the tracker allows the next scan in ${result.body.next_update_after_sec ?? '?'} s` : '';
    console.log(`scan of server ${kid} started with key ${slot.key}, job ${next.job?.id ?? 'none'} (${result.status}${fresh})`);
    return { state: next, slots: nextSlots };
}

/**
 * What a look at the scans does once `overview` has been read, for a poll of a page and for Player Watch's cron alike: follows the job of server `kid` (anybody's
 * request may, once the tracker's pause between looks has passed) and, with `canScan`, starts the scan `pickScan` says is due, of any watched server (under the
 * scan lease). `looked` is what `overview` returned (its `servers` are updated in place); returns the new `{ state, slots, slot }`.
 */
async function stepScans(env, kid, home, { looked, state, slots, usage, canScan, now }) {
    const nowMs = now.getTime();
    const { servers, keys, found } = looked;
    let { slot } = looked;
    if (isActive(state) && (await claimLease(env.DB, `lease:job:${kid}`, pollDelayMs(state.job), now))) {
        const result = await sendApi(env, 'GET', `/v1/map/jobs/${state.job.id}`, { counted: false, now });
        if (result) state = afterJob(state, result.status, result.body, nowMs);
        if (state.job?.status === 'done') console.log(`scan job ${state.job.id} of server ${kid} is done, map_url: ${state.job.mapUrl ?? 'none'}`); // what the tracker calls it, for the next one who reads the logs
        servers[kid].busy = isActive(state);
    }
    const pick = slot && canScan ? pickScan({ servers, home, slotAt: slot.at, nowMs }) : null;
    if (pick !== null && (await claimLease(env.DB, 'lease:scan', SCAN_LEASE_MS, now))) {
        const target = pick === kid ? state : settle(found.get(stateKey(pick))?.body ?? emptyState(), nowMs);
        const started = await startScan(env, pick, { state: target, slots, slot, usage, now });
        if (started.state) {
            if (pick === kid) state = started.state;
            slots = started.slots;
            servers[pick].busy = true;
            slot = firstSlot(keys, slots.nextAt);
        }
        await releaseLease(env.DB, 'lease:scan');
    }
    return { state, slots, slot };
}

/** Whether Player Watch's own key (`PLAYERWATCH_API_KEY`) answered `pro_required` today (`slots`: the stored slots document, if any). */
const watchKeyOut = (env, slots, now) => {
    const own = watchKeyIndex(env);
    return own !== null && slots?.notPro?.day === utcDay(now) && slots.notPro.keys.includes(own);
};

/**
 * Whether the home server has a key of its own that is to be used: Player Watch's (`PLAYERWATCH_API_KEY`) when it isn't one of `LAT_API_KEYS` too (then it stays shared, and
 * so does the home server's scan) and hasn't answered `pro_required` today (then the pool's keys scan home, as they would without it). Such a key scans the home server only,
 * whoever asks (the cron, a home page's poll, the button), and the pool's keys never do.
 */
const homeKeyReserved = (env, slots, now) => {
    const own = watchKeyIndex(env);
    return own !== null && own >= latKeysOf(env).length && !watchKeyOut(env, slots, now);
};

/**
 * The keys that scan the home server, as `overview` takes them: Player Watch's own key (`PLAYERWATCH_API_KEY`), unless that answered `pro_required` today (none then), the others' keys
 * are left alone; null where it has no key of its own (the pool's usable keys scan then).
 */
function cronKeys(env, slots, now) {
    const own = watchKeyIndex(env);
    if (own === null) return null;
    return watchKeyOut(env, slots, now) ? [] : [own];
}

/**
 * The scans Player Watch's cron makes (`../playerwatch/index.js`): the home server's job is followed and its next scan started when one is due, by the rules of a page's poll
 * (the kingdom's 10 minutes, the keys' slots, the day's map budget, the leases), with the home server watched whether a page is open or not. A scan it started
 * is followed for up to `waitMs` (the cron's run waits for the 20 to 40 seconds the tracker needs, so the map can be read at once).
 */
export async function scanForWatch(env, home, now, { waitMs = 0, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
    const { usage, slots: storedSlots, scansOn } = await readMapDocs(env, now);
    if (!scansOn) return; // switched off on the admin page: the pages of the home server scan it themselves
    const nowMs = now.getTime();
    const slots = { nextAt: {}, notPro: null, ...storedSlots };
    const looked = await overview(env, home, home, {}, slots, usage, true, now, cronKeys(env, slots, now));
    const stored = looked.found.get(stateKey(home))?.body ?? emptyState();
    let { state } = await stepScans(env, home, home, { looked, state: settle(stored, nowMs), slots, usage, canScan: true, now });
    // a scan takes 20 to 40 seconds: followed in this run (waiting costs no CPU, and job polls are free) so its map is read at once, not at some later run
    const began = Date.now();
    while (isActive(state) && Date.now() - began < waitMs) {
        await sleep(Math.max(pollDelayMs(state.job), 2000));
        ({ state } = await stepScans(env, home, home, { looked, state, slots, usage, canScan: false, now: new Date(nowMs + Date.now() - began) }));
    }
    if (state !== stored) await writeCache(env.DB, [[stateKey(home), state]], now);
}

/**
 * `GET /update`: marks the server as watched, follows its job (anybody's request may, once the tracker's pause between looks has passed) and, when a
 * scan is due for any watched server, starts it (`pickScan`); answers the state with what the countdown shows. Both, the watching and the start, are only for a request
 * with the action password (or above): for anybody else `auto` is false, nothing is marked and no scan starts. `POST /update` (the action password): starts a
 * scan of this server unless one is going, the kingdom's 10 minutes or the keys' slots are not over, or the day's budget is used up.
 */
async function handleUpdate(request, env, kid, home, now) {
    const nowMs = now.getTime();
    const { usage, slots: storedSlots, watch: storedWatch, armed: storedArmed, scansOn: switchedOn } = await readMapDocs(env, now);
    const standing = switchedOn && keysOf(env).length > 0; // the cron scans the home server (it is switched on and there is a key)
    let slots = { nextAt: {}, notPro: null, ...storedSlots };
    const get = request.method === 'GET';
    const viewer = !get || (await levelOfRequest(request, env)) >= ACTION; // only the action password's polls make the Worker scan (the POST has its own check)
    const watching = { ...storedWatch };
    const armed = { ...storedArmed };
    // Our own server is watched by every poll. A caravan or raid server only by the polls of a page that asks for it (`auto=1`) after somebody started a scan of it by hand
    // (the button arms it, and the page then polls with `auto=1`, which keeps it armed): a page that has just opened it, or changed to it, is manual.
    const wantsAuto = new URL(request.url).searchParams.get('auto') === '1';
    // A page that leaves the scans to the cron and the button (the Territory Plan, `auto=0`) follows the scan but neither marks the server as watched nor starts a scan itself.
    // So does every page of the home server while the cron scans it (Player Watch is on and a key of the cron's may): they scan only where the cron doesn't (Player Watch off, or its own key without Pro).
    const cronScans = standing && cronKeys(env, slots, now)?.length !== 0;
    const following = get && (new URL(request.url).searchParams.get('auto') === '0' || (kid === home && cronScans));
    // For the home server the cron's scans are the ones it waits for: its countdown is the cron's key's, and it is manual only where the cron can't scan (Player Watch off, or no key of its own that may)
    const forCron = following && kid === home && standing;
    const automatic = viewer && !following && (kid === home || !get || (wantsAuto && nowMs - (armed[kid] ?? 0) < ARM_MS));
    if (automatic && (!get || nowMs - (watching[kid] ?? 0) >= WATCH_WRITE_MS)) {
        watching[kid] = nowMs;
        for (const other of Object.keys(watching)) if (nowMs - watching[other] >= WATCH_MS * 10) delete watching[other];
        await putDoc(env.DB, 'map', 'watch', watching);
        if (kid !== home) {
            armed[kid] = nowMs;
            for (const other of Object.keys(armed)) if (nowMs - armed[other] >= ARM_MS) delete armed[other];
            await putDoc(env.DB, 'map', 'armed', armed);
        }
    }
    if (automatic) watching[kid] = nowMs; // the server asked about is watched in what follows
    // the home server's polls (and its button) scan with the home key where there is one reserved; the pool's keys scan the other servers
    const looked = await overview(env, kid, home, watching, slots, usage, standing, now, forCron || (kid === home && homeKeyReserved(env, slots, now)) ? cronKeys(env, slots, now) : null);
    const { servers, keys, found } = looked;
    let { slot } = looked;
    const stored = found.get(stateKey(kid))?.body ?? emptyState();
    let state = settle(stored, nowMs);
    const save = async () => {
        if (state !== stored) await writeCache(env.DB, [[stateKey(kid), state]], now);
    };
    const answer = () => {
        const plan = planFor({ kid, servers, home, slot, keys: keys.length, nowMs, manual: !automatic && !(forCron && keys.length > 0) });
        return json({ ...publicState(kid, state, nowMs, callsLeft(env, usage) <= 0, plan), auto: viewer });
    };

    if (get) {
        ({ state, slots, slot } = await stepScans(env, kid, home, { looked, state, slots, usage, canScan: viewer && !following, now }));
        await save();
        return answer();
    }

    if (isActive(state) || (state.nextAt !== null && nowMs < state.nextAt)) {
        await save();
        return answer();
    }
    const left = kingdomLeftMs(looked.viewsOf(kid), nowMs);
    if (left > 0) {
        state = { ...state, nextAt: nowMs + left }; // scanned a short while ago, by somebody: no request to be told so
        servers[kid].readyAt = state.nextAt;
        await save();
        return answer();
    }
    if (callsLeft(env, usage) <= 0) return fail('map_budget_used', 503);
    if (!slot) return fail(keys.length ? 'keys_used_up' : 'pro_required', 502);
    if (slot.at > nowMs) {
        await save();
        return answer(); // no key may start a scan yet: the countdown says when
    }
    if (!(await claimLease(env.DB, 'lease:scan', SCAN_LEASE_MS, now))) return answer(); // somebody is asking right now
    const started = await startScan(env, kid, { state, slots, slot, usage, now });
    await releaseLease(env.DB, 'lease:scan');
    if (started.failure) return started.failure;
    state = started.state;
    slots = started.slots;
    servers[kid].busy = true;
    slot = firstSlot(keys, slots.nextAt);
    return answer();
}

/** Starting a scan by the button is the action password's (and so are the automatic scans, see `handleUpdate`); following one is public. */
export const levelFor = (method, path) => (method === 'POST' && path === '/update' ? ACTION : PUBLIC);

/** `/api/map/<path>`: `/update`, GET (follow) and POST (start). */
export async function handle(request, env, path, now = new Date()) {
    if (path !== '/update' || (request.method !== 'GET' && request.method !== 'POST')) return fail('not_found', 404);
    const kid = parseKid(new URL(request.url).searchParams.get('kid'));
    const home = homeServerOf(await baseOf(env), env);
    if (kid === null || !offered('update', kid, home, now.getTime())) return fail('server_not_offered', 400);
    return handleUpdate(request, env, kid, home, now);
}
