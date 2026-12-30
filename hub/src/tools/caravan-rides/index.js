/**
 * Caravan Rides, shown by `public/caravan-rides/`: our alliance's caravan trips as `job.js` keeps them (D1 tables `caravan_rides` and `caravan_riders`,
 * migration 0003). Both routes need the view password (they list members' names, and the names of the players of other servers who plundered).
 *
 *   GET /api/caravan-rides/recent   the newest `RECENT` trips (`limit`), each with its coachman, guest, passengers by wagon, guard squads and plunders, and `first`
 *                                   (the departure of the oldest trip kept, Unix seconds, null while there is none)
 *   GET /api/caravan-rides/stats    over every trip kept: per player (their uid, the name of their newest trip, their `avatar`) `rides` and `last`
 *                                   (their newest trip's departure), for `coachmen`, `guests` (VIP and Guard, with `vip` and `guard` counts apiece)
 *                                   and `passengers`; plus `first`
 *
 * The statistics' players, and the coachman and the guest of a trip, come with `avatar`, the picture link the squad snapshot keeps of an alliance member
 * (`documents` 'squad_players', read with `json_extract` so that no player file is parsed); null for somebody who isn't or is no longer in it. A trip's
 * passengers come without one.
 *
 * The statistics are one `GROUP BY` each in SQLite, so the Worker parses nothing; the page sorts.
 */
import { VIEW } from '../../auth.js';
import { fail, json } from '../../http.js';

export const RECENT = 14; // two weeks of trips (about one a day)

export const levelFor = () => VIEW;

const first = async (db) => (await db.prepare('SELECT MIN(departed_at) AS first FROM caravan_rides').first())?.first ?? null;

const person = (rider, avatars) => ({ uid: rider.uid, name: rider.name, level: rider.level, power: rider.power, ...(avatars ? { avatar: avatars.get(rider.uid) ?? null } : {}) });

/** `Map(uid > picture link)` of the alliance members that have one (the squad snapshot is about a hundred players). */
async function avatarsOf(db) {
    const { results } = await db.prepare("SELECT id, json_extract(json, '$.avatar_url') AS avatar FROM documents WHERE tool = 'squad_players'").all();
    return new Map(results.filter((row) => row.avatar).map((row) => [Number(row.id), row.avatar]));
}

async function recent(env) {
    const { DB } = env;
    const { results: rides } = await DB.prepare(
        'SELECT id, server, type, departed_at, arrives_at, passenger_count, times_plundered, guard_power, json FROM caravan_rides ORDER BY departed_at DESC, id DESC LIMIT ?1',
    )
        .bind(RECENT)
        .all();
    const { results: riders } = await DB.prepare(
        `SELECT ride_id, uid, role, wagon, name, level, power FROM caravan_riders
         WHERE ride_id IN (SELECT id FROM caravan_rides ORDER BY departed_at DESC, id DESC LIMIT ?1) ORDER BY wagon, name COLLATE NOCASE`,
    )
        .bind(RECENT)
        .all();
    const byRide = Map.groupBy(riders, (rider) => rider.ride_id);
    const avatars = await avatarsOf(DB);
    return json({
        first: await first(DB),
        limit: RECENT,
        rides: rides.map((ride) => {
            const on = byRide.get(ride.id) ?? [];
            const extra = JSON.parse(ride.json);
            const guest = on.find((rider) => rider.role === 'vip' || rider.role === 'guard');
            const coachman = on.find((rider) => rider.role === 'coachman');
            const wagons = Map.groupBy(on.filter((rider) => rider.role === 'passenger'), (rider) => rider.wagon);
            return {
                id: ride.id,
                golden: ride.type === 'golden',
                departedAt: ride.departed_at,
                arrivesAt: ride.arrives_at,
                passengerCount: ride.passenger_count,
                timesPlundered: ride.times_plundered,
                guardPower: ride.guard_power,
                squads: extra.squads ?? [],
                coachman: coachman ? person(coachman, avatars) : null,
                guest: guest ? { role: guest.role, ...person(guest, avatars) } : null,
                wagons: [...wagons].map(([wagon, passengers]) => ({ wagon, passengers: passengers.map((who) => person(who)) })).sort((a, b) => (a.wagon ?? 0) - (b.wagon ?? 0)),
                plunders: extra.plunders ?? [],
            };
        }),
    });
}

// `name` is the one of the newest trip: with a single MAX() in the query SQLite takes a bare column from the row that holds the maximum
const STATS = (roles, extra = '') =>
    `SELECT uid, name, COUNT(*) AS rides, MAX(departed_at) AS last${extra} FROM caravan_riders WHERE role IN (${roles})
     GROUP BY uid ORDER BY rides DESC, last DESC, uid`;

async function stats(env) {
    const { DB } = env;
    const avatars = await avatarsOf(DB);
    const rows = async (sql) => (await DB.prepare(sql).all()).results.map((row) => ({ ...row, avatar: avatars.get(row.uid) ?? null }));
    return json({
        first: await first(DB),
        coachmen: await rows(STATS("'coachman'")),
        guests: await rows(STATS("'vip', 'guard'", ", SUM(role = 'vip') AS vip, SUM(role = 'guard') AS guard")),
        passengers: await rows(STATS("'passenger'")),
    });
}

/** `/api/caravan-rides/<path>`. */
export async function handle(request, env, path) {
    if (request.method !== 'GET') return fail('not_found', 404);
    if (path === '/recent') return recent(env);
    if (path === '/stats') return stats(env);
    return fail('not_found', 404);
}
