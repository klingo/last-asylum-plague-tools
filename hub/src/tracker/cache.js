/**
 * What the tracker answered, shared by every tool (D1 table `tracker_cache`). A caller says how old an answer it still
 * takes (`maxAge`, ms), so a profile one tool read is free for another. Only good answers are kept. Several are read in
 * one query and written in one batch (a run may make 50 queries).
 */

/** Rows older than this are dropped (`prune`): nobody takes an answer that old. */
export const KEEP_MS = 86_400_000;

/** `Map(key > { body, fetchedAt })` of the keys that have an answer newer than `maxAge`. */
export async function readCache(db, keys, maxAge, now = new Date()) {
    const found = new Map();
    if (!keys.length || maxAge <= 0) return found;
    const { results } = await db
        .prepare('SELECT url, body, fetched_at FROM tracker_cache WHERE url IN (SELECT value FROM json_each(?1)) AND fetched_at > ?2')
        .bind(JSON.stringify(keys), now.getTime() - maxAge)
        .all();
    for (const row of results) found.set(row.url, { body: JSON.parse(row.body), fetchedAt: row.fetched_at });
    return found;
}

/** Keeps `[[key, body], ...]`. */
export async function writeCache(db, entries, now = new Date()) {
    if (!entries.length) return;
    const put = db.prepare(
        `INSERT INTO tracker_cache (url, body, fetched_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (url) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at`,
    );
    await db.batch(entries.map(([key, body]) => put.bind(key, JSON.stringify(body), now.getTime())));
}

/** Drops them; returns how many there were. */
export async function prune(db, now = new Date()) {
    const { meta } = await db.prepare('DELETE FROM tracker_cache WHERE fetched_at < ?1').bind(now.getTime() - KEEP_MS).run();
    return meta.changes;
}
