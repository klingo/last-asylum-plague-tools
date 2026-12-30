/**
 * The drift check of `openapi.json`: `npm run probe` calls every route once and reports what the spec doesn't describe.
 *
 *   node probe.js [--no-map] [--offline] [--server 127] [--tag SoIM] [--uid <uid>]
 *
 * 1. New routes (free, no key): the tracker's own `/openapi.json` against ours, and the `/api/...` strings of the website's
 *    pages and scripts against ours (`src/routes.js`; `x-ignored-routes` in the spec lists what is left out on purpose).
 * 2. Every answer against its schema (`src/validate.js`): a field that is new, missing or of another type is a problem.
 *    The key API's routes cost about 10 requests of the key's quota in all; the website's routes are free and are asked
 *    half a second apart (be easy on the site). `--no-map` skips the map (a Pro key's `/v1/map`, about 3 MB: one request). The raw answers are saved in the
 *    git-ignored `samples/<operationId>.json`.
 *
 * `--offline` checks the saved samples instead of calling anything (no key, no network; for after an edit of the spec).
 * It reports only: the spec is changed by hand, deliberately. Exit code 1 when there is any drift.
 *
 * The key is `LAT_API_KEY` from the environment or from `.dev.vars` here (git-ignored; the first of a comma-separated list).
 * Not probed: `getAllianceCaravans` and `getCaravan` (Pro, the same trip fields as the history's, which is probed with 3 trips). Never called, on purpose: `POST /v1/map/<server>/update` (it starts a scan at the tracker: `x-starts-work`), `GET /v1/map/jobs/<id>`
 * (it needs a scan), the website's `refresh` POSTs, and the error answers (they cost quota).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingRoutes, piecesInScript, uncoveredPieces } from './src/routes.js';
import { checkAnswer } from './src/spec.js';

const FOLDER = dirname(fileURLToPath(import.meta.url));
const SAMPLES = join(FOLDER, 'samples');
const API = 'https://api.lastasylumtracker.com';
const WEB = 'https://lastasylumtracker.com';
const USER_AGENT = 'tracker-api-probe/1.0';
const WEBSITE_GAP_MS = 500;

/** `--flag` and `--name value` arguments. */
export function parseArgs(argv) {
    const args = { map: true, offline: false, server: 127, tag: 'SoIM', uid: null };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--no-map') args.map = false;
        else if (argv[i] === '--offline') args.offline = true;
        else if (['--server', '--tag', '--uid'].includes(argv[i])) args[argv[i].slice(2)] = argv[++i];
        else throw new Error(`Unknown argument ${argv[i]}`);
    }
    args.server = Number(args.server);
    return args;
}

/** The first key of `LAT_API_KEY=...` in a `.dev.vars` text (quotes and further comma-separated keys dropped), or undefined. */
export function keyFromDotenv(text) {
    const line = text.split('\n').map((l) => l.trim()).find((l) => l.startsWith('LAT_API_KEY='));
    return line?.slice('LAT_API_KEY='.length).replace(/^["']|["']$/g, '').split(',')[0].trim() || undefined;
}

/**
 * The routes to probe, in order. `path(ctx)` builds the URL from what the earlier answers gave (`ctx`), `learn(body, ctx)`
 * adds to it; `key` says the route takes the API key (and costs a request).
 */
export function probes(args) {
    const site = (operationId, path) => ({ operationId, host: WEB, key: false, path });
    return [
        { operationId: 'getAllianceByTag', host: API, key: true, path: () => `/v1/alliances/${args.server}/${encodeURIComponent(args.tag)}`, learn: (b, ctx) => Object.assign(ctx, { aid: b.union_id, allianceName: b.name, uid: args.uid ?? b.leader_id }) },
        { operationId: 'getPlayer', host: API, key: true, path: (ctx) => `/v1/players/${ctx.uid}`, learn: (b, ctx) => Object.assign(ctx, { nick: b.nick }) },
        { operationId: 'getPlayerByName', host: API, key: true, path: (ctx) => `/v1/players/name/${encodeURIComponent(ctx.nick)}` },
        { operationId: 'getPlayerOnServer', host: API, key: true, path: (ctx) => `/v1/players/${args.server}/${encodeURIComponent(ctx.nick)}` },
        { operationId: 'getPlayerSquads', host: API, key: true, path: (ctx) => `/v1/players/${ctx.uid}/squads` },
        { operationId: 'getAllianceByName', host: API, key: true, path: (ctx) => `/v1/alliances/name/${encodeURIComponent(ctx.allianceName)}` },
        { operationId: 'getAlliance', host: API, key: true, path: (ctx) => `/v1/alliances/${ctx.aid}` },
        { operationId: 'getAllianceCaravanHistory', host: API, key: true, path: (ctx) => `/v1/alliances/${ctx.aid}/caravans/history?limit=3` },
        { operationId: 'getQuota', host: API, key: true, path: () => '/v1/quota' },
        ...(args.map ? [{ operationId: 'getMap', host: API, key: true, path: () => `/v1/map/${args.server}?layers=cities,thieves,caravans` }] : []),
        { operationId: 'getStatus', host: API, key: false, path: () => '/v1/status' },
        site('getGameStatus', () => '/api/game-status'),
        site('getSitePlayer', (ctx) => `/api/players/${ctx.uid}`),
        site('getSitePlayerTrend', (ctx) => `/api/players/${ctx.uid}/trend`),
        site('getSitePlayerArena', (ctx) => `/api/players/${ctx.uid}/arena`),
        site('getSitePlayerRefreshStatus', (ctx) => `/api/players/${ctx.uid}/refresh/status`),
        site('getSiteAlliance', (ctx) => `/api/alliances/${ctx.aid}`),
        site('getSiteAllianceTrend', (ctx) => `/api/alliances/${ctx.aid}/trend`),
        site('getSiteAllianceHistory', (ctx) => `/api/alliances/${ctx.aid}/history`),
        site('getSiteAllianceEvents', (ctx) => `/api/alliances/${ctx.aid}/events?limit=5`),
        site('getSiteAllianceRefreshStatus', (ctx) => `/api/alliances/${ctx.aid}/refresh/status`),
        site('searchSite', (ctx) => `/api/search?q=${encodeURIComponent(ctx.nick.slice(0, 5))}`),
        site('getSiteServers', () => '/api/servers'),
        site('getSiteServerCatalog', () => '/api/servers/catalog?limit=3'),
        site('getSiteServer', () => `/api/servers/catalog/${args.server}`),
        site('getSiteServerGrowth', () => `/api/servers/catalog/${args.server}/growth`),
        site('getSiteServerRanks', () => `/api/servers/catalog/${args.server}/ranks`),
        site('getSiteStats', () => '/api/stats'),
        site('getSiteLeaderboard', () => '/api/leaderboard?limit=3'),
        site('getSiteLeaderboardFaces', () => '/api/leaderboard/faces?limit=3'),
    ];
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One GET: `{ status, body, remaining }`; a body that isn't JSON is `null` (plain text from a proxy). */
async function get(url, key) {
    const headers = { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(key ? { 'X-API-Key': key } : {}) };
    const response = await fetch(url, { headers });
    const text = await response.text();
    let body = null;
    try {
        body = JSON.parse(text);
    } catch {
        // plain text
    }
    const remaining = Number.parseInt(response.headers.get('x-ratelimit-remaining') ?? '', 10);
    return { status: response.status, body, remaining: Number.isFinite(remaining) ? remaining : null, text: body === null ? text.slice(0, 100) : '' };
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** The new routes: the official spec's and the website's scripts'. Returns the report lines. */
async function findNewRoutes(spec) {
    const lines = [];
    const ignored = spec['x-ignored-routes'] ?? [];
    const official = (await get(`${API}/openapi.json`, null)).body;
    if (!official) lines.push('could not read the tracker\'s own /openapi.json');
    else for (const route of missingRoutes(spec, official, ignored)) lines.push(`new documented route: ${route}`);
    const pieces = [];
    const seen = new Set();
    const queue = ['/', '/map', '/servers'];
    while (queue.length) {
        const path = queue.shift();
        if (seen.has(path)) continue;
        seen.add(path);
        const response = await fetch(WEB + path, { headers: { 'User-Agent': USER_AGENT } });
        const text = await response.text();
        pieces.push(...piecesInScript(text));
        for (const match of text.matchAll(/src="(\/static\/[^"?]+\.js)(?:\?[^"]*)?"/g)) queue.push(match[1]);
        await sleep(WEBSITE_GAP_MS);
    }
    for (const piece of uncoveredPieces(spec, pieces, ignored)) lines.push(`route seen in the site's scripts: ${piece}`);
    return lines;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const spec = readJson(join(FOLDER, 'openapi.json'));
    const key = process.env.LAT_API_KEY ?? (existsSync(join(FOLDER, '.dev.vars')) ? keyFromDotenv(readFileSync(join(FOLDER, '.dev.vars'), 'utf8')) : undefined);
    if (!args.offline && !key) {
        console.error('No API key: put LAT_API_KEY=... in tracker_api/.dev.vars (or set it in the environment), or use --offline.');
        process.exit(2);
    }
    mkdirSync(SAMPLES, { recursive: true });
    let drift = 0;
    const say = (line) => console.log(line);

    if (!args.offline) {
        say('== New routes');
        const lines = await findNewRoutes(spec);
        for (const line of lines) say(`  ${line}`);
        if (!lines.length) say('  none');
        drift += lines.length;
    }

    say('== Answers against the spec');
    const ctx = {};
    let calls = 0;
    let remaining = null;
    for (const probe of probes(args)) {
        const file = join(SAMPLES, `${probe.operationId}.json`);
        let body;
        if (args.offline) {
            if (!existsSync(file)) {
                say(`  ${probe.operationId}: no saved sample (skipped)`);
                continue;
            }
            body = readJson(file);
        } else {
            if (probe.host === WEB && calls > 0) await sleep(WEBSITE_GAP_MS);
            const url = probe.host + probe.path(ctx);
            const answer = await get(url, probe.key ? key : null);
            calls++;
            if (answer.remaining !== null) remaining = answer.remaining;
            if (answer.status !== 200 || answer.body === null) {
                say(`  ${probe.operationId}: HTTP ${answer.status} ${answer.text}`.trimEnd());
                drift++;
                continue;
            }
            body = answer.body;
            writeFileSync(file, JSON.stringify(body));
        }
        probe.learn?.(body, ctx);
        const problems = checkAnswer(spec, probe.operationId, body);
        say(`  ${probe.operationId}: ${problems.length ? `${problems.length} problem(s)` : 'ok'}`);
        for (const problem of problems) say(`      ${problem.path} (${problem.kind}): ${problem.message}`);
        drift += problems.length;
    }
    if (remaining !== null) say(`Quota left today: ${remaining}`);
    say(drift ? `\nDrift: ${drift}. Update openapi.json (and x-used-by / the tools' notes).` : '\nNo drift.');
    process.exitCode = drift ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    main().catch((error) => {
        console.error(error);
        process.exit(2);
    });
}
