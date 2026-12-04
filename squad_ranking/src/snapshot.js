/**
 * One day's snapshot: the alliance's roster and, for every member, the squads of their profile. It only lives in memory:
 * `players.js` merges it into the players' files and `store.js` writes those, plus the run's `meta.json`.
 *
 *   { date, fetched_at, server, alliance, failed: [{ uid, name, status }],
 *     members: [{ uid, name, rank, vip, level, avatar_url, skin_id, troop_tier, squads }] }
 *
 * Besides the squads a member carries what the player file remembers once: `vip`, `level`, `avatar_url`, `skin_id` (the
 * castle skin, whose picture stands for the sanctuary) and
 * `troop_tier`, the highest troop tier (1 to 10) of their squads. A profile that could not be read has no `vip` and
 * no `troop_tier` (null) and takes `level` and `avatar_url` from the roster, which lists them too.
 *
 * Every member of the roster is in `members`, so a member whose profile could not be read still counts as present that
 * day: their `squads` is `null` (unknown, as against `[]`: the tracker knows none) and they are listed in `failed`.
 * A squad keeps what the tracker says: `slot`, `power`, `soldier_load` (the most soldiers it can lead: the current
 * number, `soldiers`, goes up and down with every fight and isn't kept), `troop_tier` (the highest tier, 1 to 10, of its
 * troops: the soldiers' icon depends on it), `seen_at` (when the tracker last saw it on the
 * map, as a Unix time) and its `heroes` (kept for later, the page doesn't show them); the troops aren't kept but for
 * their highest tier. The player's own total power isn't kept either: nothing uses it.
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
        soldier_load: squad.soldier_load ?? null,
        troop_tier: highestTroopTier([squad]),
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

/** The highest troop tier among the troops of a profile's squads (raw, as the tracker sends them); null when none. */
export function highestTroopTier(squads) {
    const tiers = (Array.isArray(squads) ? squads : [])
        .flatMap((squad) => (squad?.troops ?? []).map((troop) => troop?.tier))
        .filter(Number.isFinite);
    return tiers.length ? Math.max(...tiers) : null;
}

const numberOrNull = (value) => (Number.isFinite(value) ? value : null);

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
        const member = {
            uid,
            name: listedName,
            rank: entry.rank_label ?? null,
            vip: null,
            level: numberOrNull(entry.level ?? entry.lv),
            avatar_url: entry.avatar_url ?? null,
            skin_id: null,
            troop_tier: null,
            squads: null,
        };
        if (profile.ok) {
            const body = profile.body;
            member.name = body.nick ?? body.nick_name ?? listedName;
            member.vip = numberOrNull(body.vip);
            member.level = numberOrNull(body.level ?? body.lv) ?? member.level;
            member.avatar_url = body.avatar_url ?? member.avatar_url;
            member.skin_id = numberOrNull(body.skin_id);
            member.troop_tier = highestTroopTier(body.squads);
            member.squads = normalizeSquads(body.squads);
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
