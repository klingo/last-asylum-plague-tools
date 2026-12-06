/**
 * The calls: the Last Asylum Tracker API (https://api.lastasylumtracker.com/docs), the Discord webhooks and the
 * Telegram bot.
 *
 * Every `/v1` call counts against the key's daily limit, errors included, so the caller counts them. The API wants a
 * normal `User-Agent` (a bare client gets a Cloudflare 403 before the key is checked) and may answer with plain text
 * (a 502 came back as `error code: 502`), so a body that isn't JSON is `null`.
 *
 * What the answers hold, field by field (the undocumented `shielding` included): `tracker_api/openapi.json`.
 */

export const API = 'https://api.lastasylumtracker.com';
const TELEGRAM_API = 'https://api.telegram.org';
const USER_AGENT = 'unshield-watch/1.0';

/** One GET: `{ ok, status, body, remaining }`; `remaining` = the key's requests left today (null if not told). */
async function get(apiKey, path, fresh = false) {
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
    // A plain text answer (a proxy's error page) is kept, shortened, as the reason.
    const error = body === null && text ? text.trim().slice(0, 100) : undefined;
    return { ok: response.ok && body !== null, status: response.status, body, remaining, error };
}

/** A player's profile (with `shielding`, `x`, `y`, `map_updated_at`). */
export function getPlayer(apiKey, uid, fresh) {
    return get(apiKey, `/v1/players/${encodeURIComponent(uid)}`, fresh);
}

/** A player by name on a server (a name can be shared across servers, not within one). */
export function getPlayerByName(apiKey, server, name, fresh) {
    return get(apiKey, `/v1/players/${server}/${encodeURIComponent(name)}`, fresh);
}

/** An alliance with its member roster (no shield state in it). */
export function getAlliance(apiKey, server, tag) {
    return get(apiKey, `/v1/alliances/${server}/${encodeURIComponent(tag)}`);
}

/** Posts a message to the Discord webhook (no pings, whatever the message says); true when Discord took it. */
export async function postWebhook(url, content) {
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
            body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
        });
        return response.ok;
    } catch {
        return false;
    }
}

/**
 * Sends an HTML message to each Telegram chat of the bot (one failing doesn't stop the others); how many took it. The
 * token is part of the URL, so a failure only logs the chat and the status, never the URL or the error text.
 */
export async function postTelegram({ token, chats }, html) {
    if (!token) return 0;
    const results = await Promise.all(
        chats.map(async (chat) => {
            try {
                const response = await fetch(`${TELEGRAM_API}/bot${token}/sendMessage`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
                    body: JSON.stringify({
                        chat_id: chat,
                        text: html,
                        parse_mode: 'HTML',
                        link_preview_options: { is_disabled: true },
                    }),
                });
                if (!response.ok) console.warn(`Telegram chat ${chat} answered ${response.status}`);
                return response.ok;
            } catch {
                console.warn(`Telegram chat ${chat} could not be reached`);
                return false;
            }
        }),
    );
    return results.filter(Boolean).length;
}

/** Posts to every webhook (one failing doesn't stop the others); how many took it. */
export async function postWebhooks(urls, content) {
    const results = await Promise.all(urls.map((url) => postWebhook(url, content)));
    const taken = results.filter(Boolean).length;
    if (taken < urls.length) console.warn(`${urls.length - taken} of ${urls.length} Discord webhooks failed`);
    return taken;
}
