// The pieces of `npm run dev:mock` that are plain functions (dev/mock-worker.js is the Worker that uses them): the tracker's map and
// map-update status as the mock answers them. The map is test/fixtures/map-88.json moved to the present: every time in it is shifted by
// the same amount, so it looks as it did when it was taken (its thieves have the same time left) however old the file gets.

/** The fixture as the tracker would answer it at `nowMs`: the map's clock, the scan and every thief's and caravan's times moved by the age of the fixture. */
export function mapAt(fixture, nowMs) {
    const delta = nowMs - fixture.server_ms;
    const move = (row, indexes) => row.map((value, i) => (indexes.includes(i) ? value + delta : value));
    return {
        ...fixture,
        server_ms: nowMs,
        stats: { ...fixture.stats, last_updated_at: fixture.stats.last_updated_at + delta / 1000 },
        thieves: fixture.thieves.map((row) => move(row, [3, 4])), // gone at, spawned at
        escorts: fixture.escorts.map((row) => move(row, [11, 12, 13])), // left, arrives, updated
    };
}

/** The status of a server's map update: nothing running, no cooldown (the page shows its link to the tracker's own button). */
export const updateStatus = () => ({
    updates_paused: false,
    game_outage: false,
    job: null,
    queue_position: null,
    queue_length: 0,
    cooldown_remaining_sec: 0,
    cooldown_total_sec: 1800,
});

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
