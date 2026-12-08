/**
 * Step 2 of the move to the hub (one-off, to be deleted after it): asks the old tools and the hub for the same things and
 * says where they differ. Reads only.
 *
 *   OLD_PLUNDER_TOKEN=... OLD_ARENA_TOKEN=... ACTION_PASSWORD=... node scripts/compare.js https://last-asylum.<you>.workers.dev
 *
 * A tool whose old token is not given is left out. The squad ranking needs none (the old page and its data are public).
 */
import { fileURLToPath } from 'node:url';
import { rankingFrom } from '../public/squads/ranking.js';

const OLD = {
    plunder: 'https://last-asylum-plunder-watch.klingo.workers.dev/api/list',
    arena: 'https://last-asylum-arena-compare.klingo.workers.dev/api/list',
    squads: 'https://klingo.github.io/last-asylum-plague-tools/squads/api/ranking.json',
};

/** What differs between the two Plunder lists: the targets, their shares and places. */
export function comparePlunder(old, hub) {
    const rows = (list) => new Map(list.targets.map((t) => [t.uid, `${t.nick} ${t.kid}:${t.x}:${t.y} ${JSON.stringify(t.ratio)}`]));
    return compareMaps(rows(old), rows(hub));
}

/** What differs between the two Arena lists: the players, how many days each has and their latest might. */
export function compareArena(old, hub) {
    const rows = (list) => new Map(list.players.map((p) => [p.uid, `${p.name} days=${p.trend.length} power=${p.latest?.snap.power ?? '-'}`]));
    return compareMaps(rows(old), rows(hub));
}

/** What differs between the two squad rankings: who is a member, their place and total. */
export function compareSquads(old, hub) {
    const rows = (ranking) => new Map(ranking.members.map((m) => [String(m.uid), `${m.name} place=${m.place} total=${m.total}`]));
    return compareMaps(rows(old), rows(hub));
}

function compareMaps(old, hub) {
    const differences = [];
    for (const [id, value] of old) {
        if (!hub.has(id)) differences.push(`only in the old: ${value}`);
        else if (hub.get(id) !== value) differences.push(`old: ${value} | hub: ${hub.get(id)}`);
    }
    for (const [id, value] of hub) if (!old.has(id)) differences.push(`only in the hub: ${value}`);
    return differences;
}

async function get(url, password) {
    const response = await fetch(url, { headers: password ? { Authorization: `Bearer ${password}` } : {} });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response.json();
}

async function main() {
    const base = process.argv[2]?.replace(/\/$/, '');
    const password = process.env.ACTION_PASSWORD;
    if (!base) {
        console.error('Give the address of the hub: node scripts/compare.js https://...');
        return 1;
    }
    const checks = [
        ['Plunder Watch', process.env.OLD_PLUNDER_TOKEN, async () => comparePlunder(await get(OLD.plunder, process.env.OLD_PLUNDER_TOKEN), await get(`${base}/api/plunder/list`, password))],
        ['Arena Compare', process.env.OLD_ARENA_TOKEN, async () => compareArena(await get(OLD.arena, process.env.OLD_ARENA_TOKEN), await get(`${base}/api/arena/list`, password))],
        ['Squad ranking', true, async () => compareSquads(await get(OLD.squads), rankingFrom(await get(`${base}/api/squads/data`)).ranking)],
    ];
    let different = 0;
    for (const [name, wanted, check] of checks) {
        if (!wanted) {
            console.log(`${name}: left out (no token for the old one)`);
            continue;
        }
        try {
            const differences = await check();
            different += differences.length;
            console.log(`${name}: ${differences.length ? `${differences.length} difference(s)` : 'the same'}`);
            for (const line of differences.slice(0, 20)) console.log(`  ${line}`);
        } catch (error) {
            different++;
            console.log(`${name}: ${error.message}`);
        }
    }
    return different ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main();
