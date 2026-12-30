/**
 * The hub: every web tool of this repository on one site. The Worker serves the pages (`dist/`, built from `public/` by
 * build.js) and each tool's routes below `/api/<tool>/` (src/tools/<tool>/index.js: `levelFor(method)` says which
 * password a request needs, from its method and path, `handle(request, env, path)` answers it), and runs the cron (cron.js).
 *
 * Every request passes the Worker (`run_worker_first`), so that the Alliance Duel's tables, which are static files under
 * `/duel/api/`, are only handed out with the view password.
 */
import { VIEW, handleAuth, refuse } from './auth.js';
import { homeServer } from './base.js';
import { runCron } from './cron.js';
import { fail, json } from './http.js';
import * as admin from './tools/admin/index.js';
import * as arena from './tools/arena/index.js';
import * as caravanRides from './tools/caravan-rides/index.js';
import * as caravans from './tools/caravans/index.js';
import * as leadership from './tools/leadership/index.js';
import * as map from './tools/map/index.js';
import * as playerwatch from './tools/playerwatch/index.js';
import * as plunder from './tools/plunder/index.js';
import * as ranks from './tools/ranks/index.js';
import * as squads from './tools/squads/index.js';
import * as territory from './tools/territory/index.js';
import * as thieves from './tools/thieves/index.js';

const TOOLS = { admin, arena, 'caravan-rides': caravanRides, caravans, leadership, map, playerwatch, plunder, ranks, squads, territory, thieves };

/** `GET /api/config`: what the pages show of our own: the home server (the player's profile's, `base.js`) and our alliance's tag (wrangler.toml). */
async function siteConfig(env) {
    const server = await homeServer(env);
    return server === null ? fail('not_configured', 500) : json({ homeServer: server, alliance: env.ALLIANCE });
}

/** The path as the asset server will read it: decoded, forward slashes only, none doubled, in lower case. */
function plainPath(pathname) {
    try {
        return decodeURIComponent(pathname).replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase();
    } catch {
        return null;
    }
}

async function serve(request, env, now) {
    const { pathname } = new URL(request.url);
    const plain = plainPath(pathname);
    if (plain === null) return fail('not_found', 404);

    if (plain === '/duel/api' || plain.startsWith('/duel/api/')) {
        const refused = await refuse(request, env, VIEW, now);
        if (refused) return refused;
        const asset = await env.ASSETS.fetch(request);
        const response = new Response(asset.body, asset);
        response.headers.set('Cache-Control', 'private, no-store');
        return response;
    }
    if (!plain.startsWith('/api/')) return env.ASSETS.fetch(request);

    if (pathname === '/api/auth') return handleAuth(request, env, now);
    if (pathname === '/api/config' && request.method === 'GET') return siteConfig(env);
    const match = pathname.match(/^\/api\/([a-z-]+)(\/.*)$/);
    const tool = match && Object.hasOwn(TOOLS, match[1]) ? TOOLS[match[1]] : null;
    if (!tool) return fail('not_found', 404);
    const refused = await refuse(request, env, tool.levelFor(request.method, match[2]), now);
    return refused ?? tool.handle(request, env, match[2], now);
}

/** Says why a request failed in the Worker's log: a 5xx is only a status there. `POST /api/plunder/targets 502 lookup_failed (upstream 503)`. */
async function logServerError(request, response) {
    if (response.status < 500) return;
    const body = await response.clone().json().catch(() => null);
    const upstream = body?.upstream === undefined ? '' : ` (upstream ${body.upstream})`;
    console.error(`${request.method} ${new URL(request.url).pathname} ${response.status} ${body?.error ?? 'no error code'}${upstream}`);
}

export default {
    async fetch(request, env) {
        const response = await serve(request, env, new Date());
        await logServerError(request, response);
        return response;
    },
    async scheduled(event, env, ctx) {
        ctx.waitUntil(runCron(new Date(event.scheduledTime), env));
    },
};
