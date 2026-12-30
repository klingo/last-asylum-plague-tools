/**
 * The scans of the tracker's maps: `GET /api/map/update?kid=` follows the scan of a server's map (update.js) and `POST` of the same (the action password) or the Worker itself starts it.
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
import { ACTION, levelOfRequest } from '../../auth.js';
import { putDoc } from '../../db.js';
import { fail, json } from '../../http.js';
import { KEEP_MS, claimLease, readCache, readClocks, releaseLease, writeCache } from '../../tracker/cache.js';
import { keysOf, latKeysOf, utcDay } from '../../tracker/keys.js';
import { sendApi } from '../../tracker/index.js';
import { offered } from '../../../public/caravans/servers.js';
import { ARM_MS, WATCH_MS, WATCH_WRITE_MS, firstSlot, kingdomLeftMs, lastScanOf, pickScan, planFor, usableKeys } from './auto.js';
import { cronKeys, homeKeyReserved, lacksPro, withNotPro } from './keys.js';
import { afterJob, afterStart, emptyState, isActive, keyWait, pollDelayMs, publicState, settle } from './update.js';
import { callsLeft, countCall, readMapDocs } from './usage.js';
import { VIEW_NAMES, stateKey, trackerFailure } from './view.js';

/** How long one run holds the right to start a scan (ms). */
const SCAN_LEASE_MS = 15_000;
/** After a scan could not be started (the tracker failed), the server is left alone this long. */
const FAILED_RETRY_MS = 60_000;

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
export async function handleUpdate(request, env, kid, home, now) {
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
