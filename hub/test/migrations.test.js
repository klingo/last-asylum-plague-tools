import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

const sql = (name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');

test('0004 keeps the last row of each five minutes of the usage log, a day without a log, and every document', () => {
    const db = new DatabaseSync(':memory:');
    for (const file of ['0001_init.sql', '0002_key_usage_log.sql', '0003_caravan_rides.sql']) db.exec(sql(file));
    db.exec("INSERT INTO documents VALUES ('plunder', 'state', '{\"me\":1}', 5)");
    const T = Date.parse('2026-12-08T10:00:00Z');
    const log = db.prepare('INSERT INTO key_usage_log VALUES (?, ?, ?, ?, ?)');
    log.run('2026-12-08', 0, T, 1, 1999);
    log.run('2026-12-08', 0, T + 60_000, 2, 1998);
    log.run('2026-12-08', 0, T + 61_000, 3, null); // the last of its five minutes
    log.run('2026-12-08', 0, T + 6 * 60_000, 4, 1996);
    log.run('2026-12-08', 1, T, 1, 50);
    db.exec("INSERT INTO key_usage VALUES ('2026-12-08', 0, 4, 1996), ('2026-12-08', 1, 1, 50), ('2026-12-01', 0, 700, 100)"); // the last one has no log
    db.exec(sql('0004_key_usage_buckets.sql'));

    const rows = db.prepare('SELECT day, key_index, at, used, remaining FROM key_usage ORDER BY day, key_index, at').all().map((row) => ({ ...row }));
    assert.deepEqual(rows, [
        { day: '2026-12-01', key_index: 0, at: Date.parse('2026-12-01T00:00:00Z'), used: 700, remaining: 100 },
        { day: '2026-12-08', key_index: 0, at: T + 61_000, used: 3, remaining: null },
        { day: '2026-12-08', key_index: 0, at: T + 6 * 60_000, used: 4, remaining: 1996 },
        { day: '2026-12-08', key_index: 1, at: T, used: 1, remaining: 50 },
    ]);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'key_usage_log'").get(), undefined);
    assert.deepEqual({ ...db.prepare('SELECT * FROM documents').get() }, { tool: 'plunder', id: 'state', json: '{"me":1}' });
});

test('0005 deletes what the world ranks saved, and no other document', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(sql('0001_init.sql'));
    const put = db.prepare("INSERT INTO documents VALUES (?, ?, '{}', 0)");
    for (const tool of ['ranks', 'world_ranks', 'world_rank_days', 'server_ranks', 'arena', 'squads', 'squad_players']) put.run(tool, '1');
    db.exec(sql('0005_drop_world_ranks.sql'));
    assert.deepEqual(db.prepare('SELECT tool FROM documents ORDER BY tool').all().map((row) => row.tool), ['arena', 'squad_players', 'squads']);
});
