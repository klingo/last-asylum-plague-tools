import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { thiefStatus } from '../../public/thieves/format.js';
import { putDoc } from '../../src/db.js';
import { findThieves, withFairAt } from '../../src/tools/thieves/thieves.js';
import { ACTION, ADMIN, call, isolate, makeEnv, mapApi } from '../helpers.js';

// The map of server 88 in the key API's format (test/fixtures/README.md): the envelope, the cities and the alliances are a real answer,
// the thieves have the real places, powers, levels and times of the map of 2026-12-10 (the shape of a row is assumed), all on the map's own
// clock, so nothing here depends on today's date.
const MAP = JSON.parse(readFileSync(fileURLToPath(new URL('../fixtures/map-88.json', import.meta.url)), 'utf8'));
const HOUR = 3_600_000;
const SERVER_MS = Math.round((MAP.scanned_at + MAP.age_sec) * 1000);

isolate();

let env;
beforeEach(() => {
    env = makeEnv();
});

test('the map of server 88: every thief has a level of the table, and none lives longer than four hours', () => {
    const found = findThieves(MAP);
    assert.deepEqual([found.kid, found.total, found.thieves.length], [88, 44, 44]);
    assert.ok(found.thieves.every((thief) => thief.level !== null), 'a level the table lacks');
    assert.deepEqual([...new Set(found.thieves.map((thief) => thief.level))].sort((a, b) => a - b), [5, 30, 55, 60, 65, 70, 75, 80, 85, 90, 95]);
    assert.ok(found.thieves.every((thief) => thief.goneAt > found.serverMs && thief.goneAt - found.serverMs <= 4 * HOUR));
    assert.deepEqual(found.thieves.map((thief) => thief.goneAt), found.thieves.map((thief) => thief.goneAt).sort((a, b) => a - b));
});

test('the rule on these thieves: every thief is reserved or fair game by the time left, ours included', () => {
    const { thieves, serverMs } = findThieves(MAP);
    const count = (tag) => {
        const kinds = {};
        let own = 0;
        for (const thief of withFairAt(thieves)) {
            const status = thiefStatus(thief, serverMs, tag);
            kinds[status.kind] = (kinds[status.kind] ?? 0) + 1;
            if (status.own) own += 1;
        }
        return { kinds, own };
    };
    assert.deepEqual(count('AP3X'), { kinds: { fair: 28, reserved: 16 }, own: 6 }); // our thieves follow the same rule: the alliance only colours them
    assert.deepEqual(count(''), { kinds: { fair: 28, reserved: 16 }, own: 0 }); // no profile read yet: nobody is our own
});

test("the Worker's answer for the map: the home server's thieves, with the alliance and, for the admin only, the base", async () => {
    const api = mapApi({ maps: { 88: MAP } });
    await putDoc(env.DB, 'plunder', 'state', { me: { nick: 'Klingo', abbr: 'AP3X', kid: 88, x: 500, y: 450 }, targets: {} });
    const friend = await call(env, '/api/thieves/list', { password: ACTION });
    assert.equal(friend.status, 200);
    assert.equal(friend.body.thieves.length, 44);
    assert.deepEqual(friend.body.me, { tag: 'AP3X' }); // the close friends see which thieves are ours, not where the base is
    assert.equal(friend.body.serverMs, SERVER_MS);
    const owner = await call(env, '/api/thieves/list', { password: ADMIN });
    assert.deepEqual(owner.body.me, { nick: 'Klingo', tag: 'AP3X', kid: 88, x: 500, y: 450 });
    assert.deepEqual(api.calls.map((c) => c.path), ['/v1/map/88?layers=cities,thieves,mechs,royal_city']); // one request, the second look was kept
});
