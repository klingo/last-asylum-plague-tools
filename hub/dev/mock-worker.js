/**
 * `npm run dev:mock`: the hub's Worker with the tracker replaced by a mock, to try the map pages without the live game data (the thieves
 * are not on our own server most of the time). It is `src/index.js` unchanged, with three things around it:
 *
 *  - `fetch` answers the tracker's map (`/api/map`) with test/fixtures/map-88.json moved to the present (`mapAt`), its map update status
 *    (`/api/map/update/status`) with an idle one and the world ranks' two routes (`/api/servers` and
 *    `/api/servers/catalog/{sid}/ranks`: servers 88, 127 and 128 with made-up players, `mockServers` / `mockRanks`); every other call to the tracker (the key API: profiles, squads, arena) fails as if it
 *    were down; anything else goes out as it is;
 *  - the player's own profile is seeded once (the Plunder Watch's `me`: server 88, alliance AP3X, a place near the middle of the map),
 *    which is what makes server 88 the home server and AP3X "our alliance", as in the fixture, and the world rank sweep is run for the last
 *    three days (the real job, on the mock servers), so that the World ranks page has data and a history at once;
 *  - the command line starts it with `SERVER` = 88 and a database of its own (`.wrangler/mock`), so the normal `npm run dev` is not touched.
 *
 * Like the real entry it exports its handlers and nothing else (Cloudflare refuses to start a Worker otherwise).
 */
import { getDoc, putDoc } from '../src/db.js';
import worker from '../src/index.js';
import { tick as ranksTick } from '../src/tools/ranks/job.js';
import { SITE } from '../src/tracker/client.js';
import { entryFromProfile } from '../src/tools/plunder/watchlist.js';
import fixture from '../test/fixtures/map-88.json';
import { mapAt, mockRanks, mockServers, updateStatus } from './mock-map.js';

const realFetch = globalThis.fetch;
let daysAgo = 0; // the day the world rank sweep is being seeded for: this many days back
globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : (input.url ?? String(input)));
    if (url.origin !== SITE) return realFetch(input, init);
    if (url.pathname === '/api/map') return Response.json(mapAt(fixture, Date.now()));
    if (url.pathname === '/api/map/update/status') return Response.json(updateStatus());
    if (url.pathname === '/api/servers') return Response.json(mockServers());
    const ranks = /^\/api\/servers\/catalog\/(\d+)\/ranks$/.exec(url.pathname);
    if (ranks) return Response.json(mockRanks(Number(ranks[1]), daysAgo));
    console.warn(`mock: the tracker's ${url.pathname} is not mocked (answered 503)`);
    return Response.json({ error: 'mock' }, { status: 503 });
};

let seeded = false;
/** Gives the Plunder Watch a profile to read the home server and alliance from, and the World ranks page its sweeps, once, unless they are there. */
async function seed(env) {
    if (seeded) return;
    seeded = true;
    if (!(await getDoc(env.DB, 'plunder', 'state'))?.me) {
        const me = entryFromProfile({ uid: 'mock', nick: 'Mock Player', union_abbr: 'AP3X', sid: 88, x: 480, y: 440, power: 100_000_000 }, null, new Date());
        await putDoc(env.DB, 'plunder', 'state', { me, meName: 'Mock Player', targets: {}, refreshedAt: new Date().toISOString(), lastAttemptAt: null });
    }
    if (await getDoc(env.DB, 'world_ranks', 'latest')) return;
    const today = new Date();
    for (daysAgo = 2; daysAgo >= 0; daysAgo -= 1) {
        // a sweep is a firing for the list, one that reads the other two servers, one to finish (and one spare); the job's day is the day of the firing
        for (let firing = 0; firing < 4; firing += 1) {
            await ranksTick(env, new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - daysAgo, 3, 2 * firing)));
        }
    }
    daysAgo = 0;
}

export default {
    async fetch(request, env) {
        await seed(env);
        return worker.fetch(request, env);
    },
    async scheduled(event, env, ctx) {
        await seed(env);
        return worker.scheduled(event, env, ctx);
    },
};
