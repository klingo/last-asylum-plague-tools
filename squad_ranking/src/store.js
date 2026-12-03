/**
 * The files of `data/`, committed (the history lives in git): `players/<uid>.json`, one per player with the last
 * `HISTORY_DAYS` days (the format is in `players.js`), and `meta.json`, the newest run's fetch time and its failed reads
 * (`{ date, fetched_at, server, alliance, failed }`). A rerun on the same day replaces that day's entries.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applySnapshot, formatPlayer, parsePlayer, snapshotsFromPlayers } from './players.js';

/** The tool's own `data/` folder. */
export const DATA_DIR = fileURLToPath(new URL('../data/', import.meta.url));

const PLAYER_FILE = /^(\d+)\.json$/;
const playersDir = (dir) => join(dir, 'players');

/** Every player file of `dir` as a Map by uid (empty when there is no folder or no file yet). */
export function readPlayers(dir) {
    let names;
    try {
        names = readdirSync(playersDir(dir));
    } catch {
        return new Map();
    }
    const players = new Map();
    for (const name of names.filter((file) => PLAYER_FILE.test(file)).sort()) {
        const player = parsePlayer(readFileSync(join(playersDir(dir), name), 'utf8'), `players/${name}`);
        players.set(player.uid, player);
    }
    return players;
}

/** Writes the players' files and deletes those of the `removed` uids. */
export function writePlayers(dir, players, removed = []) {
    mkdirSync(playersDir(dir), { recursive: true });
    for (const player of players.values()) writeFileSync(join(playersDir(dir), `${player.uid}.json`), formatPlayer(player), 'utf8');
    for (const uid of removed) rmSync(join(playersDir(dir), `${uid}.json`), { force: true });
}

/** The newest run's `meta.json`, or `null` before the first run. */
export function readMeta(dir) {
    try {
        return JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
    } catch {
        return null;
    }
}

/** Writes `meta.json` from a snapshot. */
export function writeMeta(dir, snapshot) {
    mkdirSync(dir, { recursive: true });
    const { date, fetched_at, server, alliance, failed } = snapshot;
    writeFileSync(join(dir, 'meta.json'), `${JSON.stringify({ date, fetched_at, server, alliance, failed }, null, 2)}\n`, 'utf8');
}

/**
 * Merges a snapshot into the players' files of `dir` and writes them and `meta.json` (all computed first, so an error
 * while reading leaves the folder as it was). Returns `{ players, removed }`: how many player files there are now and the
 * uids whose file was deleted (no day left within `HISTORY_DAYS`).
 */
export function saveSnapshot(dir, snapshot) {
    const { players, removed } = applySnapshot(readPlayers(dir), snapshot);
    writePlayers(dir, players, removed);
    writeMeta(dir, snapshot);
    return { players: players.size, removed };
}

/** The day by day snapshots of everything in `dir`, for the table (none before the first run). */
export function readSnapshots(dir) {
    return snapshotsFromPlayers(readPlayers(dir), readMeta(dir));
}
