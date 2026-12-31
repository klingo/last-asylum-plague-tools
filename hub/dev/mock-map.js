// The pieces of `npm run dev:mock` that are plain functions (dev/mock-worker.js is the Worker that uses them): the key API's map and map
// scans as the mock answers them. The map is test/fixtures/map-88.json moved to the present: every time in it is shifted by the same amount,
// so it looks as it did when it was taken (its thieves have the same time left) however old the file gets.

import { allianceByTag } from '../public/territory/alliances.js';

// The tracker's two rules, as the real ones: a key starts one scan per ten minutes across all servers, and a kingdom is scanned at most every five.
const KEY_COOLDOWN_MS = 600_000;
const KINGDOM_GAP_MS = 300_000;
// A mock scan's phases, in seconds after it was asked: queued, logging in, scanning, saving, done.
const SCAN_PHASES = [4, 8, 26, 30];

/** The id of the alliance with this tag as the mock gives it: the listed alliance's own (so the ids are the live ones), `null` for nobody. */
const idOf = (tag) => (tag ? (allianceByTag(tag)?.id ?? 1) : null);

/** A few territories for the Territory Plan, made up (in the shape of the live `mechs` rows): x, y, holder's tag ('' for nobody), level and, where there is one, the hours of protection left. */
const MOCK_TERRITORIES = [
    [962, 337, 'SoIM', 1],
    [887, 337, 'SoIM', 2],
    [962, 412, 'SoIM', 1, 54],
    [887, 412, 'SoIM', 2],
    [962, 187, 'WINK', 1],
    [887, 262, 'WINK', 2, 30.5],
    [812, 262, 'FLOK', 3],
    [737, 337, 'NSK', 4, 5],
    [812, 337, '', 3, 80],
    [812, 187, '', 3, 0.5],
    [962, 662, 'VCS', 1],
    [37, 187, 'VXTR', 1],
];

/**
 * The Territory Plan's changes as the mock seeds them (`src/tools/territory/changes.js`): the snapshot, a map of `kid`'s six hours ago that differs from
 * `MOCK_TERRITORIES` in three tiles (962:412 was FLOK's, 812:337 was NSK's, 962:187 was nobody's), so that the first read of the mock map finds three real changes
 * (a take from another alliance, an abandon, a take from nobody), and `changes`, 26 older ones made up for the list's history (6 hours to 12 days back, one every
 * 11 hours or so, newest first), enough for "Show more".
 */
export function mockChanges(nowMs, kid) {
    const H = 3_600_000;
    const was = { '962:412': 'FLOK', '812:337': 'NSK', '962:187': '' };
    const tags = Object.fromEntries(MOCK_TERRITORIES.map(([x, y, tag]) => [`${x}:${y}`, was[`${x}:${y}`] ?? tag.toUpperCase()]));
    const places = MOCK_TERRITORIES.map(([x, y]) => `${x}:${y}`);
    const ids = Object.fromEntries(Object.entries(tags).map(([place, tag]) => [place, idOf(tag)]));
    const alliances = ['SOIM', 'WINK', 'FLOK', 'NSK', 'VCS', 'VXTR'];
    const changes = Array.from({ length: 26 }, (_, i) => {
        const hoursAgo = 7 + i * 11 + (i % 3);
        const tag = alliances[(i * 5) % alliances.length];
        const kind = i % 4 === 1 ? 'abandon' : 'take';
        const from = kind === 'take' && i % 3 === 0 ? alliances[(i * 5 + 2) % alliances.length] : null;
        return { id: places[(i * 7) % places.length], kind, tag, from, aid: idOf(tag), fromAid: idOf(from), at: nowMs - hoursAgo * H, since: nowMs - (hoursAgo + 6) * H };
    });
    return { snapshot: { kid, scanAt: nowMs - 6 * H, tags, ids }, changes };
}

/** Every layer of the key API's map, in the order the tracker lists them (what `GET /v1/map/<server>` without `layers` answers). */
const ALL_LAYERS = ['cities', 'resources', 'thieves', 'caravans', 'mechs', 'royal_city'];

/** The players Player Watch's mock list holds: six of the fixture's own residents (dev/mock-worker.js seeds the list from them, `mockResources` lets some of them gather). */
export const watchedCities = (fixture) => fixture.cities.filter((city) => city.home_server === fixture.server).slice(0, 8).filter((_, i) => i !== 4 && i !== 5);

/**
 * The mock's `resources` layer in the shape of the live rows (`MapResource` in tracker_api/openapi.json): 24 made-up fields nobody gathers on and the gatherings of
 * the watched players: one gathers herbs, one grain and timber (the timber nearly done), one diamonds (the live answer had no diamond mine, so its `type` here is
 * a guess), and a player who isn't watched herbs too (Player Watch must leave it out). `scannedAt` is the scan's time in Unix seconds, the gatherings started
 * hours before it.
 */
function mockResources(fixture, scannedAt) {
    const [first, second, third] = watchedCities(fixture);
    const other = fixture.cities.find((city) => city.home_server === fixture.server && !watchedCities(fixture).includes(city));
    const spot = (city, dx, dy) => ({ x: Math.min(999, Math.max(1, city.x + dx)), y: Math.min(999, Math.max(1, city.y + dy)) });
    const free = ['food', 'wood', 'iron'];
    const nodes = Array.from({ length: 24 }, (_, i) => ({
        x: 40 + ((i * 197) % 900),
        y: 60 + ((i * 331) % 880),
        resource_id: [101, 201, 301][i % 3] + (i % 10),
        type: free[i % 3],
        level: (i % 10) + 1,
        capacity: 135_000 * ((i % 10) + 1),
        amount: 135_000 * ((i % 10) + 1),
        gatherer: null,
        gather_per_hour: 0,
        gather_started_at: null,
    }));
    const gathered = (city, row, perHour, hoursAgo, at) => ({
        ...spot(city, ...at),
        ...row,
        capacity: row.amount,
        gatherer: { player_id: city.player_id, name: city.name },
        gather_per_hour: perHour,
        gather_started_at: Math.round(scannedAt - hoursAgo * 3600),
    });
    return [
        ...nodes,
        gathered(first, { resource_id: 308, type: 'iron', level: 8, amount: 675_000 }, 181_439, 1, [55, -40]),
        gathered(second, { resource_id: 110, type: 'food', level: 10, amount: 2_160_000 }, 426_600, 0.5, [-60, 35]),
        gathered(second, { resource_id: 206, type: 'wood', level: 6, amount: 810_000 }, 162_000, 4.7, [40, 70]),
        gathered(third, { resource_id: 501, type: 'diamond', level: 3, amount: 100_000 }, 25_000, 1, [-45, -50]),
        gathered(other, { resource_id: 305, type: 'iron', level: 5, amount: 337_500 }, 150_119, 0.2, [70, 30]),
    ];
}

/**
 * The fixture as `GET /v1/map/88?layers=` answers it at `nowMs`: only the layers asked for (a comma list; none means all of them, `alliances` comes with
 * `cities`), the tracker's own clock at `nowMs` and every thief's and caravan's time moved by the age of the fixture. `scanAgeSec` is how old
 * the scan is (the fixture's own where not given).
 */
export function mapAt(fixture, nowMs, layers = '', scanAgeSec = fixture.age_sec) {
    const delta = nowMs / 1000 - (fixture.scanned_at + fixture.age_sec);
    const asked = layers ? layers.split(',') : ALL_LAYERS;
    const map = {
        quota: { limit: 2000, used: 1, remaining: 1999, patron: true, pro: true, resets: '00:00 UTC' },
        server: fixture.server,
        server_name: fixture.server_name,
        scanned_at: nowMs / 1000 - scanAgeSec,
        age_sec: scanAgeSec,
        bounds: fixture.bounds,
        layers: asked,
    };
    if (asked.includes('cities')) Object.assign(map, { cities: fixture.cities, alliances: fixture.alliances });
    if (asked.includes('thieves')) map.thieves = fixture.thieves.map((t) => ({ ...t, leaves_at: t.leaves_at + delta, protected_until: t.protected_until + delta }));
    if (asked.includes('mechs')) map.mechs = MOCK_TERRITORIES.map(([x, y, tag, level, hours]) => ({
            name: 'Territory',
            level,
            x,
            y,
            state: tag ? (hours ? 'occupied_protected' : 'occupied') : hours ? 'protected' : 'open',
            alliance: tag ? { id: idOf(tag), tag, name: 'Made-up ' + tag, server: fixture.server } : null,
            protected_until: hours ? Math.round(nowMs / 1000 + hours * 3600) : null,
        }));
    if (asked.includes('royal_city')) map.royal_city = { x: 500, y: 500, alliance: { id: idOf('FLOK'), tag: 'FLOK', name: 'Made-up FLOK', server: fixture.server }, king: { name: 'Made-up king' } };
    if (asked.includes('resources')) map.resources = mockResources(fixture, map.scanned_at);
    if (asked.includes('caravans')) map.caravans = fixture.caravans.map((c) => ({ ...c, departed_at: c.departed_at + delta, arrives_at: c.arrives_at + delta }));
    return map;
}

/**
 * The mock's map scans: `start` answers like `POST /v1/map/<kid>/update` (a job, or the cooldown of ten minutes per server), `job` like
 * `GET /v1/map/jobs/<id>` (a scan takes 30 seconds: queued, logging in, scanning with a percentage, saving, done), `scanAge` how old the
 * map of a server is after the scans that finished (the `fallback` where none has).
 */
export function mockScans() {
    const jobs = new Map();
    const lastStart = new Map(); // a kingdom's last scan
    let lastKeyStart = -Infinity; // the key's last scan, of any server
    let next = 36_500;
    return {
        start(kid, nowMs) {
            const sinceKingdom = nowMs - (lastStart.get(kid) ?? -Infinity);
            if (sinceKingdom < KINGDOM_GAP_MS) return { status: 200, body: { fresh: true, next_update_after_sec: Math.ceil((KINGDOM_GAP_MS - sinceKingdom) / 1000) } };
            const since = nowMs - lastKeyStart;
            if (since < KEY_COOLDOWN_MS) return { status: 429, body: { detail: { error: 'update_cooldown', retry_after_sec: Math.ceil((KEY_COOLDOWN_MS - since) / 1000) } } };
            const id = next++;
            jobs.set(id, { kid, startedAt: nowMs });
            lastStart.set(kid, nowMs);
            lastKeyStart = nowMs;
            return { status: 202, body: { job_id: id, status: 'queued', queue_position: 1, eta_sec: 30, joined: false } };
        },
        job(id, nowMs) {
            const job = jobs.get(id);
            if (!job) return { status: 404, body: { detail: { error: 'job_not_found' } } };
            const seconds = (nowMs - job.startedAt) / 1000;
            const phase = SCAN_PHASES.findIndex((end) => seconds < end);
            const status = ['queued', 'logging_in', 'scanning', 'saving', 'done'][phase < 0 ? 4 : phase];
            const scanned = ((seconds - SCAN_PHASES[1]) / (SCAN_PHASES[2] - SCAN_PHASES[1])) * 100;
            const pct = status === 'scanning' ? Math.round(scanned) : status === 'queued' || status === 'logging_in' ? 0 : 100;
            return { status: 200, body: { status, progress_pct: pct, queue_position: status === 'queued' ? 1 : null, eta_sec: Math.max(0, Math.round(30 - seconds)), poll_after_ms: 1000 } };
        },
        scanAge(kid, nowMs, fallback) {
            const done = [...jobs.values()].filter((job) => job.kid === kid && nowMs - job.startedAt >= SCAN_PHASES[3] * 1000);
            return done.length ? (nowMs - (Math.max(...done.map((job) => job.startedAt)) + SCAN_PHASES[3] * 1000)) / 1000 : fallback;
        },
    };
}

/** The mock's servers for the world ranks: the home server (88, the map fixture's) and two stronger / weaker ones, with the power of their best player. */
const MOCK_TOPS = { 88: 1_000_000_000, 127: 1_600_000_000, 128: 1_300_000_000 };

/** The server list the mock answers (`GET /api/servers`). */
export const mockServers = () => ({ world: [1, 1000], servers: Object.keys(MOCK_TOPS).map((sid) => ({ sid: Number(sid), n: 100, minx: 2, maxx: 998, miny: 2, maxy: 998 })), default_sid: 1 });

/**
 * A server's boards as the mock answers `GET /api/servers/catalog/{sid}/ranks`: 100 made-up players on each player board, their scores
 * falling in a straight line from the server's top (the sanctuary level in steps of four players, so places tie), the first six of server 88
 * in the mock's alliance, AP3X. `daysAgo` lets server 88's scores be a little lower, for the history. Only the fields the hub keeps are there.
 */
export function mockRanks(sid, daysAgo = 0) {
    const top = MOCK_TOPS[sid] * (sid === 88 ? 1 - 0.015 * daysAgo : 1);
    const board = (id, slug, label, score) => ({
        id,
        slug,
        label,
        alliance: false,
        pulled_at: Date.now() / 1000,
        rows: Array.from({ length: 100 }, (_, i) => ({
            rank: i + 1,
            id: 100_000_000_000 + sid * 1000 + i + 1,
            name: `Player ${sid}-${i + 1}`,
            score: String(Math.round(score(i))),
            abbr: sid === 88 && i < 6 ? 'AP3X' : 'MOCK',
            avatar_url: `https://avatars.example.test/${100_000_000_000 + sid * 1000 + i + 1}.jpg`,
        })),
    });
    const line = (scale) => (i) => (top * scale * (100 - i)) / 100;
    const level = (i) => 35 - Math.floor(i / 4) - (sid === 88 ? 3 : 0);
    return {
        sid,
        boards: [board(1, 'power', 'Power', line(1)), board(2, 'kills', 'Kills', line(0.5)), board(17, 'heroes', 'Hero power', line(0.7)), board(3, 'castle', 'Castle level', level)],
        cached: true,
        stale: false,
    };
}
