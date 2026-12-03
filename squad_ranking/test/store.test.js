import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HISTORY_DAYS } from '../src/config.js';
import { readMeta, readPlayers, readSnapshots, saveSnapshot } from '../src/store.js';

const squad = (slot, power) => ({ slot, power, soldiers: 1, soldier_load: 1, seen_at: 1000, heroes: [] });
const dayAfter = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const snapshot = (date, members, failed = []) => ({ date, fetched_at: `${date}T03:31:12Z`, server: 127, alliance: 'SoIM', members, failed });
const member = (uid, name, squads) => ({ uid, name, rank: 'R1', squads });

function withTempDir(run) {
    const dir = mkdtempSync(join(tmpdir(), 'squad-data-'));
    try {
        return run(join(dir, 'data'));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test('before the first run there are no players, no meta and no snapshots', () => {
    const missing = join(tmpdir(), 'squad-ranking-does-not-exist');
    assert.equal(readPlayers(missing).size, 0);
    assert.equal(readMeta(missing), null);
    assert.deepEqual(readSnapshots(missing), []);
});

test('a snapshot becomes one file per player and a meta.json; the next day extends them', () =>
    withTempDir((dir) => {
        const result = saveSnapshot(dir, snapshot('2026-12-01', [member(10, 'Anna', [squad(1, 30)]), member(20, 'Bob', null)], [{ uid: 20, name: 'Bob', status: 502 }]));
        assert.deepEqual(result, { players: 2, removed: [] });
        assert.deepEqual(readdirSync(join(dir, 'players')), ['10.json', '20.json']);
        assert.deepEqual(readMeta(dir), {
            date: '2026-12-01',
            fetched_at: '2026-12-01T03:31:12Z',
            server: 127,
            alliance: 'SoIM',
            failed: [{ uid: 20, name: 'Bob', status: 502 }],
        });

        saveSnapshot(dir, snapshot('2026-12-02', [member(10, 'Anna', [squad(1, 30)]), member(20, 'Bob', [squad(1, 5)])]));
        const snapshots = readSnapshots(dir);
        assert.deepEqual(snapshots.map((day) => day.date), ['2026-12-01', '2026-12-02']);
        assert.equal(snapshots[1].fetched_at, '2026-12-02T03:31:12Z');
        assert.equal(snapshots[0].fetched_at, null);
        assert.equal(readFileSync(join(dir, 'players', '10.json'), 'utf8').includes('"="'), true, 'an unchanged day is "="');
        assert.equal(readMeta(dir).failed.length, 0);
    }));

test('a player with no day left within the history window is deleted from disk', () =>
    withTempDir((dir) => {
        saveSnapshot(dir, snapshot('2026-09-01', [member(1, 'Anna', [squad(1, 30)]), member(2, 'Bob', [squad(1, 20)])]));
        let result;
        for (let index = 1; index <= HISTORY_DAYS; index++) {
            result = saveSnapshot(dir, snapshot(dayAfter('2026-09-01', index), [member(2, 'Bob', [squad(1, 20)])]));
        }
        assert.deepEqual(result, { players: 1, removed: [1] });
        assert.equal(existsSync(join(dir, 'players', '1.json')), false);
        assert.equal(existsSync(join(dir, 'players', '2.json')), true);
    }));

test('a rerun on the same day gives the same files as one run', () =>
    withTempDir((dir) => {
        const one = snapshot('2026-12-01', [member(1, 'Anna', [squad(1, 30)])]);
        saveSnapshot(dir, one);
        const once = readFileSync(join(dir, 'players', '1.json'), 'utf8');
        saveSnapshot(dir, one);
        assert.equal(readFileSync(join(dir, 'players', '1.json'), 'utf8'), once);
    }));

test('a corrupt player file stops the run before anything is written', () =>
    withTempDir((dir) => {
        saveSnapshot(dir, snapshot('2026-12-01', [member(1, 'Anna', [squad(1, 30)])]));
        const before = readFileSync(join(dir, 'players', '1.json'), 'utf8');
        mkdirSync(join(dir, 'players'), { recursive: true });
        writeFileSync(join(dir, 'players', '2.json'), '{ not json');
        assert.throws(() => saveSnapshot(dir, snapshot('2026-12-02', [member(1, 'Anna', [squad(1, 31)])])));
        assert.equal(readFileSync(join(dir, 'players', '1.json'), 'utf8'), before);
        assert.equal(readMeta(dir).date, '2026-12-01');
    }));
