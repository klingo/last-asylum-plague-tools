/**
 * Player Watch, shown by `public/playerwatch/`: a list of players (set by the admin on the page) that the Worker keeps an eye on, and (with the notifications switched on) tells Discord and / or
 * Telegram when one of them drops their shield, moves, changes their name or changes their alliance (also to or from none). The page shows the same on
 * the map: the players' last position, red if unshielded, blue if shielded. The texts posted are `messages.js`, the channels `notify.js`, what is
 * compared `detect.js`, the stored documents `list.js`.
 *
 * Where the data comes from: a player's position and shield are only as new as the tracker's last scan of the game map (a profile's `?fresh=1` doesn't
 * change that), so the Worker makes the scans: its cron scans the home server (`scanForWatch` in
 * `../map/index.js`, whether the notifications are on or not, only the admin page's switch for the scans stops it, and then the home server's pages scan it themselves: the same slots, kingdom gap, day's map budget and leases as a page's poll; one scan per key every 10 minutes and the tracker takes a kingdom only every 10 minutes, so a reading about every 10 minutes; with `PLAYERWATCH_API_KEY` set its scans, map reads and
 * profile lookups use that key alone) and, while the list has players (the notifications' switch has no say in it), its map is read once per scan for everything the home pages show; the watched players
 * are the `playerwatch` view of that read (`HOME_VIEW`), which every look at the home map keeps. The cron (`tick`, every minute that is no daily job's: cron.js) follows the scan, takes the
 * new view when its scan is newer than the last one handled and compares each player with the last reading. Players are followed by their `uid`
 * (added by name or id; the profile is read once), so a rename doesn't lose them. A player the home map doesn't list (in another kingdom now) is read from
 * their profile instead, at most once an hour (`MISSING_RECHECK_MS`), which is as old as the tracker's last scan of that player (`scanAt` of the reading says).
 *
 * What is told: an alert when a player is unshielded at the first sighting (whoever is open when the watch starts or when they are added is told once) or
 * drops their shield; every move, shielded or not (not at the alert, which has the new place); a rename; an alliance change. When no channel takes the
 * lines (all fail), the players with news stay as they were, so it comes again at the next tick; with no channel set at all nothing waits. A watched player who
 * starts gathering on a resource field (the map's `resources` layer, `gatherOf` in detect.js) is told in a message of its own (`gatherLine`: 🌿 herbs, 🌾 grain, 🪵 timber,
 * 💎 diamonds, with the time left by the estimate), once per gathering and only when it starts: the end of one is not told. A changed
 * list (players added or removed, the notifications switched on or off) is told once, as a diff against the list the channels were last told about. Nothing technical goes to
 * the channels: no new map for `STALL_MS` is only logged (every `STALL_REPEAT_MS`), for Observability and the admin page.
 *
 * Levels: the view password sees the page (`GET /state`: the list, the readings, the map; the admin also gets how many channels are set up, never the
 * secrets); everything that changes it is the admin's (`POST /players`, `DELETE /players/<uid>`, `PUT /active`, `POST /test`). `POST /telegram` is
 * Telegram's own call for the `/start` greeting, checked against `TELEGRAM_WEBHOOK_SECRET`.
 */
import { ADMIN, PUBLIC, VIEW, levelOfRequest } from '../../auth.js';
import { homeServer } from '../../base.js';
import { putDoc } from '../../db.js';
import { fail, json } from '../../http.js';
import { claimLease, releaseLease } from '../../tracker/cache.js';
import { askApi } from '../../tracker/index.js';
import { keysOf, watchKeyIndex } from '../../tracker/keys.js';
import { lookupFailure, parseQuery, playerPath, queryPath } from '../../tracker/players.js';
import { HOME_VIEW, scanForWatch, viewAfterScan } from '../map/index.js';
import { detectChanges, newGathers, readingOfPlayer, readingOfProfile } from './detect.js';
import { MAX_PLAYERS, hasPlayers, loadDocs, readList } from './list.js';
import { alertLine, allianceLine, chunkLines, gatherLine, listChangeLines, moveLine, privateBotLine, renameLine, testLine, toTelegramHtml, welcomeLines } from './messages.js';
import { channelCount, channelSummary, notify, postTelegram, readChannels } from './notify.js';

/** A player who isn't on the home map is read from their profile at most this often (ms). */
const MISSING_RECHECK_MS = 60 * 60_000;
/** The profiles one tick reads at most (the Worker's 50 requests per run are shared with the scan and the posts). */
const LOOKUPS_PER_TICK = 10;
/** The keys Player Watch's lookups may use: its own key where it has one, else any (undefined). */
const ownKeys = (env) => (watchKeyIndex(env) === null ? undefined : [watchKeyIndex(env)]);

/** How long a run waits for the scan it started (the tracker takes 20 to 40 seconds): the map is then read in the same run. */
const SCAN_WAIT_MS = 50_000;
/** No new map for this long is logged, again after `STALL_REPEAT_MS`. */
const STALL_MS = 90 * 60_000;
const STALL_REPEAT_MS = 6 * 3_600_000;
/** A tick holds this lease, so two overlapping runs don't tell the same news twice. */
const TICK_LEASE_MS = 90_000;
/** How old a profile read by the add form may be (ms). */
const ADD_MAX_AGE = 5 * 60_000;


/** What the channels were last told about the list: on or off and the names by uid. */
const signatureOf = (list) => ({ active: Boolean(list.active), players: Object.fromEntries(Object.entries(list.players).map(([uid, { name }]) => [uid, name])) });

// ---- the tick ---------------------------------------------------------------------------------------------------

/**
 * One run of the cron (every minute that is no daily job's): tells a changed list, makes the scan (`scanForWatch`; with Player Watch off that is all it does), takes the home map's view of the watched players when it
 * is newer than the last one handled, reads the players the map doesn't list from their profiles, compares every reading with the one before and posts what
 * changed. Everything it keeps is the 'seen' document.
 */
export async function tick(env, now = new Date(), { waitMs = SCAN_WAIT_MS } = {}) {
    if (!(await claimLease(env.DB, 'lease:playerwatch', TICK_LEASE_MS, now))) return;
    try {
        await run(env, now, waitMs);
    } finally {
        await releaseLease(env.DB, 'lease:playerwatch');
    }
}

async function run(env, now, waitMs) {
    const nowMs = now.getTime();
    const { list, seen } = await loadDocs(env);
    const state = { ...seen, players: { ...seen.players }, gathers: { ...seen.gathers }, checked: { ...seen.checked } };
    const channels = readChannels(env);
    const total = channelCount(channels);
    const save = async () => {
        if (JSON.stringify(state) !== JSON.stringify(seen)) await putDoc(env.DB, 'playerwatch', 'seen', state);
    };
    /**
     * Lines in as few messages as fit; true when every message was taken by at least one channel (or there is none to take it). With the notifications switched off
     * nothing is posted and the news counts as taken (it is only recorded, so switching on later tells nothing old); `always` is for the list's own changes, the switch's included.
     */
    const send = async (lines, { always = false } = {}) => {
        if (total === 0 || (!list.active && !always)) return true;
        let taken = true;
        for (const message of chunkLines(lines)) {
            const count = await notify(channels, message);
            console.log(`posted to ${count} of ${total} channels: ${message.replaceAll('\n', ' | ')}`);
            taken = count > 0 && taken;
        }
        return taken;
    };

    // 1. A changed list is told once (the very first list is not), kept for the next tick if nothing took it.
    const signature = signatureOf(list);
    const change = state.announced === null ? null : listChangeLines(state.announced, signature);
    if (!change || (await send(change, { always: true }))) state.announced = signature;

    // Player Watch's switch is only the notifications': the scan is made (unless the admin page switched the scans off) and the players are read off the map, with their readings and gatherings kept, whether it is on or not; with it off nothing is posted.
    const watching = hasPlayers(list);
    state.since = watching ? (state.since ?? nowMs) : null;
    const home = await homeServer(env);
    if (home === null || !keysOf(env).length) {
        if (watching) console.error('Player Watch: no home server or no key: nothing can be checked');
        return save();
    }

    // 2. The scan, and the home map's view of the players when a scan finished that it doesn't have yet.
    const began = Date.now();
    await scanForWatch(env, home, now, { waitMs: watching ? waitMs : 0 }); // nobody waits for a scan that nothing is read for: the next run, or a page, follows it
    if (!watching) return save(); // nobody to follow: nothing is read, and nobody waits for the scan
    // The run may have waited for its scan: the map is read, and kept, at the time it is read, not at the minute the run began. A view kept as fetched before the scan's end looks outdated to the next look, which reads it again.
    const view = await viewAfterScan('playerwatch', HOME_VIEW, home, env, new Date(nowMs + Date.now() - began));
    const viewAt = view ? (view.scanAt ?? view.serverMs) : null;
    const listed = Object.keys(list.players);
    const readings = new Map(); // uid > reading
    const onMap = new Set();
    const olderScanAt = state.scanAt ?? 0; // the newest map handled before this one
    if (view) {
        Object.assign(state, { kid: view.kid, bounds: view.bounds, scanAt: Math.max(state.scanAt ?? 0, viewAt) });
        for (const player of view.players) {
            onMap.add(player.id);
            if (viewAt > state.lastScanAt || !state.players[player.id]) readings.set(player.id, readingOfPlayer(player, view));
        }
    }

    // 3. Those the home map doesn't list: their profile, now and then.
    const due = view ? listed.filter((uid) => !onMap.has(uid) && nowMs - (state.checked[uid] ?? 0) >= MISSING_RECHECK_MS).slice(0, LOOKUPS_PER_TICK) : [];
    if (due.length) {
        const answers = await askApi(env, due.map(playerPath), { only: ownKeys(env), now });
        due.forEach((uid, i) => {
            if (!answers[i]) return; // not sent: no key had a request left
            state.checked[uid] = nowMs;
            const reading = answers[i].ok ? readingOfProfile(answers[i].body) : null;
            if (reading) readings.set(uid, reading);
            else console.warn(`profile ${uid} gave no reading: ${answers[i].status || 'no response'}`);
        });
    }

    // 4. What changed, posted. Those with news stay as they were if no channel takes it, so it comes again.
    const found = { alerts: [], moves: [], renames: [], alliances: [] };
    const observed = {};
    const news = new Set();
    for (const [uid, reading] of readings) {
        const result = detectChanges(state.players[uid], reading);
        observed[uid] = result.entry;
        const { entry } = result;
        if (result.alert) found.alerts.push(alertLine(entry, now));
        if (result.moved) found.moves.push(moveLine(entry, result.moved, now));
        if (result.renamed) found.renames.push(renameLine(entry, result.renamed, now));
        if (result.alliance) found.alliances.push(allianceLine(entry, result.alliance, now));
        if (result.alert || result.moved || result.renamed || result.alliance) news.add(uid);
    }
    const lines = [...found.alerts, ...found.moves, ...found.renames, ...found.alliances];
    const taken = lines.length === 0 || (await send(lines));
    for (const [uid, entry] of Object.entries(observed)) if (taken || !news.has(uid)) state.players[uid] = entry;
    if (taken && viewAt !== null) state.lastScanAt = Math.max(state.lastScanAt, viewAt);
    if (!taken) console.error('no Discord webhook or Telegram chat took the news: it stays pending');

    // 4b. Who started gathering, in a message of its own after the lines above: each player's gatherings on the map now against the ones kept. A map without the
    // `resources` list says nothing (null), a map older than one handled is left to that one. What is not taken stays as it was, so it comes again.
    const gatherNews = [];
    const gathersNow = {};
    if (view?.gathers && viewAt >= olderScanAt) {
        for (const uid of listed) {
            gathersNow[uid] = view.gathers.filter((gather) => gather.uid === uid);
            gatherNews.push(...newGathers(state.gathers[uid], gathersNow[uid]));
        }
    }
    const gatherLines = gatherNews.map((gather) => gatherLine(state.players[gather.uid] ?? { nick: list.players[gather.uid]?.name ?? '?', tag: '' }, gather, view, now));
    const gatherTaken = gatherLines.length === 0 || (await send(gatherLines));
    for (const [uid, gathers] of Object.entries(gathersNow)) if (gatherTaken || !gatherNews.some((gather) => gather.uid === uid)) state.gathers[uid] = gathers;
    if (!gatherTaken) console.error('no Discord webhook or Telegram chat took the news of the gatherings: it stays pending');

    // 5. Whoever left the list is forgotten.
    for (const uid of Object.keys(state.players)) if (!(uid in list.players)) delete state.players[uid];
    for (const uid of Object.keys(state.gathers)) if (!(uid in list.players)) delete state.gathers[uid];
    for (const uid of Object.keys(state.checked)) if (!(uid in list.players)) delete state.checked[uid];

    // 6. No new map for a long time: logged (never posted: the channels are for the players' news), and again after a while.
    const lastGood = state.scanAt ?? state.since;
    if (nowMs - lastGood < STALL_MS) state.stalledAt = null;
    else if (state.stalledAt === null || nowMs - state.stalledAt >= STALL_REPEAT_MS) {
        console.error(`Player Watch: no new map scan for ${Math.round((nowMs - lastGood) / 60_000)} min: check the keys and the map budget`);
        state.stalledAt = nowMs;
    }

    await save();
    console.log(
        [`${listed.length} watched`, `${onMap.size} on the map`, `${due.length} profiles read`, `${found.alerts.length} unshielded`, `${found.moves.length} moved`, `${found.renames.length} renamed`, `${found.alliances.length} alliance changes`, `${gatherNews.length} new gatherings`].join(' · '),
    );
}

// ---- the routes -------------------------------------------------------------------------------------------------

/** The page's answer: the list with the last reading and the gatherings of each player, the map's scan and edges, the home server and, for the admin, what is set up to post to. */
async function stateAnswer(request, env, now) {
    const [{ list, seen }, kid, level] = await Promise.all([loadDocs(env), homeServer(env), levelOfRequest(request, env)]);
    const players = Object.entries(list.players).map(([uid, { name, addedAt }]) => ({ uid, name, addedAt, reading: seen.players[uid] ?? null, gathers: seen.gathers[uid] ?? [] }));
    return json({ kid, active: list.active, now: now.getTime(), scanAt: seen.scanAt, bounds: seen.bounds, max: MAX_PLAYERS, players, ...(level >= ADMIN ? { channels: channelSummary(readChannels(env)) } : {}) });
}

/** Adds the player the page's text names (a player id, or a name on the home server): looked up once, then followed by id. */
async function addPlayer(request, env, now) {
    const query = parseQuery((await request.json().catch(() => null))?.query);
    if (!query) return fail('bad_query', 400);
    if (!keysOf(env).length) return fail('no_key', 500);
    const home = await homeServer(env);
    if (home === null) return fail('not_configured', 500);
    const before = await readList(env);
    if (Object.keys(before.players).length >= MAX_PLAYERS) return fail('full', 400);
    if (query.uid && before.players[query.uid]) return fail('exists', 409);

    const [result] = await askApi(env, [queryPath(query, home)], { maxAge: ADD_MAX_AGE, only: ownKeys(env), now });
    const failure = lookupFailure(result);
    if (failure) return failure;
    const uid = String(result.body.uid ?? result.body.player_id);
    const list = await readList(env); // as it is now: an edit during the lookup stays
    if (list.players[uid]) return fail('exists', 409);
    if (Object.keys(list.players).length >= MAX_PLAYERS) return fail('full', 400);
    list.players[uid] = { name: String(result.body.nick ?? result.body.nick_name ?? query.name ?? uid), addedAt: now.toISOString() };
    await putDoc(env.DB, 'playerwatch', 'list', list);
    return stateAnswer(request, env, now);
}

/** Telegram's call when somebody starts the bot: a chat of `TELEGRAM_CHAT_ID` gets what is watched, any other only its own id (to hand to the owner). */
async function handleTelegram(request, env) {
    const { telegram } = readChannels(env);
    if (!telegram.token || !telegram.secret || request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== telegram.secret) return fail('not_found', 404);
    const message = (await request.json().catch(() => null))?.message;
    if (!/^\/start(@\w+)?(\s|$)/.test(message?.text ?? '')) return json({ ok: true });
    const chat = String(message.chat.id);
    const reply = (text) => postTelegram({ ...telegram, chats: [chat] }, toTelegramHtml(text));
    if (telegram.chats.includes(chat)) {
        const [{ list, seen }, kid] = await Promise.all([loadDocs(env), homeServer(env)]);
        const players = Object.entries(list.players).map(([uid, { name }]) => ({ nick: seen.players[uid]?.nick ?? name, tag: seen.players[uid]?.tag ?? '' }));
        for (const text of chunkLines(welcomeLines({ kid, active: list.active, players }))) await reply(text);
    } else {
        await reply(privateBotLine(chat));
    }
    return json({ ok: true });
}

export const levelFor = (method, path) => (method === 'GET' && path === '/state' ? VIEW : path === '/telegram' ? PUBLIC : ADMIN);

/** `/api/playerwatch/<path>`. */
export async function handle(request, env, path, now = new Date()) {
    const { method } = request;
    if (method === 'GET' && path === '/state') return stateAnswer(request, env, now);
    if (method === 'POST' && path === '/players') return addPlayer(request, env, now);
    if (method === 'POST' && path === '/telegram') return handleTelegram(request, env);
    if (method === 'PUT' && path === '/active') {
        const body = await request.json().catch(() => null);
        if (typeof body?.active !== 'boolean') return fail('bad_request', 400);
        await putDoc(env.DB, 'playerwatch', 'list', { ...(await readList(env)), active: body.active });
        return stateAnswer(request, env, now);
    }
    if (method === 'POST' && path === '/test') {
        const channels = readChannels(env);
        if (channelCount(channels) === 0) return fail('no_channels', 400);
        return json({ sent: await notify(channels, testLine(now)), channels: channelCount(channels) });
    }
    const player = path.match(/^\/players\/(\d+)$/);
    if (player && method === 'DELETE') {
        const list = await readList(env);
        if (!list.players[player[1]]) return fail('unknown_player', 404);
        delete list.players[player[1]];
        await putDoc(env.DB, 'playerwatch', 'list', list);
        return stateAnswer(request, env, now);
    }
    return fail('not_found', 404);
}
