/** What the tests of the Worker's routes and of the pages share. */
import { afterEach } from 'node:test';
import worker from '../src/index.js';
import { fakeD1 } from './d1.js';

export const VIEW = 'look';
export const EXCLUSIVE = 'inner';
export const ACTION = 'act';

export const makeEnv = (extra = {}) => ({
    DB: fakeD1(),
    VIEW_PASSWORD: VIEW,
    EXCLUSIVE_PASSWORD: EXCLUSIVE,
    ACTION_PASSWORD: ACTION,
    LAT_API_KEYS: 'lap_test',
    DAILY_BUDGETS: [900],
    SERVER: '127',
    ALLIANCE: 'SoIM',
    ME: 'Me',
    ASSETS: { fetch: async () => new Response('asset') },
    ...extra,
});

/** One request through the Worker: `{ status, body, headers }`, `body` parsed where it is JSON. */
export async function call(env, path, { method = 'GET', body, password = ACTION, headers = {} } = {}) {
    const request = new Request(`https://hub.test${path}`, {
        method,
        headers: { ...(password ? { Authorization: `Bearer ${password}` } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const response = await worker.fetch(request, env);
    const text = await response.text();
    let parsed = text;
    try {
        parsed = JSON.parse(text);
    } catch {
        // an asset
    }
    return { status: response.status, body: parsed, headers: response.headers };
}

/** Restores `fetch` after every test and keeps the Worker's logging out of the output. Call once per test file. */
export function isolate() {
    const real = { fetch: globalThis.fetch, log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = () => {};
    afterEach(() => {
        globalThis.fetch = real.fetch;
    });
}

/**
 * The text of an HTML document outside its tags and comments, and without the contents of `script`, `style` and `title`.
 * A scan, not a regex clean-up: nothing is removed and then trusted, so no fragment can be glued together by the removal.
 */
export function textOutsideTags(html) {
    const rawText = ['script', 'style', 'title'];
    let text = '';
    let index = 0;
    while (index < html.length) {
        const open = html.indexOf('<', index);
        if (open < 0) return text + html.slice(index);
        text += html.slice(index, open);
        if (html.startsWith('<!--', open)) {
            const end = html.indexOf('-->', open + 4);
            index = end < 0 ? html.length : end + 3;
            continue;
        }
        const close = html.indexOf('>', open);
        if (close < 0) return text; // a tag that never ends: nothing after it is text
        const name = /^<(\/?)([a-z][a-z0-9-]*)/i.exec(html.slice(open, close));
        index = close + 1;
        if (name && !name[1] && rawText.includes(name[2].toLowerCase())) {
            const end = html.toLowerCase().indexOf(`</${name[2].toLowerCase()}`, index);
            index = end < 0 ? html.length : end; // their content isn't text of the page; the loop reads their closing tag next
        }
    }
    return text;
}
