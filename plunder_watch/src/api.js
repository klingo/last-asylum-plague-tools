/**
 * The Last Asylum Tracker API (https://api.lastasylumtracker.com/docs): a player's profile, by id or by name.
 *
 * Every `/v1` call counts against the key's daily limit, errors included. The API wants a normal `User-Agent` (a bare
 * client gets a Cloudflare 403 before the key is checked) and may answer with plain text (a 502 came back as
 * `error code: 502`), so a body that isn't JSON is `null`. `?fresh=1` asks for a live lookup (slower, same cost).
 * This is its own small copy of unshield_watch's client: the tools share no code.
 *
 * What the answers hold, field by field: `tracker_api/openapi.json`.
 */

export const API = 'https://api.lastasylumtracker.com';
const USER_AGENT = 'plunder-watch/1.0';

/** One GET: `{ ok, status, body, remaining, error? }`; `remaining` = the key's requests left today (null if not told). */
async function get(apiKey, path, fresh) {
    let response;
    try {
        response = await fetch(`${API}${path}${fresh ? '?fresh=1' : ''}`, {
            headers: { 'X-API-Key': apiKey, 'User-Agent': USER_AGENT, Accept: 'application/json' },
        });
    } catch (error) {
        return { ok: false, status: 0, body: null, remaining: null, error: String(error) };
    }
    const text = await response.text();
    let body = null;
    try {
        body = JSON.parse(text);
    } catch {
        // plain text from the proxy in front of the API
    }
    const header = Number.parseInt(response.headers.get('x-ratelimit-remaining') ?? '', 10);
    const remaining = Number.isFinite(header) ? header : (body?.quota?.remaining ?? null);
    const error = body === null && text ? text.trim().slice(0, 100) : undefined;
    return { ok: response.ok && body !== null, status: response.status, body, remaining, error };
}

/** A player's profile (`x`, `y`, `kid`, `nick`, `avatar_url`, `shielding`, `map_updated_at`, ...). */
export function getPlayer(apiKey, uid, fresh = false) {
    return get(apiKey, `/v1/players/${encodeURIComponent(uid)}`, fresh);
}

/** A player by name on a server (a name can be shared across servers, not within one). */
export function getPlayerByName(apiKey, server, name, fresh = false) {
    return get(apiKey, `/v1/players/${server}/${encodeURIComponent(name)}`, fresh);
}
