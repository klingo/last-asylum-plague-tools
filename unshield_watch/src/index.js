/**
 * Unshield Watch: a Cloudflare Worker whose cron (every 5 minutes) watches players of the Last Asylum Tracker API and
 * posts to a Discord webhook when one of them goes from shielded to unshielded, with the coordinates.
 *
 * Watched: every member of the `ALLIANCES` (tags, rosters read once a UTC day) and the `PLAYERS` (names) of `SERVER`.
 * The shield state (`shielding`, undocumented) is only on a player's profile, one request each, so the day's request
 * budget (`DAILY_BUDGET` of the key's 1000) is spread over the day and the players are checked in rotation (see
 * watch.js). The first sighting of a player is only stored, an alert needs a shielded > unshielded change.
 *
 * Caveat: the tracker learns shields from its own scan of the game map. Its `map_updated_at` was hours old even on a
 * live lookup, so an alert can come that much after the shield dropped; every alert shows the data's age.
 *
 * Secrets (`wrangler secret put`): `LAT_API_KEY`, `DISCORD_WEBHOOK_URL`. State: one KV entry (`STATE`, key `state`),
 * read and written once per tick. A webhook that fails keeps the alerts' players as shielded, so they alert again.
 */
import { getAlliance, getPlayer, getPlayerByName, postWebhook } from './api.js';
import {
    batchSize,
    configSignature,
    dayOf,
    detectChanges,
    formatAlerts,
    freshState,
    nextBatch,
    nextMidnight,
    readConfig,
    watchedUids,
} from './watch.js';

const STATE_KEY = 'state';
// Profiles fetched at the same time (the API is a small service, don't hit it with 40 at once).
const CONCURRENCY = 5;
// How long a failed lookup that may be temporary (502, 503, timeout) waits before the next try.
const RETRY_AFTER = 30 * 60_000;

/** The state from KV, started anew for a new UTC day (budget, rosters) or a changed watch list (lookups). */
function loadState(saved, config, now) {
    const day = dayOf(now);
    const signature = configSignature(config);
    if (!saved) return { ...freshState(day), signature };
    const sameDay = saved.day === day;
    const budget = sameDay ? { used: saved.used, remaining: saved.remaining } : { used: 0, remaining: null };
    // A changed watch list looks everything up again, but today's requests are spent either way.
    if (saved.signature !== signature) return { ...freshState(day, saved.players), ...budget, signature };
    if (!sameDay) return { ...saved, ...budget, day, rosters: {}, failed: {} };
    return saved;
}

/** Whether a failed lookup still waits (a missing or shared name: until tomorrow, other errors: 30 minutes). */
function backingOff(state, key, now) {
    return (state.failed[key] ?? 0) > now.getTime();
}

function markFailed(state, key, result, now) {
    const permanent = result.status === 404 || result.status === 409;
    state.failed[key] = permanent ? nextMidnight(now) : now.getTime() + RETRY_AFTER;
    console.warn(`lookup ${key} failed: ${result.status}`);
}

export async function runTick(env, now = new Date()) {
    const config = readConfig(env);
    const state = loadState(await env.STATE.get(STATE_KEY, 'json'), config, now);
    const apiKey = env.LAT_API_KEY;
    const day = dayOf(now);
    // The requests this tick may still make; counted before the call so parallel calls can't overdraw it.
    let allowed = batchSize({ budget: config.dailyBudget, used: state.used, remaining: state.remaining, now });
    let rejected = false;
    const alerts = [];
    const observed = {};

    async function call(lookup) {
        allowed -= 1;
        state.used += 1;
        const result = await lookup();
        if (result.remaining !== null) state.remaining = result.remaining;
        if (result.status === 401) rejected = true;
        if (result.status === 429) state.remaining = 0;
        return result;
    }

    /** Takes a profile in: stores what it says about the shield and notes an alert. */
    function observe(profile) {
        const uid = String(profile.uid ?? profile.player_id);
        const { entry, alert } = detectChanges(state.players[uid], profile);
        if (!entry) return;
        observed[uid] = entry;
        if (alert) alerts.push({ uid, entry });
    }

    // 1. The rosters, once a day.
    for (const tag of config.alliances) {
        const key = `alliance:${tag}`;
        if (allowed <= 0 || rejected || state.rosters[tag] === day || backingOff(state, key, now)) continue;
        const result = await call(() => getAlliance(apiKey, config.server, tag));
        if (!result.ok || !Array.isArray(result.body.members)) {
            markFailed(state, key, result, now);
            continue;
        }
        state.alliances[tag] = result.body.members.map((member) => String(member.uid));
        state.rosters[tag] = day;
    }

    // 2. The names not looked up yet (their profile is a sighting too).
    for (const name of config.players) {
        const key = `name:${name}`;
        if (allowed <= 0 || rejected || state.nameToUid[name] || backingOff(state, key, now)) continue;
        const result = await call(() => getPlayerByName(apiKey, config.server, name, config.fresh));
        if (!result.ok) {
            markFailed(state, key, result, now);
            continue;
        }
        state.nameToUid[name] = String(result.body.uid ?? result.body.player_id);
        observe(result.body);
    }

    // 3. The profiles of the next players in the rotation.
    const uids = watchedUids(state);
    const { batch, cursor } = nextBatch(uids, state.cursor, rejected ? 0 : Math.max(0, allowed));
    state.cursor = cursor;
    for (let i = 0; i < batch.length; i += CONCURRENCY) {
        const results = await Promise.all(
            batch.slice(i, i + CONCURRENCY).map((uid) => call(() => getPlayer(apiKey, uid, config.fresh))),
        );
        results.forEach((result, j) => {
            if (result.ok) observe(result.body);
            else console.warn(`profile ${batch[i + j]} failed: ${result.status}`);
        });
    }

    // 4. The alerts. A webhook that fails keeps those players as they were, so the change is seen again.
    let posted = true;
    const messages = formatAlerts(
        alerts.map((alert) => alert.entry),
        now,
    );
    for (const message of messages) posted = (await postWebhook(env.DISCORD_WEBHOOK_URL, message)) && posted;
    if (!posted) {
        for (const { uid } of alerts) delete observed[uid];
        console.error('the Discord webhook failed, the alerts stay pending');
    }
    Object.assign(state.players, observed);

    // A rejected key is the one failure that never fixes itself: say it, once a day.
    if (rejected && state.warnedDay !== day) {
        state.warnedDay = day;
        await postWebhook(env.DISCORD_WEBHOOK_URL, '⚠️ Unshield Watch: the tracker rejected the API key (401).');
    }

    // Players no longer watched (left the alliance, removed from the list) are forgotten once every lookup is done.
    const complete =
        config.alliances.every((tag) => state.rosters[tag] === day || backingOff(state, `alliance:${tag}`, now)) &&
        config.players.every((name) => state.nameToUid[name] || backingOff(state, `name:${name}`, now));
    if (complete) {
        const watched = new Set(uids);
        for (const uid of Object.keys(state.players)) if (!watched.has(uid)) delete state.players[uid];
    }

    await env.STATE.put(STATE_KEY, JSON.stringify(state));
    const { used, remaining } = state;
    const summary = { watched: uids.length, checked: batch.length, alerts: alerts.length, used, remaining };
    console.log(JSON.stringify(summary));
}

export default {
    async scheduled(_event, env, ctx) {
        ctx.waitUntil(runTick(env));
    },
    async fetch() {
        return new Response('Not found', { status: 404 });
    },
};
