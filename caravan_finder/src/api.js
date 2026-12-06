/**
 * The tracker website's own endpoints (the key API is not used here): the map of a server, `GET /api/map?kid=`, and the
 * status of its map update, `GET /api/map/update/status?kid=&token=`. Neither needs a key. The map sends no CORS
 * headers, which is why a page can't read it directly and this Worker does. It is about 1 MB of JSON per server, as old
 * as the tracker's last scan of the map (`fresh=1` was tried and changes nothing that was seen).
 *
 * Starting a map update (`POST /api/map/update`) is NOT done: the tracker answers it with 403 "Refresh only from the
 * site", so it is meant for the website's own button only, and this tool doesn't try to get around that. The page links
 * to the site's button and only watches the status.
 *
 * The status's `token` is not a credential: the website makes up a random one per browser (`t_` + random text) and sends
 * it along; one fixed text of our own does the same. The tracker wants a normal `User-Agent` and may answer with plain
 * text (a proxy's error page), so a body that isn't JSON is `null`. This is its own small client: the tools share no code.
 *
 * What the answers hold, field by field (the map's rows position by position): `tracker_api/openapi.json`.
 */

export const SITE = 'https://lastasylumtracker.com';
const USER_AGENT = 'caravan-finder/1.0';
const UPDATE_TOKEN = 't_caravanfinder';
// The map of a big server takes a second or two; a stuck request ends instead of holding the page.
const TIMEOUT_MS = 25_000;

/** One GET of a path on the tracker's site: `{ ok, status, body, error? }` (`status` 0 when there was no answer). */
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
    const error = body === null && text ? text.trim().slice(0, 100) : undefined;
    return { ok: response.ok && body !== null, status: response.status, body, error };
}

/** A server's map (players, alliances, caravans). */
export const getMap = (kid) => get(`/api/map?kid=${kid}`);

/** The status of a server's map update: a job running or waiting, the cooldown, a pause. */
export const getUpdateStatus = (kid) => get(`/api/map/update/status?kid=${kid}&token=${UPDATE_TOKEN}`);
