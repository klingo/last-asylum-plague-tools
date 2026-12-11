import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mapAt, mockRanks, mockServers, updateStatus } from '../../dev/mock-map.js';
import { getDoc } from '../../src/db.js';
import { tick } from '../../src/tools/ranks/job.js';
import { normalizeUpdate } from '../../src/tools/caravans/update.js';
import { findCaravans } from '../../src/tools/caravans/caravans.js';
import { findThieves } from '../../src/tools/thieves/thieves.js';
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
    assert.equal(now.scanAt - NOW, before.scanAt - FIXTURE.server_ms); // the scan is as old as it was
});

test('the mock map moves the caravans too, and leaves everything else as it is', () => {
    const moved = mapAt(FIXTURE, NOW);
    const [before, now] = [findCaravans(FIXTURE), findCaravans(moved)];
    assert.deepEqual(now.caravans.map((c) => c.arrivesAt - NOW), before.caravans.map((c) => c.arrivesAt - FIXTURE.server_ms));
    assert.deepEqual([moved.cities, moved.alliances, moved.kid], [FIXTURE.cities, FIXTURE.alliances, 88]);
    assert.equal(FIXTURE.server_ms === NOW, false); // the fixture itself is not changed
});

test('the mock update status is one the page reads as ready', () => {
    assert.deepEqual(normalizeUpdate(updateStatus()), { paused: false, outage: false, job: null, queuePosition: null, queueLength: 0, cooldownSec: 0, cooldownTotalSec: 1800 });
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
