/**
 * The tools' documents in D1 (table `documents`). A Worker on the free plan may make 50 database queries per run, and a
 * `batch()` counts as one, so everything that writes several rows goes through a batch.
 */

const PUT = `INSERT INTO documents (tool, id, json) VALUES (?1, ?2, ?3)
    ON CONFLICT (tool, id) DO UPDATE SET json = excluded.json`;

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
export function putStatement(db, tool, id, value) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return db.prepare(PUT).bind(tool, String(id), text);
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

/** One field of a document (a SQLite JSON path such as `$.me`), parsed; null where the document or the field is missing. Only that field leaves the database. */
export async function getDocField(db, tool, id, path) {
    const row = await db.prepare('SELECT json_quote(json_extract(json, ?3)) AS value FROM documents WHERE tool = ?1 AND id = ?2').bind(tool, id, path).first();
    return row ? JSON.parse(row.value) : null;
}

/** The ids of a tool's documents, sorted: no document is read. */
export async function getDocIds(db, tool) {
    const { results } = await db.prepare('SELECT id FROM documents WHERE tool = ?1 ORDER BY id').bind(tool).all();
    return results.map((row) => row.id);
}

/** The documents of one tool with these ids as `[{ id, json }]` (the text, unparsed), by id. */
export async function getTextsById(db, tool, ids) {
    if (!ids.length) return [];
    const { results } = await db
        .prepare('SELECT id, json FROM documents WHERE tool = ?1 AND id IN (SELECT value FROM json_each(?2)) ORDER BY id')
        .bind(tool, JSON.stringify(ids.map(String)))
        .all();
    return results;
}
