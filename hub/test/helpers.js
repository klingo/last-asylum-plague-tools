/** What the tests of the Worker's routes and of the pages share. */
import { afterEach } from 'node:test';
import worker from '../src/index.js';
import { setScans } from '../src/tools/map/cron-switch.js';
import { importStatements } from '../src/tools/squads/store.js';
import { fakeD1 } from './d1.js';

/** A player of the squad snapshot (no squads), on the one day given, in the squad tables. */
export const putMember = (db, { uid, name, rank = 'R1', avatar_url = null, date = '2026-12-08' }) =>
    db.batch(importStatements(db, { uid: Number(uid), rank, vip: null, level: null, avatar_url, skin_id: null, troop_tier: null, names: [[date, name]], days: [{ date, squads: [] }] }));

export const VIEW = 'look';
export const ACTION = 'act';
export const ADMIN = 'boss';

export const makeEnv = (extra = {}) => ({
    DB: fakeD1(),
    VIEW_PASSWORD: VIEW,
    ACTION_PASSWORD: ACTION,
    ADMIN_PASSWORD: ADMIN,
    LAT_API_KEYS: 'lap_test',
    PRO_DAILY_BUDGET: 900,
    SERVER: '127',
    ALLIANCE: 'SoIM',
    ME: 'Me',
    ASSETS: { fetch: async () => new Response('asset') },
    ...extra,
});

/**
 * An env whose cron scans are switched off on the admin page: the pages of the home server scan themselves, which is what the tests of the update poll are
 * about (with the switch on, as by default, the cron scans home and its pages only follow). The test D1 runs synchronously, so the switch is set when this returns.
 */
export const makeEnvScansOff = (extra) => {
    const env = makeEnv(extra);
    void setScans(env, false);
    return env;
};

/** One request through the Worker: `{ status, body, headers }`, `body` parsed where it is JSON. */
export async function call(env, path, { method = 'GET', body, password = ADMIN, headers = {} } = {}) {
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

/**
 * A key API that answers the map routes (`GET /v1/map/<server>?layers=`, `POST /v1/map/<server>/update`, `GET /v1/map/jobs/<id>`).
 * `maps`, `update` and `jobs` are looked up by server number / job id: a body (status 200, 202 for the update), `{ status, body }`,
 * `'down'` (no answer at all), or a function of the call that returns one of these. A map nobody gave is an unknown server (404). `calls`
 * records every request (`method`, `path` with its query, `key`).
 */
export function mapApi({ maps = {}, update = {}, jobs = {} } = {}) {
    const api = { calls: [], maps, update, jobs };
    const reply = (answer, call, fallbackStatus = 200) => {
        const given = typeof answer === 'function' ? answer(call) : answer;
        if (given === 'down') throw new Error('network down');
        const wrapped = given && typeof given === 'object' && (typeof given.status === 'number' || 'body' in given); // `{ status, body }`, else the body itself
        const { status = fallbackStatus, body } = wrapped ? given : { body: given };
        return new Response(JSON.stringify(body ?? {}), { status, headers: { 'x-ratelimit-remaining': '1000' } });
    };
    globalThis.fetch = async (url, init = {}) => {
        const { pathname, search } = new URL(url);
        const method = init.method ?? 'GET';
        const call = { method, path: pathname + search, key: init.headers?.['X-API-Key'] };
        api.calls.push(call);
        const map = /^\/v1\/map\/(\d+)$/.exec(pathname);
        if (map && method === 'GET') return reply(api.maps[map[1]] ?? { status: 404, body: { detail: { error: 'unknown_server', server: Number(map[1]) } } }, call);
        const start = /^\/v1\/map\/(\d+)\/update$/.exec(pathname);
        if (start && method === 'POST') return reply(api.update[start[1]] ?? { status: 202, body: { job_id: 7, status: 'queued', queue_position: 1, eta_sec: 30 } }, call, 202);
        const job = /^\/v1\/map\/jobs\/(\d+)$/.exec(pathname);
        if (job && method === 'GET') return reply(api.jobs[job[1]] ?? { status: 404, body: { detail: { error: 'job_not_found' } } }, call);
        return new Response('{}', { status: 404 });
    };
    return api;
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
