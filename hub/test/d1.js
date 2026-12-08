/**
 * D1 for the tests: an in-memory SQLite with the migration applied, behind the parts of D1's interface the Worker uses.
 * `queries` counts the calls the way D1 does for its per-run limit (a `batch` is one).
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8');

export function fakeD1() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(SCHEMA);
    const db = { sqlite, queries: 0 };

    // `?1`-style parameters are bound by number
    const named = (values) => (values.length ? [Object.fromEntries(values.map((value, i) => [`?${i + 1}`, value]))] : []);
    const statement = (sql, values = []) => ({
        bind: (...bound) => statement(sql, bound),
        execute: () => sqlite.prepare(sql).run(...named(values)),
        async first() {
            db.queries++;
            return sqlite.prepare(sql).get(...named(values)) ?? null;
        },
        async all() {
            db.queries++;
            return { results: sqlite.prepare(sql).all(...named(values)) };
        },
        async run() {
            db.queries++;
            return { success: true, meta: { changes: Number(this.execute().changes) } };
        },
    });

    db.prepare = (sql) => statement(sql);
    db.batch = async (statements) => {
        db.queries++;
        return statements.map((one) => one.execute());
    };
    return db;
}
