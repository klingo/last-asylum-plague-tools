/** The Worker's JSON answers. Nothing of the API is kept by a browser or a proxy, except what is passed `CACHED`: data that changes a few times a day. */
export const CACHED = { 'Cache-Control': 'public, max-age=60' };

export function json(body, status = 200, headers = {}) {
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
    });
}

/**
 * `{ error }` with a status; the pages translate the code. `detail` is more of the same body: where the cause is the tracker's answer, `upstream`
 * is its status (0 for no answer at all), which the log line of a 5xx (index.js) repeats.
 */
export const fail = (error, status, detail = {}) => json({ error, ...detail }, status);
