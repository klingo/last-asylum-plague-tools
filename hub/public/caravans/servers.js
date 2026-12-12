// The servers the map pages offer (pure; the Worker and the page both import it, like leadership/plan.js). Every look at a map is a request of the
// tracker's key, so nothing else is looked at: the Worker answers any other server with `server_not_offered` before it reads a cache or calls the
// tracker, and the page doesn't ask.

/**
 * How long the tracker refuses a new scan of a kingdom after its last one (by anybody): 10 minutes, counted from the map's `scanned_at`, which every
 * map answer carries. So the page and the Worker know a scan is pointless without asking (a refused one costs a request all the same).
 */
export const SCAN_GAP_MS = 600_000;

/** The servers with a bubble on the Pumpkin Caravans page (the user's list). */
export const SHORTCUT_SERVERS = [98, 100, 107, 110, 113, 118, 125];

/**
 * Whether a view may be looked at for server `kid`, `home` being our own server (null while it is not known): the caravans (`list`) of a
 * bubble server; the visitors (`foreigners`) and the thieves of our own server; a map update (`update`) of either.
 */
export function offered(view, kid, home) {
    if (!Number.isInteger(kid)) return false;
    if (view === 'list') return SHORTCUT_SERVERS.includes(kid);
    if (view === 'update') return SHORTCUT_SERVERS.includes(kid) || kid === home;
    return home !== null && kid === home;
}
