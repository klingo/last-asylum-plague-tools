/**
 * `npm run dev:mock`: the hub's Worker with the tracker replaced by a mock, to try the map pages without the live game data (the thieves
 * are not on our own server most of the time). It is `src/index.js` unchanged, with three things around it:
 *
 *  - `fetch` answers the tracker's map (`/api/map`) with test/fixtures/map-88.json moved to the present (`mapAt`) and its map update status
 *    (`/api/map/update/status`) with an idle one; every other call to the tracker (the key API: profiles, squads, arena) fails as if it
 *    were down; anything else goes out as it is;
 *  - the player's own profile is seeded once (the Plunder Watch's `me`: server 88, alliance AP3X, a place near the middle of the map),
 *    which is what makes server 88 the home server and AP3X "our alliance", as in the fixture;
 *  - the command line starts it with `SERVER` = 88 and a database of its own (`.wrangler/mock`), so the normal `npm run dev` is not touched.
 *
 * Like the real entry it exports its handlers and nothing else (Cloudflare refuses to start a Worker otherwise).
 */
import { getDoc, putDoc } from '../src/db.js';
import worker from '../src/index.js';
import { SITE } from '../src/tracker/client.js';
import { entryFromProfile } from '../src/tools/plunder/watchlist.js';
import fixture from '../test/fixtures/map-88.json';
import { mapAt, updateStatus } from './mock-map.js';

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : (input.url ?? String(input)));
    if (url.origin !== SITE) return realFetch(input, init);
    if (url.pathname === '/api/map') return Response.json(mapAt(fixture, Date.now()));
    if (url.pathname === '/api/map/update/status') return Response.json(updateStatus());
    console.warn(`mock: the tracker's ${url.pathname} is not mocked (answered 503)`);
    return Response.json({ error: 'mock' }, { status: 503 });
};

let seeded = false;
/** Gives the Plunder Watch a profile to read the home server and alliance from, once, unless it has one. */
async function seed(env) {
    if (seeded) return;
    seeded = true;
    if ((await getDoc(env.DB, 'plunder', 'state'))?.me) return;
    const me = entryFromProfile({ uid: 'mock', nick: 'Mock Player', union_abbr: 'AP3X', sid: 88, x: 480, y: 440, power: 100_000_000 }, null, new Date());
    await putDoc(env.DB, 'plunder', 'state', { me, meName: 'Mock Player', targets: {}, refreshedAt: new Date().toISOString(), lastAttemptAt: null });
}

export default {
    async fetch(request, env) {
        await seed(env);
        return worker.fetch(request, env);
    },
};
