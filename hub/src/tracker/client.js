/**
 * The one HTTP client of the Last Asylum Tracker, for both hosts: the key API (`API`, `/v1/...`, an `X-API-Key`) and the
 * website's own routes (`SITE`, `/api/...`, no key; undocumented and free to change or close, no CORS headers, which is
 * why only the Worker can read them). The tracker wants a normal `User-Agent` (a bare client gets a Cloudflare 403) and
 * may answer with plain text (a 502 came back as `error code: 502`), so a body that isn't JSON is `null`. A map is a few MB
 * of JSON; `fetch` asks for it gzipped by itself, as the tracker wants.
 *
 * Routes and fields: `tracker_api/openapi.json`. Only the website's `x-never-called` routes (its refresh buttons) are never
 * called.
 */

export const API = 'https://api.lastasylumtracker.com';
export const SITE = 'https://lastasylumtracker.com';
const USER_AGENT = 'last-asylum-hub/1.0';
// A big map or a live game read takes a few seconds; a stuck request ends instead of holding the run.
export const TIMEOUT_MS = 25_000;

/**
 * One request: `{ ok, status, body, remaining, error? }`; `status` 0 for no answer at all, `remaining` the key's requests
 * left today (null where the answer doesn't say; a map's answer carries it in its `quota`).
 */
export async function send(method, url, headers = {}) {
    let response;
    let text;
    try {
        response = await fetch(url, {
            method,
            headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        text = await response.text();
    } catch (error) {
        return { ok: false, status: 0, body: null, remaining: null, error: String(error) };
    }
    let body = null;
    try {
        body = JSON.parse(text);
    } catch {
        // plain text from the proxy in front of the tracker
    }
    const header = Number.parseInt(response.headers.get('x-ratelimit-remaining') ?? '', 10);
    const remaining = Number.isFinite(header) ? header : (body?.quota?.remaining ?? null);
    const error = body === null && text ? text.trim().slice(0, 100) : undefined;
    return { ok: response.ok && body !== null, status: response.status, body, remaining, error };
}

/** One GET (`send`). */
export const get = (url, headers) => send('GET', url, headers);

/**
 * The tracker's error code of an answer: the key API sends `{ detail: { error } }` (`unknown_server`, `pro_required`,
 * `update_cooldown`, `poll_too_fast`), some answers `{ error }`; null where there is none.
 */
export const errorCodeOf = (body) => body?.detail?.error ?? body?.error ?? null;
