/**
 * The tracker website's own routes (no key, no quota; fields: `tracker_api/openapi.json`): a player's arena teams and Raven
 * (`GET /api/players/{uid}/arena`), their profile (`GET /api/players/{uid}`) and the name search (`GET /api/search?q=`).
 *
 * The arena route reads the game live on every call (`fetched_at` is the time of the request), so it is asked once per
 * player per run, never polled. These routes are undocumented and free to change or close; they send no CORS headers, which
 * is why this Worker reads them and not the page. The tracker wants a normal `User-Agent` and may answer with plain text (a
 * proxy's error page), so a body that isn't JSON is `null`. This is its own small client: the tools share no code.
 */

export const SITE = 'https://lastasylumtracker.com';
const USER_AGENT = 'arena-compare/1.0';
// A live game read can take a few seconds; a stuck request ends instead of holding the run.
const TIMEOUT_MS = 25_000;

/** One GET: `{ ok, status, body, error? }` (status 0 for no answer at all). */
async function get(path) {
    let response;
    try {
        response = await fetch(`${SITE}${path}`, {
            headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch (error) {
        return { ok: false, status: 0, body: null, error: String(error) };
    }
    const text = await response.text();
    let body = null;
    try {
        body = JSON.parse(text);
    } catch {
        // plain text from the proxy in front of the tracker
    }
    return { ok: response.ok && body !== null, status: response.status, body, error: body === null && text ? text.trim().slice(0, 100) : undefined };
}

/** A player's arena teams and Raven. */
export const getArena = (uid) => get(`/api/players/${encodeURIComponent(uid)}/arena`);

/** A player's profile (name, alliance, avatar, server). */
export const getProfile = (uid) => get(`/api/players/${encodeURIComponent(uid)}`);

/** Up to 40 players whose name contains `name`, as profile rows (`results[]`). */
export const searchPlayers = (name) => get(`/api/search?q=${encodeURIComponent(name)}`);
