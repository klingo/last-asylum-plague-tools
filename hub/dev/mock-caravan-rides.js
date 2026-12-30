// The Caravan Rides page's data as `npm run dev:mock` seeds it (dev/mock-worker.js is the Worker that uses it): made-up trips in the shape of the tracker's
// alliance caravan history (`mockTrips`), written the way the daily job writes them (`rideStatements`), 40 trips over the last 20 days with golden and regular
// ones, a guard or a VIP, four or five wagons of six passengers, and plunders from other servers. Deterministic: the same people every time, only the dates move.
import { readRide, rideStatements } from '../src/tools/caravan-rides/caravan-rides.js';

const NAMES = ['Aldric', 'Brynja', 'Cassian', 'Dorothea', 'Edmund', 'Fenna', 'Gideon', 'Hallie', 'Ivor', 'Jessamy', 'Kestrel', 'Lysander', 'Morwen', 'Nikolai', 'Orla', 'Percival', 'Quilla', 'Rowan', 'Sabine', 'Tobias', 'Ulrike', 'Vesper', 'Wendell', 'Xanthe', 'Yorick', 'Zelda', 'Ambrose', 'Beatrix', 'Caspian', 'Delphine'];
const THIEVES = [['Grim', 'RAID', 336], ['Shade', 'NYX', 118], ['Wolf', 'PACK', 336], ['Ash', '', 90]];

/** A small deterministic random generator (mulberry32): `next()` is in [0, 1). */
function generator(seed) {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let value = Math.imul(state ^ (state >>> 15), 1 | state);
        value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

// player_id: the uids of the mock squad players (dev/mock-squads.js), so that the coachman and the guest have their avatar
const person = (index) => ({
    player_id: 70_001 + index,
    name: NAMES[index % NAMES.length] + (index >= NAMES.length ? ` ${Math.floor(index / NAMES.length) + 1}` : ''),
    level: 20 + (index % 8),
    power: 20_000_000 + index * 1_300_000,
});

/** `count` trips of the alliance `allianceId`, the newest about two hours before `now`, as the tracker's history lists them (newest first). */
export function mockTrips(now, allianceId, count = 40) {
    const next = generator(7);
    const pick = (from, size) => from + Math.floor(next() * size);
    return Array.from({ length: count }, (_, i) => {
        const departed = Math.floor(now / 1000) - 2 * 3600 - Math.round(i * 11.5 * 3600 * (0.7 + next() * 0.6));
        const golden = next() < 0.3;
        const taken = new Set();
        const rider = (from, size) => {
            let index = pick(from, size);
            while (taken.has(index)) index = from + ((index - from + 1) % size);
            taken.add(index);
            return person(index);
        };
        const coachman = rider(0, 8);
        const guestIndex = pick(8, 8);
        taken.add(guestIndex);
        const guestPerson = person(guestIndex);
        const wagons = Array.from({ length: 4 + Math.floor(next() * 2) }, (_, w) => ({ wagon: w + 1, passengers: Array.from({ length: 6 }, () => rider(16, 40)), loot: {}, plundered_loot: {} }));
        const plunders = Array.from({ length: Math.floor(next() * (golden ? 3 : 2)) }, (_, p) => {
            const [name, tag, server] = THIEVES[(i + p) % THIEVES.length];
            return { at: departed + 1800 + p * 900, player_id: 800_000_000_000 + ((i + p) % THIEVES.length), name, alliance_tag: tag, server, won: next() < 0.75, loot: {} };
        });
        const guestRole = next() < 0.5 ? 'vip' : 'guard';
        return {
            id: `${allianceId}_${departed * 1000 + 321}`,
            alliance_id: allianceId,
            server: 88,
            status: 'completed',
            type: golden ? 'golden' : 'regular',
            departed_at: departed,
            arrives_at: departed + 7200,
            coachman,
            guest: next() < 0.9 ? { role: guestRole, player_id: guestPerson.player_id, name: guestPerson.name } : null,
            wagons,
            passenger_count: wagons.length * 6,
            times_plundered: plunders.filter((plunder) => plunder.won).length,
            plunders,
            guard_squad_power: guestRole === 'guard' ? [45_000_000 + pick(0, 30) * 1_000_000, 38_000_000 + pick(0, 30) * 1_000_000, 30_000_000 + pick(0, 30) * 1_000_000] : [],
            updated_at: departed + 7500,
        };
    });
}

/** The statements that write the trips into an empty database. */
export const caravanRideStatements = (db, now, allianceId = 20_000_001) => mockTrips(now, allianceId).flatMap((trip) => rideStatements(db, readRide(trip)));
