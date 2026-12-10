import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { thiefStatus } from '../../public/thieves/format.js';
import { putDoc } from '../../src/db.js';
import { FAIR_GAME_MS, findThieves } from '../../src/tools/thieves/thieves.js';
import { call, isolate, makeEnv } from '../helpers.js';

// A real answer of the tracker's map for server 88 (test/fixtures/README.md): the format and the numbers as the game gave them, on the
// map's own clock, so nothing here depends on today's date.
const MAP = JSON.parse(readFileSync(fileURLToPath(new URL('../fixtures/map-88.json', import.meta.url)), 'utf8'));
const HOUR = 3_600_000;

isolate();

let env;
beforeEach(() => {
    env = makeEnv();
});

test('the real map of server 88: every thief has a level of the table, and none lives longer than four hours', () => {
    const found = findThieves(MAP);
    assert.deepEqual([found.kid, found.known, found.total, found.thieves.length], [88, true, 44, 44]);
    assert.ok(found.thieves.every((thief) => thief.level !== null), 'a power the level table lacks');
    assert.deepEqual([...new Set(found.thieves.map((thief) => thief.level))].sort((a, b) => a - b), [5, 30, 55, 60, 65, 70, 75, 80, 85, 90, 95]);
    assert.ok(found.thieves.every((thief) => thief.goneAt > found.serverMs && thief.goneAt - found.serverMs <= 4 * HOUR));
    assert.deepEqual(found.thieves.map((thief) => thief.goneAt), found.thieves.map((thief) => thief.goneAt).sort((a, b) => a - b));
});

test('the rule on the real thieves: of a given alliance, the others are reserved or fair game by the time left', () => {
    const { thieves, serverMs } = findThieves(MAP);
    const kinds = (tag) => {
        const count = {};
        for (const thief of thieves) {
            const { kind } = thiefStatus(thief, serverMs, tag, FAIR_GAME_MS);
            count[kind] = (count[kind] ?? 0) + 1;
        }
        return count;
    };
    assert.deepEqual(kinds('AP3X'), { fair: 24, own: 6, reserved: 14 });
    assert.deepEqual(kinds('CGuL'), { fair: 22, own: 9, reserved: 13 }); // another alliance: the same thieves, its own ones differ
    assert.deepEqual(kinds(''), { fair: 28, reserved: 16 }); // no profile read yet: nobody is our own
});

test("the Worker's answer for the real map: the home server's thieves with the profile's base and alliance", async () => {
    globalThis.fetch = async (url) => {
        assert.equal(String(url), 'https://lastasylumtracker.com/api/map?kid=88');
        return new Response(JSON.stringify(MAP), { status: 200 });
    };
    await putDoc(env.DB, 'plunder', 'state', { me: { nick: 'Klingo', abbr: 'AP3X', kid: 88, x: 500, y: 450 }, targets: {} });
    const answer = await call(env, '/api/thieves/list');
    assert.equal(answer.status, 200);
    assert.equal(answer.body.thieves.length, 44);
    assert.deepEqual(answer.body.me, { nick: 'Klingo', tag: 'AP3X', kid: 88, x: 500, y: 450 });
    assert.equal(answer.body.serverMs, MAP.server_ms);
});
