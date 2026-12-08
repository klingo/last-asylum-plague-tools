/** The Worker's JSON answers. Nothing of the API is kept by a browser or a proxy. */
export function json(body, status = 200, headers = {}) {
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
    });
}

/** `{ error }` with a status; the pages translate the code. */
export const fail = (error, status) => json({ error }, status);
