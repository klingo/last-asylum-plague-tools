/**
 * Finds routes the spec doesn't cover yet (pure, no I/O: probe.js does the fetching).
 *
 * Two sources: the tracker's own spec (`/openapi.json`: every path and method it lists) and the website's scripts, which call
 * routes the documentation never mentions (`/api/map`, `/api/players/{uid}/trend` ...). A script builds its URLs from pieces
 * (`"/api/players/" + id + "/trend"`, a template with `${...}`), so what is read from it is the pieces: a path that starts a
 * route (`/api/players/`) and a tail that follows an id (`/trend`). A piece counts as covered when a route of the spec starts
 * with it (path) or ends with it (tail); that is a heuristic, so a new tail on a known prefix can slip through, and a route
 * the scripts build in some other way can't be found. `x-ignored-routes` in the spec lists what is known and left out on
 * purpose (login, account, pictures), so it isn't reported every time.
 */

const PREFIXES = ['/api/', '/v1/', '/auth/', '/account'];

/** A path with every `{name}` replaced by `{}`, so `/v1/players/{uid}` and `/v1/players/{id}` are the same route. */
export const normalizePath = (path) => path.replace(/\{[^}]*\}/g, '{}');

/** The routes of an OpenAPI document as `METHOD /normalized/path`. */
export function routesOf(spec) {
    const routes = new Set();
    for (const [path, item] of Object.entries(spec.paths ?? {})) {
        for (const method of Object.keys(item)) {
            if (['get', 'put', 'post', 'delete', 'patch', 'head', 'options'].includes(method)) routes.add(`${method.toUpperCase()} ${normalizePath(path)}`);
        }
    }
    return routes;
}

/** The documented routes of `official` that `ours` lacks (and that aren't ignored), sorted. */
export function missingRoutes(ours, official, ignored = []) {
    const have = routesOf(ours);
    return [...routesOf(official)].filter((route) => !have.has(route) && !isIgnored(route.split(' ')[1], ignored)).sort();
}

/**
 * The route pieces a script (or page) mentions: `{ path }` for a string that starts like a route, `{ tail }` for what follows
 * an inserted value (`+ id + "/trend"`, `${id}/trend`). A query string is cut off.
 */
export function piecesInScript(text) {
    const pieces = new Map();
    const add = (kind, value) => {
        const clean = value.split('?')[0];
        if (clean.length > 1) pieces.set(`${kind} ${clean}`, { [kind]: clean });
    };
    for (const match of text.matchAll(/["'`](\/[A-Za-z0-9_\-./]*)/g)) {
        if (PREFIXES.some((prefix) => match[1].startsWith(prefix))) add('path', match[1]);
    }
    for (const match of text.matchAll(/\+\s*[\w.()]+\s*\+\s*["'`](\/[A-Za-z0-9_\-./]*)|\$\{[^}]*\}(\/[A-Za-z0-9_\-./]+)/g)) {
        add('tail', match[1] ?? match[2]);
    }
    return [...pieces.values()];
}

/** An ignored entry is a prefix (`/static/`), except `/`, which is only the home page. */
function isIgnored(path, ignored) {
    return ignored.some((prefix) => (prefix === '/' ? path === '/' : path.startsWith(prefix)));
}

/** The pieces of `pieces` that no route of `spec` covers and that aren't ignored, as readable text, sorted. */
export function uncoveredPieces(spec, pieces, ignored = []) {
    const paths = Object.keys(spec.paths ?? {}).map(normalizePath);
    const found = new Set();
    for (const piece of pieces) {
        if (piece.path !== undefined) {
            if (!isIgnored(piece.path, ignored) && !paths.some((path) => path.startsWith(normalizePath(piece.path)))) found.add(piece.path);
        } else if (!paths.some((path) => path.endsWith(piece.tail))) {
            found.add(`…{id}${piece.tail}`);
        }
    }
    return [...found].sort();
}
