import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardSquads, readHistory, readRide, rideStatements } from '../../src/tools/caravan-rides/caravan-rides.js';
import { fakeD1 } from '../d1.js';
import { trip } from './fixtures.js';

test('a trip is read with its coachman, guest, passengers by wagon, plunders and the sum of the guard squads', () => {
    const plunder = { at: 1766235000, player_id: 900, name: 'Thief', alliance_tag: 'XYZ', server: 336, won: true, loot: [{ item: 1, amount: 5 }] };
    const ride = readRide(trip(1, { golden: true, extra: { times_plundered: 2, plunders: [plunder, { ...plunder, won: false, player_id: 901 }] } }));
    assert.equal(ride.golden, true);
    assert.deepEqual([ride.passengerCount, ride.timesPlundered, ride.guardPower, ride.squads], [3, 2, 100_000_000, [60_000_000, 40_000_000]]);
    assert.deepEqual(ride.riders.map((rider) => [rider.uid, rider.role, rider.wagon]), [[100, 'coachman', null], [200, 'guard', null], [301, 'passenger', 1], [302, 'passenger', 1], [303, 'passenger', 2]]);
    assert.deepEqual(ride.plunders.map((p) => [p.uid, p.tag, p.server, p.won]), [[900, 'XYZ', 336, true], [901, 'XYZ', 336, false]]);
    assert.deepEqual(ride.plunders[0].loot, [{ item: 1, amount: 5 }]); // as sent
});

test('a player is their player_id: a name without one is not a rider, and a guest of an unknown role is left out', () => {
    const row = trip(1, { wagons: [[[301, 'A']], [[302, 'B']]] });
    row.wagons[0].passengers.push({ name: 'No id' });
    row.guest = { role: 'driver', player_id: 5, name: 'Odd' };
    assert.deepEqual(readRide(row).riders.map((rider) => rider.uid), [100, 301, 302]);
    assert.equal(readRide({ ...trip(1), guest: null }).riders.length, 4);
});

test('the guard squads are read as a number, a list of numbers or a list of { power }, and an empty one is no power at all', () => {
    assert.deepEqual(guardSquads(5), [5]);
    assert.deepEqual(guardSquads([1, 2]), [1, 2]);
    assert.deepEqual(guardSquads([{ power: 1 }, { power: 2 }, { name: 'x' }]), [1, 2]);
    assert.deepEqual([guardSquads(undefined), guardSquads(null), guardSquads('x'), guardSquads([])], [[], [], [], []]);
    assert.equal(readRide({ ...trip(1), guard_squad_power: [] }).guardPower, null);
    assert.equal(readRide({ ...trip(1), guard_squad_power: { total: 1 } }).guardPower, null);
});

test('a trip without an id, a departure or a coachman is not kept; a page where none can be read is not a page', () => {
    assert.equal(readRide({ ...trip(1), id: undefined }), null);
    assert.equal(readRide({ ...trip(1), departed_at: 'soon' }), null);
    assert.equal(readRide({ ...trip(1), coachman: { name: 'No id' } }), null);
    assert.equal(readRide(null), null);
    assert.deepEqual(readHistory({ caravans: [trip(1), { nonsense: true }], next_before: 12.5 }).nextBefore, 12.5);
    assert.equal(readHistory({ caravans: [trip(1), { nonsense: true }] }).rides.length, 1);
    assert.deepEqual(readHistory({ caravans: [], next_before: null }), { rides: [], nextBefore: null });
    assert.equal(readHistory({ caravans: [{ nonsense: true }] }), null);
    assert.equal(readHistory({ detail: 'moved' }), null);
    assert.equal(readHistory(null), null);
});

test('keeping a trip writes its row and its riders in a batch, and keeping it again replaces them', async () => {
    const db = fakeD1();
    const keep = (row) => db.batch(rideStatements(db, readRide(row)));
    await keep(trip(1, { extra: { plunders: [{ at: 1, player_id: 900, name: 'Thief', alliance_tag: 'XYZ', server: 336, won: true }] } }));
    const rows = (sql) => db.sqlite.prepare(sql).all();
    assert.equal(rows('SELECT * FROM caravan_rides').length, 1);
    assert.equal(rows('SELECT * FROM caravan_riders').length, 5);
    assert.deepEqual(rows("SELECT uid, wagon FROM caravan_riders WHERE role = 'passenger' ORDER BY uid").map((r) => [r.uid, r.wagon]), [[301, 1], [302, 1], [303, 2]]);
    assert.equal(JSON.parse(rows('SELECT json FROM caravan_rides')[0].json).plunders[0].server, 336);
    await keep(trip(1, { golden: true, wagons: [[[301, 'Rider One']]], extra: { times_plundered: 1 } }));
    assert.deepEqual(rows('SELECT type, times_plundered FROM caravan_rides').map((r) => [r.type, r.times_plundered]), [['golden', 1]]);
    assert.deepEqual(rows('SELECT uid FROM caravan_riders ORDER BY uid').map((r) => r.uid), [100, 200, 301]);
});

test('keeping a trip again with the same riders writes no rider row', async () => {
    const db = fakeD1();
    const keep = () => db.batch(rideStatements(db, readRide(trip(1))));
    await keep();
    db.sqlite.exec(`CREATE TABLE rider_writes (n INTEGER);
        CREATE TRIGGER rider_insert AFTER INSERT ON caravan_riders BEGIN INSERT INTO rider_writes VALUES (1); END;
        CREATE TRIGGER rider_update AFTER UPDATE ON caravan_riders BEGIN INSERT INTO rider_writes VALUES (1); END;
        CREATE TRIGGER rider_delete AFTER DELETE ON caravan_riders BEGIN INSERT INTO rider_writes VALUES (1); END;`);
    await keep();
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM rider_writes').get().n, 0);
});

test('a person listed twice in one role of a trip is kept once', async () => {
    const db = fakeD1();
    await db.batch(rideStatements(db, readRide(trip(1, { wagons: [[[301, 'A']], [[301, 'A']]] }))));
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM caravan_riders WHERE role = 'passenger'").get().n, 1);
});
