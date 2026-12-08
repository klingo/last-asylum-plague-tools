/**
 * Who may do what. Four levels, each opening what is below it too: `public` (no password), `view` (`VIEW_PASSWORD`: see
 * the Alliance Duel), `exclusive` (`EXCLUSIVE_PASSWORD`: also the published leadership plan) and `action`
 * (`ACTION_PASSWORD`: everything, and add, remove, change and refresh). All three are Worker secrets; one that isn't set
 * opens nothing.
 *
 * The browser keeps the password as an HttpOnly, SameSite=Strict cookie (set by `POST /api/auth`), so no page script can
 * read it and no other site can send it along; a script of our own may send `Authorization: Bearer <password>` instead.
 * Ten wrong passwords from one address within ten minutes lock that address out for the rest of the ten minutes.
 */
import { fail, json } from './http.js';

export const PUBLIC = 0;
export const VIEW = 1;
export const EXCLUSIVE = 2;
export const ACTION = 3;
export const LEVEL_NAMES = ['public', 'view', 'exclusive', 'action'];

export const COOKIE = 'lat_auth';
const YEAR_SECONDS = 365 * 86_400;
export const MAX_FAILURES = 10;
export const LOCK_MS = 10 * 60_000;

/** Digests of both are compared, so neither length nor content shows in the time it takes. */
async function same(given, expected) {
    const digest = async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    const [a, b] = await Promise.all([digest(given), digest(expected)]);
    let difference = 0;
    for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
    return difference === 0;
}

/** The level a password opens (`PUBLIC` for a wrong one). */
export async function levelOfPassword(password, env) {
    if (!password) return PUBLIC;
    if (env.ACTION_PASSWORD && (await same(password, env.ACTION_PASSWORD))) return ACTION;
    if (env.EXCLUSIVE_PASSWORD && (await same(password, env.EXCLUSIVE_PASSWORD))) return EXCLUSIVE;
    if (env.VIEW_PASSWORD && (await same(password, env.VIEW_PASSWORD))) return VIEW;
    return PUBLIC;
}

/** The password a request carries: the bearer header, else the cookie; empty for none. */
export function passwordOf(request) {
    const bearer = request.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];
    if (bearer) return bearer;
    const cookie = request.headers.get('Cookie')?.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]*)`))?.[1];
    if (!cookie) return '';
    try {
        return decodeURIComponent(cookie);
    } catch {
        return '';
    }
}

const addressOf = (request) => request.headers.get('CF-Connecting-IP') ?? 'local';

/**
 * Checks what the request carries: `{ level }`, or `{ level: PUBLIC, blocked: true }` for an address that is locked out.
 * A wrong password counts towards the lockout; a request without one costs no database query.
 */
export async function authorize(request, env, now = new Date()) {
    const password = passwordOf(request);
    if (!password) return { level: PUBLIC };
    const ip = addressOf(request);
    const row = await env.DB.prepare('SELECT count, since FROM auth_failures WHERE ip = ?1').bind(ip).first();
    const recent = row && now.getTime() - row.since < LOCK_MS ? row : null;
    if (recent && recent.count >= MAX_FAILURES) return { level: PUBLIC, blocked: true };
    const level = await levelOfPassword(password, env);
    if (level === PUBLIC) {
        await env.DB.prepare(
            `INSERT INTO auth_failures (ip, count, since) VALUES (?1, ?2, ?3)
             ON CONFLICT (ip) DO UPDATE SET count = excluded.count, since = excluded.since`,
        )
            .bind(ip, recent ? recent.count + 1 : 1, recent ? recent.since : now.getTime())
            .run();
    }
    return { level };
}

/** Null when the request may go on at `needed`, else the answer to give: 429 locked out, 401 no password, 403 not enough. */
export async function refuse(request, env, needed, now = new Date()) {
    if (needed === PUBLIC) return null;
    const { level, blocked } = await authorize(request, env, now);
    if (blocked) return fail('too_many', 429);
    if (level >= needed) return null;
    return level === PUBLIC ? fail('unauthorized', 401) : fail('forbidden', 403);
}

function cookie(request, value, maxAge) {
    const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
    return `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure}`;
}

/**
 * `/api/auth`: GET says the level the browser has, POST `{ password }` unlocks (sets the cookie), DELETE locks again.
 */
export async function handleAuth(request, env, now = new Date()) {
    if (request.method === 'DELETE') return json({ level: LEVEL_NAMES[PUBLIC] }, 200, { 'Set-Cookie': cookie(request, '', 0) });
    if (request.method === 'GET') {
        const { level } = await authorize(request, env, now);
        return json({ level: LEVEL_NAMES[level] });
    }
    if (request.method !== 'POST') return fail('not_found', 404);
    const body = await request.json().catch(() => null);
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!password) return fail('wrong_password', 401);
    const attempt = new Request(request.url, {
        headers: { Authorization: `Bearer ${password}`, 'CF-Connecting-IP': addressOf(request) },
    });
    const { level, blocked } = await authorize(attempt, env, now);
    if (blocked) return fail('too_many', 429);
    if (level === PUBLIC) return fail('wrong_password', 401);
    return json({ level: LEVEL_NAMES[level] }, 200, { 'Set-Cookie': cookie(request, encodeURIComponent(password), YEAR_SECONDS) });
}
