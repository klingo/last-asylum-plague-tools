/**
 * The Last Asylum Tracker API (https://api.lastasylumtracker.com/docs): the alliance's roster and one player's profile,
 * which carries the undocumented `squads` (found by probing, like `shielding` in unshield_watch).
 *
 * Every `/v1` call counts against the key's daily limit, errors included. The API wants a normal `User-Agent` (a bare
 * client gets a Cloudflare 403 before the key is checked) and may answer with plain text (a 502 came back as
 * `error code: 502`), so a body that isn't JSON is `null`. `?fresh=1` asks for a live lookup (slower, same cost).
 * This is its own small copy of unshield_watch's client: the tools share no code.
 *
 * What the answers hold, field by field (the undocumented `squads` included): `tracker_api/openapi.json`.
 */

export const API = 'https://api.lastasylumtracker.com';
const USER_AGENT = 'squad-ranking/1.0';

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

/** An alliance with its member roster (`members[]`: `uid`, `nick_name`, `power`, `rank_label`, ...). */
export function getAlliance(apiKey, server, tag, fresh = false) {
    return get(apiKey, `/v1/alliances/${server}/${encodeURIComponent(tag)}`, fresh);
}

/** A player's profile (with `squads`). */
export function getPlayer(apiKey, uid, fresh = false) {
    return get(apiKey, `/v1/players/${encodeURIComponent(uid)}`, fresh);
}
