/**
 * The twice-a-day snapshot of the alliance's squads, taken a part at a time: a free Worker may send 50 requests and use
 * 10 ms of CPU per run, and the alliance has about 95 members. The cron runs every 2 minutes during the 09:00 and 21:00
 * UTC hours; each run (`tick`) does the next part of the hour's job (`documents`, 'squads' / 'job'):
 *
 *   1. roster   the alliance's member list (1 request)
 *   2. fetch    `BATCH` profiles a run, live (`?fresh=1`); one that fails without an answer or with a 5xx is tried once
 *               more in a later run, from the tracker's cache, and then recorded in `failed`
 *   3. merge    `MERGE_BATCH` players a run go into their files ('squad_players' / uid, the format of
 *               public/squads/players.js), then 'squads' / 'meta' says when the data is from
 *
 * Nothing is written to the players before every member has been read: a run that can't produce a complete snapshot (no
 * roster, no key with requests left, or the hour ending first) leaves them as they were. The next hour starts anew.
 * The page builds the ranking from the files itself (public/squads/table.js).
 */
import { applySnapshot, formatPlayer, parsePlayer } from '../../../public/squads/players.js';
import { deleteStatement, getDoc, getTexts, putDoc, putStatement } from '../../db.js';
import { askApi } from '../../tracker/index.js';
import { memberFromRoster, withProfile } from './snapshot.js';

export const BATCH = 35;
export const MERGE_BATCH = 20;
const ATTEMPTS = 2;
/** How old a profile another tool read still counts (ms). */
const MAX_AGE = 60 * 60_000;

/** The hour a moment belongs to, the job's identity: `2026-12-08T09`. */
export const slotOf = (now) => now.toISOString().slice(0, 13);

const retryable = (status) => status === 0 || status >= 500;
const refused = (result) => result === null || result.status === 401 || result.status === 429;

const stop = (job, error) => {
    console.error(`squad snapshot stopped, nothing saved: ${error}`);
    return { slot: job.slot, phase: 'failed', error };
};

async function takeRoster(env, job, now) {
    const server = Number(env.SERVER);
    const alliance = env.ALLIANCE;
    const [roster] = await askApi(env, [`/v1/alliances/${server}/${encodeURIComponent(alliance)}`], { now, fresh: job.attempts === 0 });
    if (refused(roster)) return stop(job, `no key may ask for the roster (${roster?.status ?? 'limit'})`);
    const listed = roster.body?.members;
    if (!roster.ok || !Array.isArray(listed) || !listed.length) {
        if (retryable(roster.status) && job.attempts + 1 < ATTEMPTS) return { ...job, attempts: job.attempts + 1 };
        return stop(job, `no roster for ${alliance} on server ${server} (${roster.status})`);
    }
    const queue = listed.map((entry) => ({ member: memberFromRoster(entry), attempts: 0 }));
    return { ...job, phase: 'fetch', server, alliance, queue, members: [], failed: [] };
}

async function fetchProfiles(env, job, now) {
    const batch = job.queue.slice(0, BATCH);
    const queue = job.queue.slice(BATCH);
    const members = [...job.members];
    const failed = [...job.failed];
    // a second try takes the tracker's cache: a live lookup is the slow part, the one that times out
    for (const again of [false, true]) {
        const part = batch.filter((item) => item.attempts > 0 === again);
        if (!part.length) continue;
        const answers = await askApi(env, part.map((item) => `/v1/players/${item.member.uid}`), { maxAge: MAX_AGE, fresh: !again, now });
        for (const [i, result] of answers.entries()) {
            const { member, attempts } = part[i];
            if (result?.ok) members.push(withProfile(member, result.body));
            else if (refused(result)) queue.push({ member, attempts }); // another key may have requests left
            else if (retryable(result.status) && attempts + 1 < ATTEMPTS) queue.push({ member, attempts: attempts + 1 });
            else {
                members.push(member);
                failed.push({ uid: member.uid, name: member.name, status: result.status });
            }
        }
        if (answers.every((result) => result === null)) return stop(job, 'no API key has requests left');
    }
    if (queue.length) return { ...job, queue, members, failed };
    const known = (await getTexts(env.DB, 'squad_players')).map((row) => Number(row.id));
    const merge = [...new Set([...members.map((m) => m.uid), ...known])];
    return { ...job, phase: 'merge', queue: [], members, failed, merge };
}

async function mergePlayers(env, job) {
    const chunk = new Set(job.merge.slice(0, MERGE_BATCH));
    const players = new Map();
    for (const row of await getTexts(env.DB, 'squad_players')) {
        if (chunk.has(Number(row.id))) players.set(Number(row.id), parsePlayer(row.json, `player ${row.id}`));
    }
    const snapshot = { date: job.date, members: job.members.filter((member) => chunk.has(member.uid)) };
    const { players: next, removed } = applySnapshot(players, snapshot);
    const statements = [
        ...[...next.values()].map((player) => putStatement(env.DB, 'squad_players', player.uid, formatPlayer(player))),
        ...removed.map((uid) => deleteStatement(env.DB, 'squad_players', uid)),
    ];
    if (statements.length) await env.DB.batch(statements);

    const merge = job.merge.slice(MERGE_BATCH);
    if (merge.length) return { ...job, merge };
    const { date, fetched_at, server, alliance, failed } = job;
    await putDoc(env.DB, 'squads', 'meta', { date, fetched_at, server, alliance, failed });
    console.log(`squad snapshot saved: ${job.members.length} members of ${alliance}, ${failed.length} failed`);
    return { slot: job.slot, phase: 'done', read: job.members.length - failed.length, failed: failed.length };
}

/** Does the next part of this hour's job. */
export async function tick(env, now = new Date()) {
    let job = await getDoc(env.DB, 'squads', 'job');
    if (job?.slot !== slotOf(now)) {
        const iso = now.toISOString();
        job = { slot: slotOf(now), phase: 'roster', attempts: 0, date: iso.slice(0, 10), fetched_at: `${iso.slice(0, 19)}Z` };
    }
    const step = { roster: takeRoster, fetch: fetchProfiles, merge: mergePlayers }[job.phase];
    if (!step) return job; // done or failed: nothing more this hour
    const next = await step(env, job, now);
    await putDoc(env.DB, 'squads', 'job', next);
    return next;
}
