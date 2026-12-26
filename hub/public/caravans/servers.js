// The servers the map pages offer (pure; the Worker and the page both import it, like leadership/plan.js). Every look at a map is a request of the
// tracker's key, so nothing else is looked at: the Worker answers any other server with `server_not_offered` before it reads a cache or calls the
// tracker, and the page doesn't ask.
import { SERVER_OFFSET_HOURS } from './format.js';

/**
 * How long the tracker refuses a new scan of a kingdom after its last one (by anybody, through its website or the API): 10 minutes (the maintainer said 5, but the tracker's `fresh` answers of 2026-12-26 put the next scan 10 minutes after the last one), counted from the
 * map's `scanned_at`, which every map answer carries. So the page and the Worker know a scan is pointless without asking (a refused one costs a
 * request all the same). If the tracker says otherwise (`fresh: true` with `next_update_after_sec`), the Worker takes its word (update.js).
 */
export const KINGDOM_GAP_MS = 600_000;

/** How long one key must wait after starting a scan of any server before it may start the next (the key's own cooldown, across all servers). */
export const KEY_GAP_MS = 600_000;

/** The servers with a bubble on the Pumpkin Caravans page (the user's list). */
export const SHORTCUT_SERVERS = [98, 100, 107, 110, 113, 118, 125];

/** The servers with a bubble on the Alliance Duel Raid page: those that can be raided. */
export const RAID_SERVERS = [99, 106];

/** Whether the Alliance Duel Raid is on at a moment (ms): the game's Saturday, i.e. Saturday 02:00 to Sunday 02:00 UTC. */
export const isRaidDay = (ms) => new Date(ms + SERVER_OFFSET_HOURS * 3_600_000).getUTCDay() === 6;

/**
 * Whether a view may be looked at for server `kid` at `now` (ms), `home` being our own server (null while it is not known): the caravans (`list`) of a
 * bubble server; the raid targets (`raid`) of a raid server on the raid's day; the visitors (`foreigners`) and the thieves of our own server; a map
 * update (`update`) of any of these.
 */
export function offered(view, kid, home, now) {
    if (!Number.isInteger(kid)) return false;
    if (view === 'list') return SHORTCUT_SERVERS.includes(kid);
    const raid = RAID_SERVERS.includes(kid) && isRaidDay(now);
    if (view === 'raid') return home !== null && raid;
    if (view === 'update') return SHORTCUT_SERVERS.includes(kid) || kid === home || raid;
    return home !== null && kid === home;
}
