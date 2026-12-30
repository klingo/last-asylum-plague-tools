/**
 * The daily sweep of every server's boards, taken a part at a time: a free Worker may send 50 requests and use 10 ms of CPU per
 * run, and the tracker knows about 460 servers. Both routes are the website's (no key, so nothing of the key budget): the
 * server list and each server's ranks. The cron runs every 2 minutes from 03:00 to 07:59 UTC (cron.js); each run (`tick`) does
 * the next part of the day's job (`documents`, 'ranks' / 'job'):
 *
 *   1. list     the server list and the home server's boards (2 requests): its top 100 of each player board are the probes
 *               that every other server's board is counted against (count.js)
 *   2. fetch    `BATCH` servers a run: counted at once, their compact boards kept as the latest copy ('server_ranks' / sid:
 *               all six boards, overwritten every day). A server that fails is tried once more later, then it is `failed`.
 *               A server the tracker has no answer for (404) is `empty`.
 *   3. finish   'world_ranks' / 'latest' (the home server's rows with their world rank, what the page shows) and the day's
 *               ranks ('world_rank_days' / date, compact); days older than `HISTORY_DAYS` are deleted
 *
 * Nothing reaches 'world_ranks' before every server was tried: a sweep that can't finish (too many failures, the window
 * ending first) leaves yesterday's ranks as they were. The answers are not put into the tracker cache (about 110 KB each).
 * Servers that failed once the sweep is over are named in 'latest', and no rank is exact then (count.js).
 */
import { homeServer } from '../../base.js';
import { deleteBeforeStatement, getDoc, putDoc, putStatement } from '../../db.js';
import { askSite } from '../../tracker/index.js';
import { utcDay } from '../../tracker/keys.js';
import { addServer, dayRanks, newCount, probesOf, worldRows } from './count.js';
import { compactBoards } from './snapshot.js';

export const BATCH = 5;
export const HISTORY_DAYS = 90;
/** More failed servers than this share of the list and the sweep stops: the tracker is down or refusing, not a few servers. */
const MAX_FAILED_SHARE = 0.1;
const ATTEMPTS = 2;

/** The day a moment belongs to, the job's identity: `2026-12-11`. */
export const slotOf = utcDay;

/** The first day that is kept: `HISTORY_DAYS` days up to and including `slot`. */
const firstKeptDay = (slot) => new Date(Date.parse(`${slot}T00:00:00Z`) - (HISTORY_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);

const stop = (job, error) => {
    console.error(`world rank sweep stopped, nothing saved: ${error}`);
    return { slot: job.slot, phase: 'failed', error };
};

const retryable = (status) => status === 0 || status >= 500;
const ranksPath = (sid) => `/api/servers/catalog/${sid}/ranks`;

async function takeList(env, job, now) {
    const server = await homeServer(env);
    if (server === null) return stop(job, 'no home server');
    const [list, ranks] = await askSite(env, ['/api/servers', ranksPath(server)], { now });
    const servers = list.body?.servers;
    const home = ranks.ok ? compactBoards(ranks.body, { avatars: true }) : null; // the home server's rows are shown, with their pictures
    if (!list.ok || !Array.isArray(servers) || !home) {
        if ((retryable(list.status) || retryable(ranks.status)) && job.attempts + 1 < ATTEMPTS) return { ...job, attempts: job.attempts + 1 };
        return stop(job, `no server list or no boards of server ${server} (${list.status}, ${ranks.status})`);
    }
    const sids = servers.filter((entry) => Number.isSafeInteger(entry?.sid) && entry.sid > 0 && entry.n > 0).map((entry) => entry.sid);
    const queue = [...new Set(sids)].filter((sid) => sid !== server);
    const probes = probesOf(home.boards);
    const count = newCount(probes);
    addServer(count, probes, home.boards); // the home server's own board counts like any other
    await putStatement(env.DB, 'server_ranks', server, { sid: server, ...home }).run();
    return {
        ...job,
        phase: 'fetch',
        server,
        listed: queue.length + 1,
        queue,
        retried: [],
        failed: [],
        read: 1,
        empty: 0,
        pulled_at: home.pulled_at,
        home: home.boards,
        count,
    };
}

async function fetchServers(env, job, now) {
    const batch = job.queue.slice(0, BATCH);
    const queue = job.queue.slice(BATCH);
    const answers = await askSite(env, batch.map(ranksPath), { now });
    const probes = probesOf(job.home);
    const retried = [...job.retried];
    const failed = [...job.failed];
    let { read, empty } = job;
    const statements = [];
    for (const [index, sid] of batch.entries()) {
        const answer = answers[index];
        const compact = answer.ok ? compactBoards(answer.body) : null;
        if (compact) {
            addServer(job.count, probes, compact.boards);
            statements.push(putStatement(env.DB, 'server_ranks', sid, { sid, ...compact }));
            read += 1;
        } else if (answer.status === 404) {
            empty += 1;
        } else if (retried.includes(sid)) {
            failed.push(sid);
        } else {
            retried.push(sid);
            queue.push(sid); // another run, later
        }
    }
    if (statements.length) await env.DB.batch(statements);
    if (failed.length > MAX_FAILED_SHARE * job.listed) return stop(job, `${failed.length} of ${job.listed} servers failed`);
    return { ...job, phase: queue.length ? 'fetch' : 'finish', queue, retried, failed, read, empty };
}

async function finish(env, job, now) {
    const boards = worldRows(job.home, job.count, job.failed.length === 0);
    const latest = {
        day: job.slot,
        at: now.toISOString(),
        server: job.server,
        listed: job.listed,
        read: job.read,
        empty: job.empty,
        failed: job.failed,
        pulled_at: job.pulled_at,
        boards,
    };
    await env.DB.batch([
        putStatement(env.DB, 'world_ranks', 'latest', latest),
        putStatement(env.DB, 'world_rank_days', job.slot, dayRanks(boards)),
        deleteBeforeStatement(env.DB, 'world_rank_days', firstKeptDay(job.slot)),
    ]);
    console.log(`world ranks saved: ${job.read} of ${job.listed} servers read, ${job.failed.length} failed`);
    return { slot: job.slot, phase: 'done', read: job.read, failed: job.failed.length };
}

/** Does the next part of today's job. */
export async function tick(env, now = new Date()) {
    let job = await getDoc(env.DB, 'ranks', 'job');
    if (job?.slot !== slotOf(now)) job = { slot: slotOf(now), phase: 'list', attempts: 0 };
    const step = { list: takeList, fetch: fetchServers, finish }[job.phase];
    if (!step) return job; // done or failed: nothing more today
    const next = await step(env, job, now);
    await putDoc(env.DB, 'ranks', 'job', next);
    return next;
}
