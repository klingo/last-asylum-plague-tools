/**
 * The ranking page as a static site (for GitHub Pages): `npm run build [-- --out DIR]`, default `site/`.
 *
 * Copies `viewer/` (the page, its script and styles, `i18n/<language>.json`) and writes the files the page fetches:
 * `api/ranking.json` (the members, the former members, the dates, the alliance tag and the windows the page mentions; from
 * `table.buildTable`) and `api/players/<uid>.json`
 * (one player's history and squads, loaded when a row is opened). The page fetches them with relative URLs, so it works
 * below any path (the workflow puts it at `<site>/squads/`). With no snapshot yet the ranking is empty and the page says
 * so. The folder `--out` is replaced.
 *
 * The files hold the alliance members' names: the page asks search engines not to index it, which is a request and no
 * protection.
 */
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ALLIANCE, HISTORY_DAYS, STALE_SQUAD_DAYS, WINDOW_DAYS } from './src/config.js';
import { readSnapshots, DATA_DIR } from './src/store.js';
import { buildTable } from './src/table.js';

const FOLDER = fileURLToPath(new URL('.', import.meta.url));
export const VIEWER_DIR = join(FOLDER, 'viewer');

function writeJson(path, value) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(value), 'utf8');
}

/** Writes the site for `snapshots` into `out` (replacing it); returns the paths of the api files written. */
export function buildSite(snapshots, out, viewerDir = VIEWER_DIR) {
    const table = buildTable(snapshots);
    rmSync(out, { recursive: true, force: true });
    cpSync(viewerDir, out, { recursive: true });
    const { players, ...ranking } = table;
    const written = [join(out, 'api', 'ranking.json')];
    // the page can't import src/config.js, so the rules it tells the reader about travel with the ranking
    writeJson(written[0], { ...ranking, alliance: ALLIANCE, windowDays: WINDOW_DAYS, staleDays: STALE_SQUAD_DAYS, historyDays: HISTORY_DAYS });
    for (const player of players) {
        const path = join(out, 'api', 'players', `${player.uid}.json`);
        writeJson(path, player);
        written.push(path);
    }
    return written;
}

function main() {
    const { values } = parseArgs({ options: { out: { type: 'string', default: join(FOLDER, 'site') } } });
    const written = buildSite(readSnapshots(DATA_DIR), values.out);
    console.log(`${written.length - 1} player file(s) and the ranking written to ${values.out}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
