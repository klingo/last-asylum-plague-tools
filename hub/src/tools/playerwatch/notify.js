/**
 * Where Player Watch posts to: Discord webhooks and a Telegram bot, both optional, set as Worker secrets (never in the database or the repository):
 *
 *  - `DISCORD_WEBHOOK_URL`: one webhook URL, or several separated by commas (every message goes to all of them);
 *  - `TELEGRAM_BOT_TOKEN` with `TELEGRAM_CHAT_ID`: the bot's token (from @BotFather) and the chat id(s) to post to, separated by commas (a group's id is negative);
 *  - `TELEGRAM_WEBHOOK_SECRET`: turns on the `/start` greeting (`handleTelegram` in index.js); Telegram calls `/api/playerwatch/telegram` with it.
 *
 * A message counts as delivered once at least one channel took it. The token is part of Telegram's URL, so a failure logs only the chat and the status.
 */
import { toTelegramHtml } from './messages.js';

const TELEGRAM_API = 'https://api.telegram.org';
const USER_AGENT = 'last-asylum-hub/1.0';

/** A list from a secret: a comma separated string. */
const toList = (value) =>
    String(value ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);

/** The channels the secrets set up. */
export function readChannels(env) {
    return {
        webhooks: toList(env.DISCORD_WEBHOOK_URL),
        telegram: { token: String(env.TELEGRAM_BOT_TOKEN ?? '').trim(), chats: toList(env.TELEGRAM_CHAT_ID), secret: String(env.TELEGRAM_WEBHOOK_SECRET ?? '').trim() },
    };
}

/** How many places a message goes to (Discord webhooks and Telegram chats; the chats count only with a token). */
export const channelCount = ({ webhooks, telegram }) => webhooks.length + (telegram.token ? telegram.chats.length : 0);

/** What the page may be told of the channels: how many, never the secrets themselves. */
export function channelSummary(channels) {
    return { webhooks: channels.webhooks.length, telegram: channels.telegram.token ? channels.telegram.chats.length : 0, greeting: Boolean(channels.telegram.token && channels.telegram.secret) };
}

/** Posts a message to the Discord webhook (no pings, whatever the message says); true when Discord took it. */
async function postWebhook(url, content) {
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

/** Posts to every webhook (one failing doesn't stop the others); how many took it. */
async function postWebhooks(urls, content) {
    const results = await Promise.all(urls.map((url) => postWebhook(url, content)));
    const taken = results.filter(Boolean).length;
    if (taken < urls.length) console.warn(`${urls.length - taken} of ${urls.length} Discord webhooks failed`);
    return taken;
}

/** Sends an HTML message to each Telegram chat of the bot (one failing doesn't stop the others); how many took it. */
export async function postTelegram({ token, chats }, html) {
    if (!token) return 0;
    const results = await Promise.all(
        chats.map(async (chat) => {
            try {
                const response = await fetch(`${TELEGRAM_API}/bot${token}/sendMessage`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
                    body: JSON.stringify({ chat_id: chat, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }),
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

/** A message (written for Discord) to every webhook and Telegram chat; how many took it. */
export async function notify(channels, message) {
    const taken = await Promise.all([postWebhooks(channels.webhooks, message), postTelegram(channels.telegram, toTelegramHtml(message))]);
    return taken[0] + taken[1];
}
