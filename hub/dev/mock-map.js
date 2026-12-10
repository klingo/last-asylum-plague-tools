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
