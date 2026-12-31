/**
 * D1 for the tests: an in-memory SQLite with the migrations applied (in their order), behind the parts of D1's interface the Worker uses.
 * `queries` counts the calls the way D1 does for its per-run limit (a `batch` is one).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = new URL('../migrations/', import.meta.url);
const FILES = readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith('.sql'))
    .sort();
const sqlOf = (file) => readFileSync(new URL(file, MIGRATIONS), 'utf8');

/** With `stopBefore` (a migration's file name) the database is as it was before that migration; `db.migrate(last)` applies it and the ones after it in their order, up to the file `last` (all of them without it). */
export function fakeD1({ stopBefore = null } = {}) {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(FILES.filter((file) => stopBefore === null || file < stopBefore).map(sqlOf).join('\n'));
    const db = { sqlite, queries: 0, migrate: (last = null) => sqlite.exec(FILES.filter((file) => stopBefore !== null && file >= stopBefore && (last === null || file <= last)).map(sqlOf).join('\n')) };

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
