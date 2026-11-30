/**
 * Looks one player up on the tracker and prints their shield, alliance and position: a manual check, not part of the
 * Worker (it spends 1 request of the key's 1000 a day).
 *
 *   npm run check -- QueenSirox            a name on the server of wrangler.toml
 *   npm run check -- 114812657791          a player id
 *   npm run check -- QueenSirox --server 128
 *   npm run check -- QueenSirox --full     the tracker's whole answer as JSON
 *
 * The key is `LAT_API_KEY` from the environment or from `.dev.vars` (git-ignored, `KEY=value` lines).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getPlayer, getPlayerByName } from './src/api.js';
import { allianceOf, formatPower } from './src/watch.js';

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

/** `SERVER` of a wrangler.toml's `[vars]` (null if there is none). */
export function readServer(toml) {
    const match = toml.match(/^SERVER\s*=\s*(\d+)/m);
    return match ? Number(match[1]) : null;
}

function hoursAgo(seconds, now) {
    return typeof seconds === 'number' ? `${Math.max(0, (now / 1000 - seconds) / 3600).toFixed(1)} h ago` : 'unknown';
}

/** A profile as a few lines. */
export function describe(profile, remaining, now = Date.now()) {
    const shield = { 1: 'shielded', 0: 'UNSHIELDED' }[profile.shielding] ?? 'unknown';
    const tag = allianceOf(profile);
    const where = profile.x == null || profile.y == null ? 'unknown' : `X ${profile.x} : Y ${profile.y}`;
    return [
        `${profile.nick} [${tag || 'no alliance'}] (K${profile.sid ?? profile.kid})  id ${profile.uid}`,
        `  shield:    ${shield}`,
        `  position:  ${where}`,
        `  power:     ${formatPower(profile.power)}`,
        `  map scan:  ${hoursAgo(profile.map_updated_at, now)}`,
        `  last seen: ${hoursAgo(profile.last_seen_at, now)}`,
        `  requests left today: ${remaining ?? 'unknown'}`,
    ].join('\n');
}

function readFileOr(path, fallback) {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        return fallback;
    }
}

async function main(argv) {
    const args = [...argv];
    const serverAt = args.indexOf('--server');
    const serverArg = serverAt >= 0 ? Number(args.splice(serverAt, 2)[1]) : null;
    const full = args.includes('--full');
    const target = args.find((arg) => !arg.startsWith('--'));
    const apiKey = process.env.LAT_API_KEY ?? parseDotenv(readFileOr(`${FOLDER}.dev.vars`, '')).LAT_API_KEY;
    const server = serverArg ?? readServer(readFileOr(`${FOLDER}wrangler.toml`, ''));
    if (!target) return fail('Usage: npm run check -- <name or player id> [--server N] [--full]');
    if (!apiKey) return fail('No API key: put LAT_API_KEY=... in .dev.vars (or set it in the environment).');

    const byId = /^\d{6,}$/.test(target);
    if (!byId && !server) return fail('No server: add --server N, or SERVER to wrangler.toml.');
    const result = byId ? await getPlayer(apiKey, target, true) : await getPlayerByName(apiKey, server, target, true);
    if (!result.ok) {
        const reason = result.body?.detail ?? result.body?.error ?? (result.error || '');
        console.error(`The tracker answered ${result.status}${reason ? `: ${JSON.stringify(reason)}` : ''}`);
        if (result.body?.matches) console.error(JSON.stringify(result.body.matches, null, 2));
        return 1;
    }
    console.log(full ? JSON.stringify(result.body, null, 2) : describe(result.body, result.remaining));
    return 0;
}

function fail(message) {
    console.error(message);
    return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    process.exitCode = await main(process.argv.slice(2));
}
