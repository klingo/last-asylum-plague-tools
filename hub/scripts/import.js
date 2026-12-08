/**
 * Step 2 of the move to the hub (one-off, to be deleted after it): turns the old tools' data into `migrate/import.sql`.
 *
 *   node scripts/import.js
 *   npx wrangler d1 execute last-asylum --remote --file migrate/import.sql      (--local for the dev server)
 *
 * It reads `migrate/plunder.json` and `migrate/arena.json` (the old Workers' KV entry `state`, exported with
 * `npx wrangler kv key get state --namespace-id <id> --remote`) and the squad ranking's data
 * (`../squad_ranking/data`: `players/<uid>.json` and `meta.json`). Whatever is missing is left out and said so. Running
 * it again replaces what it wrote before.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parsePlayer } from '../public/squads/players.js';

const HUB = fileURLToPath(new URL('..', import.meta.url));
// D1 takes statements of up to 100 KB: a longer value is written in parts (characters; some are several bytes).
export const CHUNK = 30_000;

const quote = (text) => `'${text.replaceAll("'", "''")}'`;

/** The statements that store one document. */
export function statements(tool, id, json, now) {
    const parts = [];
    for (let i = 0; i < json.length; ) {
        let end = Math.min(i + CHUNK, json.length);
        const last = json.charCodeAt(end - 1);
        if (end < json.length && last >= 0xd800 && last <= 0xdbff) end -= 1; // never cut a character in two
        parts.push(json.slice(i, end));
        i = end;
    }
    const [first, ...rest] = parts;
    const where = `tool = ${quote(tool)} AND id = ${quote(String(id))}`;
    return [
        `INSERT OR REPLACE INTO documents (tool, id, json, updated_at) VALUES (${quote(tool)}, ${quote(String(id))}, ${quote(first)}, ${now});`,
        ...rest.map((part) => `UPDATE documents SET json = json || ${quote(part)} WHERE ${where};`),
    ];
}

/** The documents of what was found: `{ documents: [[tool, id, json]], report: [text] }`. */
export function documentsOf({ plunder, arena, squads }) {
    const documents = [];
    const report = [];
    if (plunder) {
        if (!plunder.targets || typeof plunder.targets !== 'object') throw new Error('plunder.json has no targets');
        documents.push(['plunder', 'state', JSON.stringify(plunder)]);
        report.push(`Plunder Watch: ${Object.keys(plunder.targets).length} targets`);
    } else report.push('Plunder Watch: nothing to import');
    if (arena) {
        if (!arena.players || typeof arena.players !== 'object') throw new Error('arena.json has no players');
        const { players, lastAttemptAt, ...meta } = arena;
        documents.push(['arena', 'meta', JSON.stringify(meta)]);
        for (const [uid, player] of Object.entries(players)) documents.push(['arena_players', uid, JSON.stringify(player)]);
        const days = Object.values(players).reduce((sum, player) => sum + (player.days?.length ?? 0), 0);
        report.push(`Arena Compare: ${Object.keys(players).length} players, ${days} days`);
    } else report.push('Arena Compare: nothing to import');
    if (squads?.files.length) {
        for (const { name, text } of squads.files) {
            const { uid } = parsePlayer(text, name); // throws on a file that cannot be read back
            documents.push(['squad_players', String(uid), text]);
        }
        if (squads.meta) documents.push(['squads', 'meta', JSON.stringify(squads.meta)]);
        report.push(`Squad ranking: ${squads.files.length} players, data of ${squads.meta?.date ?? 'an unknown day'}`);
    } else report.push('Squad ranking: nothing to import');
    return { documents, report };
}

/** JSON of a file, null where there is none. A KV export may start with a byte order mark (PowerShell writes one). */
function readJson(path) {
    if (!existsSync(path)) return null;
    const raw = readFileSync(path);
    const text = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8');
    return JSON.parse(text.replace(/^﻿/, ''));
}

function readSquads(dir) {
    const players = join(dir, 'players');
    if (!existsSync(players)) return null;
    const files = readdirSync(players)
        .filter((name) => /^\d+\.json$/.test(name))
        .map((name) => ({ name, text: readFileSync(join(players, name), 'utf8') }));
    return { files, meta: readJson(join(dir, 'meta.json')) };
}

function main() {
    const { values } = parseArgs({
        options: {
            from: { type: 'string', default: join(HUB, 'migrate') },
            squads: { type: 'string', default: join(HUB, '..', 'squad_ranking', 'data') },
        },
    });
    const { documents, report } = documentsOf({
        plunder: readJson(join(values.from, 'plunder.json')),
        arena: readJson(join(values.from, 'arena.json')),
        squads: readSquads(values.squads),
    });
    const now = Date.now();
    mkdirSync(values.from, { recursive: true });
    const out = join(values.from, 'import.sql');
    writeFileSync(out, `${documents.flatMap(([tool, id, json]) => statements(tool, id, json, now)).join('\n')}\n`, 'utf8');
    for (const line of report) console.log(line);
    console.log(`${documents.length} documents written to ${out}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
