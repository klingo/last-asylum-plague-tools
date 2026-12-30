/**
 * Looking a player up in the tracker's key API, as the Plunder Watch and Player Watch do when somebody is added: what the add field's text is (`parseQuery`), the
 * two paths (by id, or by name on a server) and the answer to give when the lookup failed (`lookupFailure`).
 */
import { fail } from '../http.js';

/** What the add form's text is: a player id (nine digits or more) or a name; null for nothing. */
export function parseQuery(text) {
    const query = String(text ?? '').trim();
    if (!query) return null;
    return /^\d{9,}$/.test(query) ? { uid: query } : { name: query };
}

export const playerPath = (uid) => `/v1/players/${encodeURIComponent(uid)}`;
export const playerByNamePath = (server, name) => `/v1/players/${server}/${encodeURIComponent(name)}`;

/** The path of a `parseQuery` result: by id, else by name on `server`. */
export const queryPath = (query, server) => (query.uid ? playerPath(query.uid) : playerByNamePath(server, query.name));

/** The answer for a lookup that gave no profile (`result` is `askApi`'s: null where no key had a request left), or null where it did. */
export function lookupFailure(result) {
    if (!result) return fail('keys_used_up', 502); // no key had a request left: nothing was sent
    if (result.ok) return null;
    if (result.status === 404) return fail('not_found', 404);
    return fail({ 401: 'tracker_rejected', 429: 'tracker_limit' }[result.status] ?? 'lookup_failed', 502, { upstream: result.status });
}
