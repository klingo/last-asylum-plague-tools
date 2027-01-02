/**
 * The Territory Plan's data in D1 (tables of migrations/0008_territory.sql); the rules are in changes.js and public/territory/plan.js, this module only reads and
 * writes. Everything that writes goes into the caller's `batch()`: the functions called `...Statements` only prepare.
 *
 *   territory_changes, territory_protections   what the map showed changing, kept for good
 *   territory_scan, territory_tiles            the last read of the home map, which the next read is compared with
 *   territory_plan, territory_plan_steps, territory_plan_marks, territory_owners
 *                                              the plan the admin edits
 */
import { TILES } from '../../../public/territory/grid.js';
import { emptyState, validState } from '../../../public/territory/plan.js';

/** A tile's place in the map's reading order (from the north, each row from the west), which orders the changes of one read. */
export const READING_ORDER = new Map(TILES.map((tile, i) => [tile.id, i]));

/**
 * The order of the changes of one read (`at` equal) in the list, which is newest first: an alliance at its limit gives a tile up before it takes another, so the take is the later
 * event and comes on top, the abandon under it (read upwards, the list tells what happened). Each kind in the map's reading order. `{ kind, id }` rows; a newer read goes before this
 * in the list (`b.at - a.at`).
 */
export const withinRead = (a, b) => (a.kind === b.kind ? 0 : a.kind === 'take' ? -1 : 1) || (READING_ORDER.get(a.id) ?? 0) - (READING_ORDER.get(b.id) ?? 0);

/** How many of the newest changes `readChanges` gives: the Recent changes card shows the newest 50 of them, the map history (`public/territory/replay.js`) all of them. */
export const HISTORY_LIMIT = 2000;

// ---- the last read of the map

/** The snapshot the next read is compared with, `{ kid, scanAt, tags, ids, until }` (see changes.js), or null where there is none. */
export async function readSnapshot(db) {
    const scan = await db.prepare('SELECT kid, scan_at FROM territory_scan WHERE id = 1').first();
    if (!scan) return null;
    const { results } = await db.prepare('SELECT tile, tag, alliance_id, protected_until FROM territory_tiles').all();
    const tags = {};
    const ids = {};
    const until = {};
    for (const row of results) {
        tags[row.tile] = row.tag;
        ids[row.tile] = row.alliance_id;
        if (row.protected_until !== null) until[row.tile] = row.protected_until;
    }
    return { kid: scan.kid, scanAt: scan.scan_at, tags, ids, until };
}

const tileSql = `INSERT INTO territory_tiles (tile, tag, alliance_id, protected_until) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT (tile) DO UPDATE SET tag = excluded.tag, alliance_id = excluded.alliance_id, protected_until = excluded.protected_until`;
const scanSql = 'INSERT INTO territory_scan (id, kid, scan_at) VALUES (1, ?1, ?2) ON CONFLICT (id) DO UPDATE SET kid = excluded.kid, scan_at = excluded.scan_at';

/**
 * The statements that make `next` the stored snapshot, where `stored` is what `readSnapshot` gave. Only the tiles whose holder, alliance or protection end differ are written (a
 * quiet read is the scan's row alone); another server starts over (every tile of the old one goes).
 */
export function snapshotStatements(db, stored, next) {
    const fresh = !stored || stored.kid !== next.kid;
    const statements = [db.prepare(scanSql).bind(next.kid, next.scanAt)];
    if (fresh) statements.push(db.prepare('DELETE FROM territory_tiles'));
    for (const tile of Object.keys(next.tags)) {
        const row = [next.tags[tile], next.ids[tile] ?? null, next.until[tile] ?? null];
        if (!fresh && stored.tags[tile] === row[0] && (stored.ids[tile] ?? null) === row[1] && (stored.until[tile] ?? null) === row[2]) continue;
        statements.push(db.prepare(tileSql).bind(tile, ...row));
    }
    return statements;
}

// ---- what the map showed changing

const changeSql = `INSERT OR REPLACE INTO territory_changes (at, tile, kind, tag, from_tag, aid, from_aid, since) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`;
const protectionSql = 'INSERT OR REPLACE INTO territory_protections (at, tile, until, was, since) VALUES (?1, ?2, ?3, ?4, ?5)';

/** The statements that record changes, `{ id, kind, tag, from, aid, fromAid, at, since }` (`id` the tile). */
export const changeStatements = (db, changes) =>
    changes.map((change) => db.prepare(changeSql).bind(change.at, change.id, change.kind, change.tag, change.from ?? null, change.aid ?? null, change.fromAid ?? null, change.since));

/** The statements that record protection rows, `{ id, until, was, at, since }`. */
export const protectionStatements = (db, rows) => rows.map((row) => db.prepare(protectionSql).bind(row.at, row.id, row.until, row.was ?? null, row.since));

/**
 * The newest `HISTORY_LIMIT` changes, newest first and, within one read, the takes above the abandons (the abandon happened first), each in the map's reading order (`withinRead`; none before the first one is found), and whether there are older ones left
 * out (`truncated`), as the route's JSON text.
 */
export async function readChanges(db) {
    const { results } = await db
        .prepare('SELECT at, tile, kind, tag, from_tag, aid, from_aid, since FROM territory_changes ORDER BY at DESC, tile LIMIT ?1')
        .bind(HISTORY_LIMIT + 1)
        .all();
    const changes = results
        .slice(0, HISTORY_LIMIT)
        .map((row) => ({ id: row.tile, kind: row.kind, tag: row.tag, from: row.from_tag, aid: row.aid, fromAid: row.from_aid, at: row.at, since: row.since }))
        .sort((a, b) => b.at - a.at || withinRead(a, b));
    return JSON.stringify({ changes, truncated: results.length > HISTORY_LIMIT });
}

// ---- the plan

/** The plan, `{ version, owners, steps }` (public/territory/plan.js); an empty one before the first save, or if the stored one is broken. */
export async function readState(db) {
    const [plan, steps, marks, owners] = await Promise.all([
        db.prepare('SELECT version FROM territory_plan WHERE id = 1').first(),
        db.prepare('SELECT step, date FROM territory_plan_steps ORDER BY step').all(),
        db.prepare('SELECT step, tile, action FROM territory_plan_marks ORDER BY step, action, position').all(),
        db.prepare('SELECT tile, alliance_id FROM territory_owners').all(),
    ]);
    if (!plan) return emptyState();
    const doc = {
        version: plan.version,
        owners: Object.fromEntries(owners.results.map((row) => [row.tile, row.alliance_id])),
        steps: steps.results.map(({ step, date }) => {
            const own = marks.results.filter((mark) => mark.step === step);
            const tiles = (action) => own.filter((mark) => mark.action === action).map((mark) => mark.tile);
            return { take: tiles('take'), release: tiles('release'), ...(date ? { date } : {}) };
        }),
    };
    return validState(doc) ?? emptyState();
}

/** The statements that make `state` (valid, `validState`'s answer) the stored plan. */
export function stateStatements(db, state) {
    const statements = [
        db.prepare('DELETE FROM territory_plan_marks'),
        db.prepare('DELETE FROM territory_plan_steps'),
        db.prepare('DELETE FROM territory_owners'),
        db.prepare('INSERT INTO territory_plan (id, version) VALUES (1, ?1) ON CONFLICT (id) DO UPDATE SET version = excluded.version').bind(state.version),
    ];
    state.steps.forEach((step, index) => {
        statements.push(db.prepare('INSERT INTO territory_plan_steps (step, date) VALUES (?1, ?2)').bind(index + 1, step.date ?? null));
        for (const action of ['take', 'release']) {
            step[action].forEach((tile, position) => statements.push(db.prepare('INSERT INTO territory_plan_marks (step, tile, action, position) VALUES (?1, ?2, ?3, ?4)').bind(index + 1, tile, action, position)));
        }
    });
    for (const [tile, allianceId] of Object.entries(state.owners)) statements.push(db.prepare('INSERT INTO territory_owners (tile, alliance_id) VALUES (?1, ?2)').bind(tile, allianceId));
    return statements;
}
