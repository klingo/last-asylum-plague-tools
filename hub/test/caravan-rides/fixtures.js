/** Made-up trips in the shape of the tracker's alliance caravan history (names, ids and tags are invented). */
export const ALLIANCE_ID = 20000001;

const person = (uid, name, extra = {}) => ({ player_id: uid, name, level: 25, power: 40_000_000 + uid, ...extra });

/**
 * A trip: `n` makes its id and departure (a minute apart from 2026-12-20 12:00 UTC upwards), `coachman` / `guest` / `wagons` (`[[uid, name], ...]` each) and
 * `extra` are what differs.
 */
export function trip(n, { golden = false, coachman = [100, 'Coach'], guest = [200, 'Guard', 'guard'], wagons = [[[301, 'Rider One'], [302, 'Rider Two']], [[303, 'Rider Three']]], extra = {} } = {}) {
    const departed = Date.parse('2026-12-20T12:00:00Z') / 1000 + n * 60;
    return {
        id: `${ALLIANCE_ID}_${departed * 1000 + 949}`,
        alliance_id: ALLIANCE_ID,
        server: 127,
        status: 'completed',
        type: golden ? 'golden' : 'regular',
        departed_at: departed,
        arrives_at: departed + 7200,
        coachman: person(...coachman),
        guest: guest ? { role: guest[2], player_id: guest[0], name: guest[1] } : null,
        wagons: wagons.map((passengers, i) => ({ wagon: i + 1, passengers: passengers.map(([uid, name]) => person(uid, name)), loot: {}, plundered_loot: {} })),
        passenger_count: wagons.flat().length,
        loot: {},
        plundered_loot: {},
        times_plundered: 0,
        plunders: [],
        guard_squad_power: [60_000_000, 40_000_000],
        updated_at: departed + 7500,
        ...extra,
    };
}

/**
 * The key API as the job sees it: our alliance's roster (`/v1/alliances/127/SoIM`) and the history route, answered from `pages` (the first page, the one for
 * `before=<its next_before>`, ...), or from `history` where it is a status / `{ status, body }`. `calls` records the paths with their queries.
 */
export function caravanApi({ pages = [[]], history, roster = { union_id: ALLIANCE_ID, abbr: 'SoIM', members: [] } } = {}) {
    const api = { calls: [] };
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'x-ratelimit-remaining': '1000' } });
    globalThis.fetch = async (url) => {
        const { pathname, search, searchParams } = new URL(url);
        api.calls.push(pathname + search);
        if (pathname === '/v1/alliances/127/SoIM') return reply(200, roster);
        if (pathname === `/v1/alliances/${ALLIANCE_ID}/caravans/history`) {
            if (history) return reply(history.status ?? 200, history.body ?? history);
            const index = searchParams.has('before') ? Number(searchParams.get('before')) : 0; // `before` is the number of the next page here
            const last = index >= pages.length - 1;
            return reply(200, { alliance: { id: ALLIANCE_ID, server: 127, tag: 'SoIM', name: 'Alliance' }, caravans: pages[index] ?? [], next_before: last ? null : index + 1, records_start: 1 });
        }
        return reply(404, {});
    };
    return api;
}
