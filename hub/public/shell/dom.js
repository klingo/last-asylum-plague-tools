// Building the pages' markup and asking the Worker.
import { isHttpsUrl } from './format.js';

/** An element with properties (`aria-*` as attributes) and children (text or nodes; nothing for null / false). */
export function h(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (key.includes('-')) node.setAttribute(key, value);
        else node[key] = value;
    }
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
    return node;
}

/**
 * One call of the Worker: `{ status, body }`; no answer is `status: 0`. The password travels as a cookie (nav.js); where
 * it is missing, the masthead's gate says so and the page has nothing to do.
 */
export async function api(method, path, body) {
    let response;
    try {
        response = await fetch(path, {
            method,
            headers: body ? { 'Content-Type': 'application/json' } : {},
            body: body ? JSON.stringify(body) : undefined,
        });
    } catch {
        return { status: 0, body: { error: 'network' } };
    }
    return { status: response.status, body: await response.json().catch(() => ({})) };
}

/**
 * A round avatar: the picture (an `https` link only; lazy, as each is about 40 KB; no referrer, the game's picture server needn't know where it is shown), or an empty
 * circle where there is none or it can't be loaded. `className` sets the size (the page's own CSS).
 */
export function avatarOf(url, className = 'avatar') {
    const blank = () => h('span', { className });
    if (!isHttpsUrl(url)) return blank();
    const picture = h('img', { className, src: url, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
    picture.addEventListener('error', () => picture.replaceWith(blank()));
    return picture;
}

let asked;
/** Our own server and alliance (`SERVER` and `ALLIANCE` in wrangler.toml), asked for once per page; `?` where they can't be read. */
export function siteConfig() {
    asked ??= api('GET', '/api/config').then(({ body }) => ({ server: body.homeServer ?? '?', alliance: body.alliance ?? '?' }));
    return asked;
}

let authAsked;
/** What the browser may do (`GET /api/auth`: `{ status, body: { level } }`), asked for once per page: unlocking and locking reload it. */
export function authAnswer() {
    authAsked ??= api('GET', '/api/auth');
    return authAsked;
}
