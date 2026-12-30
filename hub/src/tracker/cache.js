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

/**
 * Like `readCache` for views of a map, but only their clock: `Map(key > { body: { scanAt, serverMs }, fetchedAt })`. SQLite picks the two numbers
 * out of the stored JSON, so the Worker parses none of the (up to a few hundred KB) bodies where only the time of the last scan is asked.
 */
export async function readClocks(db, keys, maxAge, now = new Date()) {
    const found = new Map();
    if (!keys.length || maxAge <= 0) return found;
    const { results } = await db
        .prepare(
            `SELECT url, json_extract(body, '$.scanAt') AS scanAt, json_extract(body, '$.serverMs') AS serverMs, fetched_at
             FROM tracker_cache WHERE url IN (SELECT value FROM json_each(?1)) AND fetched_at > ?2`,
        )
        .bind(JSON.stringify(keys), now.getTime() - maxAge)
        .all();
    for (const row of results) found.set(row.url, { body: { scanAt: row.scanAt, serverMs: row.serverMs }, fetchedAt: row.fetched_at });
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

/**
 * Takes the lease `key` for `ttlMs` unless one that is still running is held: true for the run that got it. One conditional
 * upsert, so of several runs at once only one gets it. It lives in this table (`prune` drops it later) and has no body.
 */
export async function claimLease(db, key, ttlMs, now = new Date()) {
    const { meta } = await db
        .prepare(
            `INSERT INTO tracker_cache (url, body, fetched_at) VALUES (?1, 'null', ?2)
             ON CONFLICT (url) DO UPDATE SET fetched_at = excluded.fetched_at WHERE tracker_cache.fetched_at <= ?3`,
        )
        .bind(key, now.getTime(), now.getTime() - ttlMs)
        .run();
    return meta.changes > 0;
}

/**
 * Lets a lease go (the work it guarded is done), so the next run needs not wait for its time to run out. The row stays, as an expired one (`fetched_at` 0; `prune` drops it
 * overnight): the next claim then updates it, which writes one row where a delete and a new insert wrote two rows and two index entries, every minute for Player Watch.
 */
export const releaseLease = (db, key) => db.prepare('UPDATE tracker_cache SET fetched_at = 0 WHERE url = ?1').bind(key).run();

/** Drops them; returns how many there were. */
export async function prune(db, now = new Date()) {
    const { meta } = await db.prepare('DELETE FROM tracker_cache WHERE fetched_at < ?1').bind(now.getTime() - KEEP_MS).run();
    return meta.changes;
}
