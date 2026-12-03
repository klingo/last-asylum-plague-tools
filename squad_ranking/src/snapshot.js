/**
 * One day's snapshot: the alliance's roster and, for every member, the squads of their profile. It only lives in memory:
 * `players.js` merges it into the players' files and `store.js` writes those, plus the run's `meta.json`.
 *
 *   { date, fetched_at, server, alliance, members: [{ uid, name, rank, squads }], failed: [{ uid, name, status }] }
 *
 * Every member of the roster is in `members`, so a member whose profile could not be read still counts as present that
 * day: their `squads` is `null` (unknown, as against `[]`: the tracker knows none) and they are listed in `failed`.
 * A squad keeps what the tracker says: `slot`, `power`, `soldiers`, `soldier_load`, `seen_at` (when the tracker last saw
 * it on the map, as a Unix time) and its `heroes` (kept for later, the page doesn't show them); the troops aren't kept.
 * The player's own total power isn't kept either: nothing uses it.
 *
 * The run is all or nothing. A rejected key (401), an used up limit (429) or no roster stops it with an error and no
 * file, because a snapshot with half its members "failed" would only look like a mass drop. A single profile that
 * keeps failing (a 5xx or no answer, even on the second try) is just recorded in `failed`.
 */
import * as tracker from './api.js';

/** The pause before the second try of a failed call. */
export const RETRY_PAUSE_MS = 3000;

/** A run that can't produce a snapshot: nothing is written. */
export class SnapshotError extends Error {}

const retryable = (status) => status === 0 || status >= 500;
const fatal = (status) => status === 401 || status === 429;
const sleepFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A squad as stored: the tracker's `squad` is the slot. Null for an entry without a might. */
export function normalizeSquad(squad) {
    if (!Number.isFinite(squad?.power) || !Number.isFinite(squad?.squad)) return null;
    return {
        slot: squad.squad,
        power: squad.power,
        soldiers: squad.soldiers ?? null,
        soldier_load: squad.soldier_load ?? null,
        seen_at: squad.seen_at ?? null,
        heroes: (squad.heroes ?? []).map(({ id, lv, star, q, awaken, honor, ue, tier }) => ({
            id,
            lv,
            star,
            q,
            awaken,
            honor,
            ue,
            tier,
        })),
    };
}

/** The squads of a profile, slot order; `[]` for a profile without any. */
export function normalizeSquads(squads) {
    return (Array.isArray(squads) ? squads : [])
        .map(normalizeSquad)
        .filter(Boolean)
        .sort((a, b) => a.slot - b.slot);
}

/**
 * Takes the snapshot. `api` and `sleep` are for the tests. A call is asked live (`?fresh=1`) first; one that fails
 * with no answer or a 5xx is tried once more after a pause, from the tracker's cache (a live lookup is the slow part
 * and the one that times out). Returns `{ snapshot, remaining }` (the key's requests left, as the API last told).
 */
export async function takeSnapshot({ apiKey, server, alliance, now = new Date(), api = tracker, sleep = sleepFor }) {
    let remaining = null;

    async function request(label, call) {
        let result = await call(true);
        if (!result.ok && retryable(result.status)) {
            await sleep(RETRY_PAUSE_MS);
            result = await call(false);
        }
        if (result.remaining != null) remaining = result.remaining;
        if (fatal(result.status)) {
            throw new SnapshotError(`The tracker answered ${result.status} for ${label}; stopped, nothing was saved.`);
        }
        return result;
    }

    const roster = await request(`the alliance ${alliance}`, (fresh) => api.getAlliance(apiKey, server, alliance, fresh));
    const listed = roster.body?.members;
    if (!roster.ok || !Array.isArray(listed) || listed.length === 0) {
        throw new SnapshotError(
            `No roster for ${alliance} on server ${server} (the tracker answered ${roster.status}); nothing was saved.`,
        );
    }

    const members = [];
    const failed = [];
    for (const entry of listed) {
        const uid = Number(entry.uid);
        const listedName = entry.nick_name ?? entry.name ?? String(uid);
        const profile = await request(`${listedName} (${uid})`, (fresh) => api.getPlayer(apiKey, uid, fresh));
        const member = { uid, name: listedName, rank: entry.rank_label ?? null, squads: null };
        if (profile.ok) {
            member.name = profile.body.nick ?? profile.body.nick_name ?? listedName;
            member.squads = normalizeSquads(profile.body.squads);
        } else {
            failed.push({ uid, name: listedName, status: profile.status });
        }
        members.push(member);
    }
    members.sort((a, b) => a.uid - b.uid);
    failed.sort((a, b) => a.uid - b.uid);

    const snapshot = {
        date: now.toISOString().slice(0, 10),
        fetched_at: `${now.toISOString().slice(0, 19)}Z`,
        server,
        alliance,
        members,
        failed,
    };
    return { snapshot, remaining };
}
