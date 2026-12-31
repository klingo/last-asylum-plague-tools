import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mapAt, mockChanges, mockRanks, mockScans, mockServers, watchedCities } from '../../dev/mock-map.js';
import { getDoc } from '../../src/db.js';
import { tick } from '../../src/tools/ranks/job.js';
import { findCaravans } from '../../src/tools/caravans/caravans.js';
import { findForeigners } from '../../src/tools/caravans/foreigners.js';
import { afterStart } from '../../src/tools/map/update.js';
import { findThieves } from '../../src/tools/thieves/thieves.js';
import { changeRowId, nextChanges } from '../../src/tools/territory/changes.js';
import { findTerritories } from '../../src/tools/territory/territory.js';
import { isolate, makeEnv } from '../helpers.js';

isolate();

const FIXTURE = JSON.parse(readFileSync(fileURLToPath(new URL('../fixtures/map-88.json', import.meta.url)), 'utf8'));
const NOW = Date.parse('2027-03-01T12:00:00Z');

test('the mock map is the fixture moved to now: the same thieves with the same time left, however old the file is', () => {
    const before = findThieves(FIXTURE);
    const now = findThieves(mapAt(FIXTURE, NOW));
    assert.equal(now.serverMs, NOW);
    assert.equal(now.thieves.length, before.thieves.length);
    assert.deepEqual(now.thieves.map((t) => t.goneAt - now.serverMs), before.thieves.map((t) => t.goneAt - before.serverMs));
    assert.equal(now.scanAt - NOW, before.scanAt - before.serverMs); // the scan is as old as it was
});

test('the mock map moves the caravans too, and answers only the layers asked for', () => {
    const moved = mapAt(FIXTURE, NOW);
    const [before, now] = [findCaravans(FIXTURE), findCaravans(moved)];
    assert.deepEqual(now.caravans.map((c) => c.arrivesAt - NOW), before.caravans.map((c) => c.arrivesAt - before.serverMs));
    assert.deepEqual([moved.cities, moved.alliances, moved.server], [FIXTURE.cities, FIXTURE.alliances, 88]);
    assert.equal(FIXTURE.scanned_at + FIXTURE.age_sec === NOW / 1000, false); // the fixture itself is not changed
    assert.deepEqual(Object.keys(mapAt(FIXTURE, NOW, 'thieves')).filter((k) => ['cities', 'alliances', 'thieves', 'caravans'].includes(k)), ['thieves']);
    assert.deepEqual(Object.keys(mapAt(FIXTURE, NOW, 'cities')).filter((k) => ['cities', 'alliances', 'thieves', 'caravans'].includes(k)), ['cities', 'alliances']);
    assert.equal(findForeigners(mapAt(FIXTURE, NOW, 'cities')).players.length, 5);
});

test('a mock scan is a job of 30 seconds, a kingdom every five minutes and the key every ten across servers, and leaves the map a new scan', () => {
    const scans = mockScans();
    const started = scans.start(88, NOW);
    assert.deepEqual([started.status, started.body.status, started.body.joined], [202, 'queued', false]);
    assert.equal(afterStart(started.status, started.body, NOW).job.status, 'queued'); // the Worker reads it
    const at = (seconds) => scans.job(started.body.job_id, NOW + seconds * 1000).body;
    assert.deepEqual([at(1).status, at(6).status, at(17).status, at(28).status, at(31).status], ['queued', 'logging_in', 'scanning', 'saving', 'done']);
    assert.equal(at(17).progress_pct, 50);
    assert.equal(scans.job(1, NOW).status, 404);
    const fresh = scans.start(88, NOW + 100_000);
    assert.deepEqual([fresh.status, fresh.body.fresh, fresh.body.next_update_after_sec], [200, true, 200]); // scanned 100 s ago: the kingdom is fresh
    const early = scans.start(88, NOW + 400_000);
    assert.deepEqual([early.status, early.body.detail.error, early.body.detail.retry_after_sec], [429, 'update_cooldown', 200]); // the kingdom is free, the key is not
    assert.equal(scans.start(98, NOW + 1000).status, 429); // another server shares the key's ten minutes
    assert.equal(scans.start(98, NOW + 600_000).status, 202);
    assert.equal(scans.start(88, NOW + 700_000).status, 429);
    assert.equal(scans.start(88, NOW + 1_200_000).status, 202);
    assert.equal(scans.scanAge(88, NOW + 20_000, 999), 999); // not finished yet
    assert.equal(scans.scanAge(88, NOW + 40_000, 999), 10);
});

test('the mock servers and boards are what the world rank sweep reads: it finishes, and server 88 ranks below the stronger ones', async () => {
    globalThis.fetch = async (url) => {
        const { pathname } = new URL(url);
        return Response.json(pathname === '/api/servers' ? mockServers() : mockRanks(Number(pathname.split('/')[4])));
    };
    const env = makeEnv({ SERVER: '88' });
    for (let minute = 0; minute < 8; minute += 2) await tick(env, new Date(`2027-03-01T03:0${minute}:00Z`));
    assert.equal((await getDoc(env.DB, 'ranks', 'job')).phase, 'done');
    const { boards, read, listed } = await getDoc(env.DB, 'world_ranks', 'latest');
    assert.deepEqual([read, listed], [3, 3]);
    assert.equal(boards.power.rows.length, 100);
    assert.ok(boards.power.rows[0][4] > 1, 'stronger servers are ahead of its best player');
});

test('the mock map answers every layer when none is asked for, and made-up territories only when `mechs` is among them, which the Territory Plan reads', async () => {
    const { findTerritories } = await import('../../src/tools/territory/territory.js');
    assert.deepEqual(mapAt(FIXTURE, NOW).layers, ['cities', 'resources', 'thieves', 'caravans', 'mechs', 'royal_city']);
    assert.equal(mapAt(FIXTURE, NOW).mechs.length, 12);
    assert.equal(mapAt(FIXTURE, NOW, 'cities,thieves').mechs, undefined);
    const found = findTerritories(mapAt(FIXTURE, NOW, 'cities,thieves,mechs,royal_city'), NOW);
    assert.equal(found.total, 12);
    assert.equal(found.tiles.filter((t) => t.tag === 'SOIM').length, 4);
    const left = (id) => (found.tiles.find((t) => t.id === id).protectedUntil - NOW / 1000) / 3600;
    assert.deepEqual([left('962:412'), left('812:337')], [54, 80]); // protected, held or not
    assert.equal(found.tiles.find((t) => t.id === '962:337').protectedUntil, null);
    assert.equal(found.royal.tag, 'FLOK'); // the Royal City's holder, from the `royal_city` layer
});

test('the mock map has resources, some gathered by the watched players, with the live rows\' fields and a time left', () => {
    const rows = mapAt(FIXTURE, NOW, 'resources', 60).resources;
    assert.equal(mapAt(FIXTURE, NOW, 'cities').resources, undefined);
    const watched = new Set(watchedCities(FIXTURE).map((city) => city.player_id));
    const gathered = rows.filter((row) => row.gatherer);
    assert.deepEqual(Object.keys(rows[0]), ['x', 'y', 'resource_id', 'type', 'level', 'capacity', 'amount', 'gatherer', 'gather_per_hour', 'gather_started_at']);
    assert.equal(gathered.filter((row) => watched.has(row.gatherer.player_id)).length, 4);
    assert.equal(gathered.filter((row) => !watched.has(row.gatherer.player_id)).length, 1); // somebody who isn't watched gathers too
    const scannedAt = NOW / 1000 - 60;
    for (const row of gathered) assert.ok(row.gather_started_at + (row.amount / row.gather_per_hour) * 3600 > scannedAt, 'every gathering is still on at the scan');
    assert.ok(rows.every((row) => row.x >= 1 && row.x <= 999 && row.y >= 1 && row.y <= 999));
});

test('the seeded changes are older ones, and the first read of the mock map finds three more through the real code', () => {
    const seeded = mockChanges(NOW, 88);
    assert.equal(seeded.changes.length, 26);
    assert.ok(seeded.changes.every((c, i, all) => c.at < c.since + 7 * 3_600_000 && (i === 0 || c.at < all[i - 1].at)), 'newest first');
    assert.equal(new Set(seeded.changes.map(changeRowId)).size, 26, 'each has a row of its own');
    const next = nextChanges(seeded.snapshot, findTerritories(mapAt(FIXTURE, NOW, 'cities,thieves,mechs,royal_city'), NOW));
    assert.deepEqual(next.changes.map((c) => [c.id, c.kind, c.tag, c.from]), [
        ['962:412', 'take', 'SOIM', 'FLOK'],
        ['812:337', 'abandon', 'NSK', null],
        ['962:187', 'take', 'WINK', null],
    ]);
    assert.ok(seeded.changes.every((c) => c.aid > 1 && (c.from === null) === (c.fromAid === null)), 'the seeded changes carry the alliances\' ids');
    const later = nextChanges(next.snapshot, findTerritories(mapAt(FIXTURE, NOW + 60_000, 'cities,thieves,mechs,royal_city'), NOW + 60_000));
    assert.deepEqual(later.changes, [], 'the holders stay: a later read adds nothing');
});
