/**
 * The tools' documents in D1 (table `documents`). A Worker on the free plan may make 50 database queries per run, and a
 * `batch()` counts as one, so everything that writes several rows goes through a batch.
 */

const PUT = `INSERT INTO documents (tool, id, json, updated_at) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT (tool, id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`;

/** One document, parsed; null where there is none. */
export async function getDoc(db, tool, id) {
    const row = await db.prepare('SELECT json FROM documents WHERE tool = ?1 AND id = ?2').bind(tool, id).first();
    return row ? JSON.parse(row.json) : null;
}

/** The documents of one or several tools as `[{ tool, id, json }]` (the text, unparsed), by tool and id. */
export async function getTexts(db, ...tools) {
    const marks = tools.map((_, i) => `?${i + 1}`).join(', ');
    const { results } = await db
        .prepare(`SELECT tool, id, json FROM documents WHERE tool IN (${marks}) ORDER BY tool, id`)
        .bind(...tools)
        .all();
    return results;
}

/** The statement that writes a document; `value` is stored as JSON, a string as it is (a text that already is JSON). */
export function putStatement(db, tool, id, value, now = Date.now()) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return db.prepare(PUT).bind(tool, String(id), text, now);
}

export const putDoc = (db, tool, id, value) => putStatement(db, tool, id, value).run();

export const deleteStatement = (db, tool, id) => db.prepare('DELETE FROM documents WHERE tool = ?1 AND id = ?2').bind(tool, String(id));

/** The statement that deletes a tool's documents whose id sorts before `id` (ids that are dates: the days that are too old). */
export const deleteBeforeStatement = (db, tool, id) => db.prepare('DELETE FROM documents WHERE tool = ?1 AND id < ?2').bind(tool, String(id));

/** The texts of a tool's newest `limit` documents, by id sorting downwards (ids that sort by time). */
export async function latestDocs(db, tool, limit) {
    const { results } = await db.prepare('SELECT json FROM documents WHERE tool = ?1 ORDER BY id DESC LIMIT ?2').bind(tool, limit).all();
    return results.map((row) => row.json);
}
