/**
 * Unshield Watch: a Cloudflare Worker whose cron (every 5 minutes) watches players of the Last Asylum Tracker API and
 * posts to Discord webhooks and/or a Telegram bot when one of them goes from shielded to unshielded, with the
 * coordinates.
 *
 * Watched: every member of the `ALLIANCES` (tags, rosters read once a UTC day) and the `PLAYERS` (names) of `SERVER`.
 * The shield state (`shielding`, undocumented) is only on a player's profile, one request each, so the day's request
 * budget (`DAILY_BUDGET` of the key's daily limit) is spread over the day and the players are checked in rotation (see
 * watch.js). A player alerts when they are unshielded at the first sighting (the watch starts) or drop their shield,
 * and every change of position is told too, shielded or not (`SHIELDED_MOVES = false`: only while unshielded).
 * A `PLAYERS` entry written `Name:TAG` must stay in that alliance: when the profile shows another one (or none), it
 * alerts once with where the player was last seen and the player is no longer watched. Editing the list so that the
 * entry differs (another tag, or none) watches the player again.
 *
 * A change of the watch list (players or alliances added or removed, another server) is posted once to the channels,
 * as a diff against the list they were last told about (`announced` in the state).
 *
 * Caveat: the tracker learns shields from its own scan of the game map. Its `map_updated_at` was hours old even on a
 * live lookup, so an alert can come that much after the shield dropped; every alert shows the data's age.
 *
 * A 401 (key rejected) and the key's daily limit being used up (the checks then pause until the UTC day changes) are
 * each posted to every channel once a day.
 *
 * Secrets (`wrangler secret put`): `LAT_API_KEY`, `DISCORD_WEBHOOK_URL` (one URL, or several separated by commas: every
 * message goes to all of them) and, for Telegram, `TELEGRAM_BOT_TOKEN` with `TELEGRAM_CHAT_ID` (one chat id, or several
 * separated by commas); each channel kind is optional. `TELEGRAM_WEBHOOK_SECRET` turns on the `/start` greeting
 * (`handleTelegram`, the `/telegram` route). State: one KV entry (`STATE`, key `state`), read and written
 * once per tick. If no channel takes an alert (one that does is enough), it stays pending: the players are kept as
 * they were, so it comes again at their next check.
 */
import { getAlliance, getPlayer, getPlayerByName, postTelegram, postWebhooks } from './api.js';
import {
    alertLine,
    allianceOf,
    batchSize,
    chunkLines,
    configSignature,
    dayOf,
    detectChanges,
    freshState,
    leftAlliance,
    leftLine,
    limitLine,
    listChangeLines,
    moveLine,
    nextBatch,
    nextMidnight,
    readConfig,
    toTelegramHtml,
    watchedUids,
    welcomeLines,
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
    const server = config.server;
    // The first list is not announced (nothing to compare with); nor is the one of a state saved before `announced`.
    if (!saved) return { ...freshState(day, { server }), signature, announced: signature };
    const announced = saved.announced ?? saved.signature;
    const sameDay = saved.day === day;
    const budget = sameDay ? { used: saved.used, remaining: saved.remaining } : { used: 0, remaining: null };
    // A changed watch list reads the rosters again, but today's requests are spent either way. A player who left
    // stays dropped unless the list now asks for something else (another tag, or none), and a name still on the list
    // keeps its id (not looked up again, a renamed player stays followed) unless the server changed.
    if (saved.signature !== signature) {
        const dropped = {};
        const nameToUid = {};
        for (const { name, tag } of config.players) {
            if (saved.dropped?.[name] === tag) dropped[name] = tag;
            if (saved.server === server && saved.nameToUid[name]) nameToUid[name] = saved.nameToUid[name];
        }
        const fresh = freshState(day, { players: saved.players, dropped, nameToUid, server });
        return { ...fresh, ...budget, signature, announced };
    }
    // Same list: `server` is the list's (a state saved before it was kept has none) and `dropped` may be missing.
    const kept = { ...saved, server, dropped: saved.dropped ?? {}, announced };
    return sameDay ? kept : { ...kept, ...budget, day, rosters: {}, failed: {} };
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
    /** A message (written for Discord) to every webhook and Telegram chat; how many channels took it. */
    const notify = async (message) => {
        const taken = await Promise.all([
            postWebhooks(config.webhooks, message),
            postTelegram(config.telegram, toTelegramHtml(message)),
        ]);
        return taken[0] + taken[1];
    };
    /** Lines in as few messages as fit; true when every message was taken by at least one channel. */
    const send = async (lines) => {
        let taken = true;
        for (const message of chunkLines(lines)) taken = (await notify(message)) > 0 && taken;
        return taken;
    };

    // 0. A changed watch list is told once, before its first alerts (kept for the next tick if nothing took it).
    if (state.announced !== state.signature) {
        const change = listChangeLines(state.announced, state.signature);
        if (!change || (await send(change))) state.announced = state.signature;
    }

    // This tick's findings by uid: the shield states to store, the players who are unshielded (new), who moved and
    // the named players who left their alliance. Keyed by uid, so a player a name lookup and the
    // rotation both reach counts once.
    const observed = {};
    const alerts = new Map();
    const moves = new Map();
    const lefts = new Map();

    async function call(lookup) {
        allowed -= 1;
        state.used += 1;
        const result = await lookup();
        if (result.remaining !== null) state.remaining = result.remaining;
        if (result.status === 401) rejected = true;
        if (result.status === 429) state.remaining = 0;
        return result;
    }

    /** The named player of this uid whose `:TAG` says which alliance to stay in (none: not asked, or already left). */
    function expectedOf(uid) {
        return config.players.find((p) => p.tag && state.nameToUid[p.name] === uid && !state.dropped[p.name]);
    }

    /** Takes a profile in: a player outside the expected alliance is a left, else what it says about the shield. */
    function observe(profile) {
        const uid = String(profile.uid ?? profile.player_id);
        const prev = state.players[uid];
        const expected = expectedOf(uid);
        if (expected && leftAlliance(profile, expected.tag)) {
            lefts.set(uid, {
                name: expected.name,
                tag: expected.tag,
                nick: profile.nick ?? prev?.nick ?? expected.name,
                abbr: allianceOf(profile),
                x: profile.x ?? prev?.x ?? null,
                y: profile.y ?? prev?.y ?? null,
                kid: profile.sid ?? profile.kid ?? prev?.kid ?? null,
            });
            return;
        }
        const { entry, alert, moved } = detectChanges(prev, profile);
        if (!entry) return;
        observed[uid] = entry;
        if (alert) alerts.set(uid, entry);
        if (moved && (entry.shielding === 0 || config.shieldedMoves)) moves.set(uid, { entry, from: moved });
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
    for (const { name } of config.players) {
        const key = `name:${name}`;
        if (allowed <= 0 || rejected || state.nameToUid[name] || state.dropped[name] || backingOff(state, key, now)) {
            continue;
        }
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

    // 4. The alerts. A webhook that fails keeps those players as they were (still shielded, or where they were; still
    // watched), so the change is seen again; one that works drops a player who left, who is not looked at again.
    const lines = [
        ...[...alerts.values()].map((entry) => alertLine(entry, now)),
        ...[...moves.values()].map(({ entry, from }) => moveLine(entry, from)),
        ...[...lefts.values()].map(leftLine),
    ];
    if (await send(lines)) {
        for (const [uid, left] of lefts) {
            state.dropped[left.name] = left.tag;
            delete state.players[uid];
        }
    } else {
        for (const uid of [...alerts.keys(), ...moves.keys()]) delete observed[uid];
        console.error('no Discord webhook or Telegram chat took the alerts (none set, or all failed): they stay pending');
    }
    Object.assign(state.players, observed);

    // A rejected key is the one failure that never fixes itself: say it, once a day.
    if (rejected && state.warnedDay !== day) {
        state.warnedDay = day;
        await notify('⚠️ Unshield Watch: the tracker rejected the API key (401).');
    }
    // The key's daily limit is used up (a 429, or the last request left none): the checks pause until the reset. Said
    // once a day, and tried again at the next tick if nothing took it.
    if (state.remaining === 0 && state.limitWarnedDay !== day) {
        if ((await notify(limitLine(now))) > 0) state.limitWarnedDay = day;
    }

    // Players no longer watched (left the alliance, removed from the list) are forgotten once every lookup is done.
    const complete =
        config.alliances.every((tag) => state.rosters[tag] === day || backingOff(state, `alliance:${tag}`, now)) &&
        config.players.every(
            ({ name }) => state.nameToUid[name] || state.dropped[name] || backingOff(state, `name:${name}`, now),
        );
    if (complete) {
        const watched = new Set(uids);
        for (const uid of Object.keys(state.players)) if (!watched.has(uid)) delete state.players[uid];
    }

    await env.STATE.put(STATE_KEY, JSON.stringify(state));
    const { used, remaining } = state;
    const summary = { watched: uids.length, checked: batch.length, alerts: alerts.size, moved: moves.size };
    summary.left = lefts.size;
    Object.assign(summary, { used, remaining });
    console.log(JSON.stringify(summary));
}

const START_COMMAND = /^\/start(@\w+)?(\s|$)/;

/**
 * Telegram's webhook: a chat that sends `/start` gets the list of what is watched, if its id is one of
 * `TELEGRAM_CHAT_ID`; any other chat only gets its own id (to hand to the owner), not the list. Only a request with the
 * `TELEGRAM_WEBHOOK_SECRET` Telegram was given in `setWebhook` counts. Always answers 200 once accepted (Telegram sends
 * an update again otherwise).
 */
export async function handleTelegram(request, env) {
    const { telegram, ...config } = readConfig(env);
    const secret = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
    if (!telegram.token || !telegram.secret || secret !== telegram.secret) return new Response('Not found', { status: 404 });
    const message = (await request.json().catch(() => null))?.message;
    if (!START_COMMAND.test(message?.text ?? '')) return new Response('ok');
    const chat = String(message.chat.id);
    const reply = (text) => postTelegram({ ...telegram, chats: [chat] }, toTelegramHtml(text));
    if (telegram.chats.includes(chat)) {
        const state = await env.STATE.get(STATE_KEY, 'json');
        for (const text of chunkLines(welcomeLines(config, state))) await reply(text);
    } else {
        await reply(`This bot is private. Your chat id is ${chat}: ask its owner to add it to TELEGRAM_CHAT_ID.`);
    }
    return new Response('ok');
}

export default {
    async scheduled(_event, env, ctx) {
        ctx.waitUntil(runTick(env));
    },
    async fetch(request, env) {
        if (request.method === 'POST' && new URL(request.url).pathname === '/telegram') {
            return handleTelegram(request, env);
        }
        return new Response('Not found', { status: 404 });
    },
};
