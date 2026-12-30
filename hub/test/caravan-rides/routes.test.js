import assert from 'node:assert/strict';
import { test } from 'node:test';
import { putDoc } from '../../src/db.js';
import { rideStatements, readRide } from '../../src/tools/caravan-rides/caravan-rides.js';
import { RECENT } from '../../src/tools/caravan-rides/index.js';
import { ADMIN, VIEW, call, isolate, makeEnv } from '../helpers.js';
import { trip } from './fixtures.js';

isolate();

async function seeded(rows) {
    const env = makeEnv();
    for (const row of rows) await env.DB.batch(rideStatements(env.DB, readRide(row)));
    return env;
}

const plunder = { at: 1766235000, player_id: 900, name: 'Thief', alliance_tag: 'XYZ', server: 336, won: true };

test('both routes need the view password, which the alliance and everybody above it has', async () => {
    const env = await seeded([trip(1)]);
    for (const path of ['/api/caravan-rides/recent', '/api/caravan-rides/stats']) {
        assert.equal((await call(env, path, { password: null })).status, 401, path);
        assert.equal((await call(env, path, { password: 'wrong' })).status, 401, path);
        assert.equal((await call(env, path, { password: VIEW })).status, 200, path);
        assert.equal((await call(env, path, { password: ADMIN })).status, 200, path);
        assert.equal((await call(env, path, { method: 'POST', body: {} })).status, 404, path);
    }
    assert.equal((await call(env, '/api/caravan-rides/nothing', { password: VIEW })).status, 404);
});

test('the newest trips come first with coachman, guest, passengers by wagon, guard squads and plunders', async () => {
    const env = await seeded([trip(1), trip(3, { golden: true, extra: { times_plundered: 1, plunders: [plunder] } }), trip(2, { guest: null })]);
    const { body } = await call(env, '/api/caravan-rides/recent', { password: VIEW });
    assert.equal(body.limit, RECENT);
    assert.equal(body.first, trip(1).departed_at);
    assert.deepEqual(body.rides.map((ride) => ride.departedAt), [trip(3).departed_at, trip(2).departed_at, trip(1).departed_at]);
    const [golden, noGuest] = body.rides;
    assert.equal(golden.golden, true);
    assert.deepEqual([golden.coachman.uid, golden.guest.role, golden.guest.name, golden.guardPower, golden.timesPlundered], [100, 'guard', 'Guard', 100_000_000, 1]);
    assert.deepEqual(golden.wagons.map((wagon) => [wagon.wagon, wagon.passengers.map((p) => p.name)]), [[1, ['Rider One', 'Rider Two']], [2, ['Rider Three']]]);
    assert.deepEqual(golden.plunders.map((p) => [p.uid, p.tag, p.server, p.won]), [[900, 'XYZ', 336, true]]);
    assert.deepEqual(golden.squads, [60_000_000, 40_000_000]);
    assert.equal(noGuest.guest, null);
});

test(`only the newest ${RECENT} trips are listed`, async () => {
    const env = await seeded(Array.from({ length: RECENT + 5 }, (_, i) => trip(i)));
    const { body } = await call(env, '/api/caravan-rides/recent', { password: VIEW });
    assert.equal(body.rides.length, RECENT);
    assert.equal(body.rides[0].departedAt, trip(RECENT + 4).departed_at);
    assert.equal(body.first, trip(0).departed_at); // the oldest trip kept, not the oldest shown
});

test('the statistics count each player by their uid over every trip: rides, last ride, the name of the newest one, the avatar', async () => {
    const env = await seeded([
        trip(1, { coachman: [100, 'Old name'], guest: [200, 'Vera', 'vip'], wagons: [[[301, 'Ann'], [302, 'Bo']]] }),
        trip(2, { golden: true, coachman: [101, 'Dan'], guest: [200, 'Vera', 'guard'], wagons: [[[301, 'Ann']]] }),
        trip(3, { golden: true, coachman: [100, 'New name'], guest: [201, 'Max', 'guard'], wagons: [[[301, 'Ann Renamed'], [303, 'Cy']]] }),
    ]);
    await putDoc(env.DB, 'squad_players', 100, { uid: 100, name: 'New name', avatar_url: 'https://pics.test/coach.jpg' });
    await putDoc(env.DB, 'squad_players', 301, { uid: 301, name: 'Ann Renamed', avatar_url: 'https://pics.test/ann.jpg' });
    const { body } = await call(env, '/api/caravan-rides/stats', { password: VIEW });
    const day = (n) => trip(n).departed_at;
    assert.equal(body.first, day(1));
    assert.deepEqual(body.coachmen, [
        { uid: 100, name: 'New name', rides: 2, last: day(3), avatar: 'https://pics.test/coach.jpg' },
        { uid: 101, name: 'Dan', rides: 1, last: day(2), avatar: null },
    ]);
    assert.deepEqual(body.guests, [
        { uid: 200, name: 'Vera', rides: 2, last: day(2), vip: 1, guard: 1, avatar: null },
        { uid: 201, name: 'Max', rides: 1, last: day(3), vip: 0, guard: 1, avatar: null },
    ]);
    assert.deepEqual(body.passengers.map((p) => [p.uid, p.name, p.rides, p.last, p.avatar]), [[301, 'Ann Renamed', 3, day(3), 'https://pics.test/ann.jpg'], [303, 'Cy', 1, day(3), null], [302, 'Bo', 1, day(1), null]]);
});

test('the coachman and the guest come with the avatar the squad snapshot keeps of that member, null for anybody it has none of', async () => {
    const env = await seeded([trip(1), trip(2, { coachman: [101, 'Dan'], guest: null })]);
    await putDoc(env.DB, 'squad_players', 100, { uid: 100, name: 'Coach', avatar_url: 'https://pics.test/coach.jpg' });
    await putDoc(env.DB, 'squad_players', 101, { uid: 101, name: 'Dan', avatar_url: null });
    await putDoc(env.DB, 'squad_players', 301, { uid: 301, name: 'Rider One', avatar_url: 'https://pics.test/rider.jpg' }); // passengers get none
    const { body } = await call(env, '/api/caravan-rides/recent', { password: VIEW });
    const [second, first] = body.rides;
    assert.deepEqual([first.coachman.avatar, first.guest.avatar, second.coachman.avatar], ['https://pics.test/coach.jpg', null, null]);
    assert.ok(first.wagons.every((wagon) => wagon.passengers.every((who) => !('avatar' in who))));
});

test('with nothing recorded there are no trips and no first day', async () => {
    const env = makeEnv();
    assert.deepEqual((await call(env, '/api/caravan-rides/recent', { password: VIEW })).body, { first: null, limit: RECENT, rides: [] });
    assert.deepEqual((await call(env, '/api/caravan-rides/stats', { password: VIEW })).body, { first: null, coachmen: [], guests: [], passengers: [] });
});
