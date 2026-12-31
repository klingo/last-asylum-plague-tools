/**
 * `npm run dev:mock`: the hub's Worker with the tracker replaced by a mock, to try the map pages without the live game data (the thieves
 * are not on our own server most of the time). It is `src/index.js` unchanged, with three things around it:
 *
 *  - `fetch` answers the key API's map (`/v1/map/<server>`) with test/fixtures/map-88.json moved to the present (`mapAt`), its scans
 *    (`POST /v1/map/<server>/update` and `GET /v1/map/jobs/<id>`: 30 seconds, ten minutes between two, `mockScans`) and the world ranks' two
 *    routes (`/api/servers` and `/api/servers/catalog/{sid}/ranks`: servers 88, 127 and 128 with made-up players, `mockServers` / `mockRanks`);
 *    every other call to the tracker (the key API: profiles, squads, arena) fails as if it were down; anything else goes out as it is;
 *  - the player's own profile is seeded once (the Plunder Watch's `me`: server 88, alliance AP3X, a place near the middle of the map),
 *    which is what makes server 88 the home server and AP3X "our alliance", as in the fixture, and the world rank sweep is run for the last
 *    three days (the real job, on the mock servers), so that the World ranks page has data and a history at once, and the Squad ranking gets
 *    40 made-up players with 30 days of squads (`mockSquads`, written straight into the database as the job would have: the tracker's player
 *    routes stay down, so the job itself finds nothing to read), and Player Watch is switched on with six players of the map's fixture, their readings and gatherings (the map's `resources`: herbs, grain and timber, diamonds, and one gatherer who isn't watched) already kept as a tick would have, so the page shows them at once (the
 *    tracker's player routes being down, adding one on the page fails: a firing of an odd minute, `/cdn-cgi/handler/scheduled?time=<seconds>`, runs its tick);
 *  - the Territory Plan's recent changes are seeded too (`mockChanges`: 26 older ones, and a snapshot that differs from the made-up territories in three tiles, so that the first map read finds three more) while no change is stored;
 *  - the Caravan Rides page gets 40 made-up trips over 20 days (`mockTrips`, written straight into the database as the job would have: the tracker's history route stays down);
 *  - `--var MOCK_NO_TERRITORIES:1` makes the map's `mechs` list empty, as the live tracker's was for server 127 (the Territory Plan then has only hand-made owners);
 *  - the command line starts it with `SERVER` = 88, a made-up key (the map is a key API route) and a database of its own
 *    (`.wrangler/mock`), so the normal `npm run dev` is not touched. The passwords are the ones of `.dev.vars`.
 *
 * Like the real entry it exports its handlers and nothing else (Cloudflare refuses to start a Worker otherwise).
 */
import { getDoc, latestDocs, putDoc, putStatement } from '../src/db.js';
import worker from '../src/index.js';
import { tick as ranksTick } from '../src/tools/ranks/job.js';
import { API, SITE } from '../src/tracker/client.js';
import { entryFromProfile } from '../src/tools/plunder/watchlist.js';
import fixture from '../test/fixtures/map-88.json';
import { changeRowId } from '../src/tools/territory/changes.js';
import { findWatched, readingOfPlayer } from '../src/tools/playerwatch/detect.js';
import { mapAt, mockChanges, mockRanks, mockScans, mockServers, watchedCities } from './mock-map.js';
import { caravanRideStatements } from './mock-caravan-rides.js';
import { mockSquads } from './mock-squads.js';

const realFetch = globalThis.fetch;
let noTerritories = false; // `MOCK_NO_TERRITORIES`: the tracker lists no territories (set from the environment on each request)
let daysAgo = 0; // the day the world rank sweep is being seeded for: this many days back
const scans = mockScans();
const respond = ({ status, body }) => Response.json(body, { status });
/** The mock's answer of the key API's map routes, or null for any other path. */
function keyApi(url, method) {
    const now = Date.now();
    const map = /^\/v1\/map\/(\d+)$/.exec(url.pathname);
    if (map && method === 'GET') {
        const kid = Number(map[1]); // every server shows the fixture's map, under its own number, its residents (but our alliance's) as that server's
        const answer = { ...mapAt(fixture, now, url.searchParams.get('layers') ?? '', scans.scanAge(kid, now, fixture.age_sec)), server: kid };
        if (noTerritories && answer.mechs) answer.mechs = [];
        if (answer.cities) answer.cities = answer.cities.map((city) => (city.home_server === fixture.server && city.alliance_tag !== 'AP3X' ? { ...city, home_server: kid } : city));
        return Response.json(answer);
    }
    const start = /^\/v1\/map\/(\d+)\/update$/.exec(url.pathname);
    if (start && method === 'POST') return respond(scans.start(Number(start[1]), now));
    const job = /^\/v1\/map\/jobs\/(\d+)$/.exec(url.pathname);
    return job && method === 'GET' ? respond(scans.job(Number(job[1]), now)) : null;
}

globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : (input.url ?? String(input)));
    if (url.origin === API) return keyApi(url, init?.method ?? 'GET') ?? Response.json({ error: 'mock' }, { status: 503 });
    if (url.origin !== SITE) return realFetch(input, init);
    if (url.pathname === '/api/servers') return Response.json(mockServers());
    const ranks = /^\/api\/servers\/catalog\/(\d+)\/ranks$/.exec(url.pathname);
    if (ranks) return Response.json(mockRanks(Number(ranks[1]), daysAgo));
    console.warn(`mock: the tracker's ${url.pathname} is not mocked (answered 503)`);
    return Response.json({ error: 'mock' }, { status: 503 });
};

let seeded = false;
/** Gives the Plunder Watch a profile to read the home server and alliance from, the Caravan Rides page its trips, Player Watch its list, the Territory Plan its recent changes, the Squad ranking its players (again each day, so they stay current) and the World ranks page its sweeps, once, unless they are there. */
async function seed(env) {
    if (seeded) return;
    seeded = true;
    if (!(await getDoc(env.DB, 'plunder', 'state'))?.me) {
        const me = entryFromProfile({ uid: 'mock', nick: 'Mock Player', union_abbr: 'AP3X', sid: 88, x: 480, y: 440, power: 100_000_000 }, null, new Date());
        await putDoc(env.DB, 'plunder', 'state', { me, meName: 'Mock Player', targets: {}, refreshedAt: new Date().toISOString(), lastAttemptAt: null });
    }
    if (!(await getDoc(env.DB, 'playerwatch', 'list'))) {
        const watched = watchedCities(fixture);
        await putDoc(env.DB, 'playerwatch', 'list', { active: true, players: Object.fromEntries(watched.map((city) => [String(city.player_id), { name: city.name, addedAt: new Date().toISOString() }])) });
    }
    // what the tick would have kept after one scan: the watched players' readings and their gatherings (`findWatched` of the mock map, the real code), so the page shows them
    // without a firing of the cron; an older mock database with readings but no gatherings gets the gatherings added
    const list = await getDoc(env.DB, 'playerwatch', 'list');
    const seen = await getDoc(env.DB, 'playerwatch', 'seen');
    if (list && !seen?.gathers) {
        const nowMs = Date.now();
        const uids = Object.keys(list.players);
        const view = findWatched(mapAt(fixture, nowMs, 'cities,resources', 600), nowMs, uids); // scanned ten minutes ago
        const gathers = Object.fromEntries(uids.map((uid) => [uid, view.gathers.filter((gather) => gather.uid === uid)]));
        const readings = Object.fromEntries(view.players.map((player) => [player.id, readingOfPlayer(player, view)]));
        await putDoc(env.DB, 'playerwatch', 'seen', seen ? { ...seen, gathers } : { kid: view.kid, scanAt: view.scanAt, bounds: view.bounds, lastScanAt: view.scanAt, players: readings, gathers, checked: {}, announced: null, stalledAt: null, since: null });
    }
    if (!env.MOCK_NO_TERRITORIES && (await latestDocs(env.DB, 'territory_change', 1)).length === 0) {
        const { snapshot, changes } = mockChanges(Date.now(), Number(env.SERVER));
        await env.DB.batch([...changes.map((change) => putStatement(env.DB, 'territory_change', changeRowId(change), change)), putStatement(env.DB, 'territory', 'snapshot', snapshot)]);
    }
    if (!(await env.DB.prepare('SELECT 1 AS found FROM caravan_rides LIMIT 1').first())) await env.DB.batch(caravanRideStatements(env.DB, Date.now()));
    if ((await getDoc(env.DB, 'squads', 'meta'))?.date !== new Date().toISOString().slice(0, 10)) {
        const { players, meta } = mockSquads(new Date(), { server: Number(env.SERVER), alliance: env.ALLIANCE });
        await env.DB.batch([...players.map(({ uid, text }) => putStatement(env.DB, 'squad_players', uid, text)), putStatement(env.DB, 'squads', 'meta', meta)]);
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
        noTerritories = Boolean(env.MOCK_NO_TERRITORIES);
        await seed(env);
        return worker.fetch(request, env);
    },
    async scheduled(event, env, ctx) {
        noTerritories = Boolean(env.MOCK_NO_TERRITORIES);
        await seed(env);
        return worker.scheduled(event, env, ctx);
    },
};
