/**
 * Caravan Rides, the pure part: what is read of a trip of the tracker's alliance caravan history (`GET /v1/alliances/<id>/caravans/history`, fields in
 * `tracker_api/openapi.json`, `AllianceCaravan`) and the statements that keep it. No fetch here.
 *
 * A player is their uid (the tracker's `player_id`, the same number as `uid` in the player routes), never their name. A trip becomes one `caravan_rides`
 * row and one `caravan_riders` row per person on it: the coachman, the guest (`vip` or `guard`) and every passenger with the number of their wagon.
 *
 * The rows are read leniently, though the real shape is known (one answer, 2026-12-30): `guard_squad_power` is a list of numbers (a number or a list of
 * `{ power }` are taken too), the loot an object of item keys to amounts (kept as sent, never read). A trip without an id, a departure or a coachman can't be kept
 * (`readRide` gives null); a page of trips of which none could be read is `upstream_changed`, never "no trips".
 */

const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const whole = (value) => (Number.isInteger(value) ? value : null);
const words = (value) => (typeof value === 'string' ? value : '');
const array = (value) => (Array.isArray(value) ? value : []);

/** Someone on a trip (`{ player_id, name, level, power }`) as a rider row, or null without a whole `player_id`. */
function riderOf(entry, role, wagon = null) {
    const uid = whole(entry?.player_id);
    if (uid === null) return null;
    return { uid, role, wagon, name: words(entry.name), level: whole(entry.level), power: number(entry.power) };
}

/** The power of each guard squad as the trip lists it: `[]` where it lists none. A number, a list of numbers or a list of `{ power }` are read. */
export function guardSquads(value) {
    const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
    return list.map((entry) => number(typeof entry === 'object' && entry !== null ? entry.power : entry)).filter((power) => power !== null);
}

/**
 * One trip of the history as `{ id, allianceId, server, golden, departedAt, arrivesAt, passengerCount, timesPlundered, guardPower, updatedAt,
 * squads, plunders, riders }`, or null where it lacks its id, its departure or its coachman. `guardPower` is the sum of the guard squads (null without any),
 * `plunders` are the tracker's `{ at, uid, name, tag, server, won, loot }`, `riders` everybody on it (`riderOf`).
 */
export function readRide(row) {
    const id = typeof row?.id === 'string' && row.id ? row.id : null;
    const departedAt = number(row?.departed_at);
    const coachman = riderOf(row?.coachman, 'coachman');
    if (id === null || departedAt === null || coachman === null) return null;
    const riders = [coachman];
    const guest = row.guest && (row.guest.role === 'vip' || row.guest.role === 'guard') ? riderOf(row.guest, row.guest.role) : null;
    if (guest) riders.push(guest);
    for (const wagon of array(row.wagons)) {
        for (const passenger of array(wagon?.passengers)) {
            const rider = riderOf(passenger, 'passenger', whole(wagon.wagon));
            if (rider) riders.push(rider);
        }
    }
    const squads = guardSquads(row.guard_squad_power);
    return {
        id,
        allianceId: whole(row.alliance_id),
        server: whole(row.server),
        golden: row.type === 'golden',
        departedAt: Math.floor(departedAt),
        arrivesAt: number(row.arrives_at) === null ? null : Math.floor(row.arrives_at),
        passengerCount: whole(row.passenger_count),
        timesPlundered: whole(row.times_plundered),
        guardPower: squads.length ? squads.reduce((sum, power) => sum + power, 0) : null,
        updatedAt: number(row.updated_at),
        squads,
        plunders: array(row.plunders).map((plunder) => ({
            at: number(plunder?.at),
            uid: whole(plunder?.player_id),
            name: words(plunder?.name),
            tag: words(plunder?.alliance_tag),
            server: whole(plunder?.server),
            won: plunder?.won === true,
            loot: plunder?.loot ?? null, // as sent: its shape isn't known
        })),
        riders,
    };
}

/**
 * A history page as `{ rides, nextBefore }` (`nextBefore` null on the last page), or null where it isn't one, or where it lists trips and none of them could
 * be read.
 */
export function readHistory(body) {
    if (!Array.isArray(body?.caravans)) return null;
    const rides = body.caravans.map(readRide).filter(Boolean);
    if (body.caravans.length && !rides.length) return null;
    return { rides, nextBefore: number(body.next_before) };
}

const KEEP_RIDE = `INSERT INTO caravan_rides (id, alliance_id, server, type, departed_at, arrives_at, passenger_count, times_plundered, guard_power, updated_at, json)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
    ON CONFLICT (id) DO UPDATE SET alliance_id = excluded.alliance_id, server = excluded.server, type = excluded.type, departed_at = excluded.departed_at,
        arrives_at = excluded.arrives_at, passenger_count = excluded.passenger_count, times_plundered = excluded.times_plundered,
        guard_power = excluded.guard_power, updated_at = excluded.updated_at, json = excluded.json`;

// the riders of one trip in one statement (a trip is about 30 people, a first run about 150 trips: a statement each would be too many)
const KEEP_RIDERS = `INSERT INTO caravan_riders (ride_id, uid, role, wagon, name, level, power, departed_at)
    SELECT ?1, json_extract(value, '$.uid'), json_extract(value, '$.role'), json_extract(value, '$.wagon'), json_extract(value, '$.name'),
        json_extract(value, '$.level'), json_extract(value, '$.power'), ?2
    FROM json_each(?3) WHERE true
    ON CONFLICT (ride_id, role, uid) DO NOTHING`; // a rider already kept writes nothing (nobody changes wagon after departure)

// the riders of a trip the tracker doesn't list any more (a read can drop one); the same trip read again keeps all the others untouched
const DROP_RIDERS = `DELETE FROM caravan_riders WHERE ride_id = ?1 AND NOT EXISTS (
    SELECT 1 FROM json_each(?2) WHERE json_extract(value, '$.role') = caravan_riders.role AND json_extract(value, '$.uid') = caravan_riders.uid)`;

/**
 * The statements that keep a trip: its row, then its riders brought up to date (the same trip read again, with the plunders that came since, gives the same
 * riders, which then write nothing). Run them in a `batch()`.
 */
export function rideStatements(db, ride) {
    const extra = JSON.stringify({ squads: ride.squads, plunders: ride.plunders });
    return [
        db
            .prepare(KEEP_RIDE)
            .bind(ride.id, ride.allianceId ?? 0, ride.server, ride.golden ? 'golden' : 'regular', ride.departedAt, ride.arrivesAt, ride.passengerCount, ride.timesPlundered, ride.guardPower, ride.updatedAt, extra),
        db.prepare(DROP_RIDERS).bind(ride.id, JSON.stringify(ride.riders)),
        db.prepare(KEEP_RIDERS).bind(ride.id, ride.departedAt, JSON.stringify(ride.riders)),
    ];
}
