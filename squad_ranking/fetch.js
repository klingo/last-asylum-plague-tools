/**
 * Takes today's snapshot of the alliance's squads and adds it to the players' files in `data/players/` (and writes
 * `data/meta.json`): one request for the roster plus one per member (about 95 for 94 members), against the key's daily
 * limit. The GitHub workflow `squads.yml` (started twice a day by `trigger/`) runs it; by hand it is the same:
 *
 *   npm run fetch
 *
 * The key is `LAT_API_KEY` from the environment (the workflow's secret) or from `.dev.vars` (git-ignored,
 * `KEY=value` lines); the first of several, comma separated. Exits with 1, writing nothing, when the run can't
 * produce a complete snapshot (see `snapshot.js`).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ALLIANCE, SERVER } from './src/config.js';
import { SnapshotError, takeSnapshot } from './src/snapshot.js';
import { DATA_DIR, saveSnapshot } from './src/store.js';

const FOLDER = fileURLToPath(new URL('.', import.meta.url));

/** The `KEY=value` lines of a `.dev.vars` file. */
export function parseDotenv(text) {
    const vars = {};
    for (const line of text.split(/\r?\n/)) {
        const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (match) vars[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
    }
    return vars;
}

function readFileOr(path, fallback) {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        return fallback;
    }
}

async function main() {
    const keys = process.env.LAT_API_KEY ?? parseDotenv(readFileOr(`${FOLDER}.dev.vars`, '')).LAT_API_KEY;
    const apiKey = keys?.split(',')[0].trim();
    if (!apiKey) {
        console.error('No API key: put LAT_API_KEY=... in .dev.vars (or set it in the environment).');
        return 1;
    }
    try {
        const { snapshot, remaining } = await takeSnapshot({ apiKey, server: SERVER, alliance: ALLIANCE });
        const { players, removed } = saveSnapshot(DATA_DIR, snapshot);
        const withSquads = snapshot.members.filter((member) => member.squads?.length).length;
        console.log(
            `${snapshot.members.length} members of ${ALLIANCE}, ${withSquads} with squads, ` +
                `${snapshot.failed.length} failed; requests left today: ${remaining ?? 'unknown'}; ` +
                `${players} player files in ${DATA_DIR}, ${removed.length} deleted (no day left)`,
        );
        for (const { uid, name, status } of snapshot.failed) console.warn(`  ${name} (${uid}): ${status}`);
        return 0;
    } catch (error) {
        if (!(error instanceof SnapshotError)) throw error;
        console.error(error.message);
        return 1;
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    process.exitCode = await main();
}
