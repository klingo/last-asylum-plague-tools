/**
 * Every text Player Watch posts to Discord and Telegram, in one place: change a wording here. (The log lines of Observability are not among them, they are
 * in index.js.) They are the texts of the old Unshield Watch, plus the rename and alliance lines.
 *
 * The texts are written for Discord's markdown: `**bold**`, and a name is passed through `escapeMarkdown` first. `toTelegramHtml` turns a finished text
 * into Telegram's HTML for the bot, so keep to what it knows: `**bold**` and the escapes `escapeMarkdown` makes. A text is either one line or, where the
 * function says `Lines`, a list of lines that are sent together.
 *
 * The alert, move, rename and alliance lines end with the game's server time (`serverTime`: UTC−2, `23:15 ST`).
 *
 * The texts, in the order they come up:
 *   alertLine        ⚔️ a player who is unshielded (first sighting, or the shield dropped)
 *   moveLine         📍 a player who moved, with 🛡️ (shielded) or ⚔️ (unshielded)
 *   renameLine       ✏️ a player who changed their name
 *   allianceLine     🚪 a player who left their alliance (for another, or none) / 🤝 joined one
 *   listChangeLines  📋 the watch list was changed, or switched off / on
 *   welcomeLines     🏴 the greeting of /start
 *   privateBotLine   the answer to /start from a chat that is not allowed
 *   stalledLine      ⚠️ no new map came in for a long time (nothing can be told without one)
 *   testLine         ✅ the admin's test message
 */

// What the bot calls itself in its greeting and warnings.
const NAME = 'Player Watch';
// The shield state of a player in a text: shielded / unshielded.
const SHIELDED = '🛡️';
const UNSHIELDED = '⚔️';

// Map data this old (minutes) is flagged in an alert: the player may have shielded again since the scan.
export const STALE_MINUTES = 60;

// ---- The texts ------------------------------------------------------------------------------------------------

/** One alert line: who, where, and how old the tracker's map data is (an alert is only as fresh as that). */
export function alertLine(entry, now) {
    const stale = minutesSince(entry.scanAt, now) >= STALE_MINUTES ? ' ⚠️ stale' : '';
    return `${UNSHIELDED} ${who(entry)} unshielded at ${where(entry)} · power ${formatPower(entry.power)} · ${mapAge(entry, now)}${stale} · ${serverTime(now)}`;
}

/** The line for a player who moved: where to, where from (the kingdom only where it changed), their shield state, and the scan's age. */
export function moveLine(entry, from, now) {
    const icon = entry.shielded ? SHIELDED : UNSHIELDED;
    const kingdom = from.kid !== null && entry.kid !== null && from.kid !== entry.kid;
    const place = (x, y, kid) => `X ${x} : Y ${y}${kingdom ? ` (K${kid})` : ''}`;
    return `📍${icon} ${who(entry)} moved to ${place(entry.x, entry.y, entry.kid)} (was ${place(from.x, from.y, from.kid)}) · ${mapAge(entry, now)} · ${serverTime(now)}`;
}

/** The line for a player who changed their name. */
export function renameLine(entry, from, now) {
    return `✏️ **${escapeMarkdown(from.from)}** renamed to ${who(entry)} · at ${where(entry)} · ${mapAge(entry, now)} · ${serverTime(now)}`;
}

/** The line for a player whose alliance changed: left one (for another or none), or joined one from none. */
export function allianceLine(entry, from, now) {
    const tag = (value) => `[${escapeMarkdown(value)}]`;
    const name = `**${escapeMarkdown(entry.nick)}**`;
    const text = !from.from
        ? `🤝 ${name} joined ${tag(entry.tag)} (had no alliance)`
        : `🚪 ${name} left ${tag(from.from)} → ${entry.tag ? tag(entry.tag) : 'no alliance'}`;
    return `${text} · at ${where(entry)} · ${mapAge(entry, now)} · ${serverTime(now)}`;
}

/**
 * What changed between two watch lists (as `signatureOf` writes them: the one the channels were last told about, and the current one) as lines: the
 * players added or removed, and the list switched off or on. Null when nothing differs.
 */
export function listChangeLines(before, after) {
    const lines = [];
    if (before.active !== after.active) lines.push(after.active ? '▶️ switched on' : '⏸ switched off');
    const names = (side, other) => Object.entries(side.players).filter(([uid]) => !(uid in other.players)).map(([, name]) => `**${escapeMarkdown(name)}**`);
    lines.push(...names(after, before).map((name) => `+ ${name}`), ...names(before, after).map((name) => `− ${name}`));
    return lines.length ? ['📋 **Watch list changed**', ...lines] : null;
}

/** The greeting of a chat that starts the bot: what is watched. `players` are `{ nick, tag }`. */
export function welcomeLines({ kid, active, players }) {
    const lines = [
        `🏴 **${NAME}** alerts you when a watched player drops their shield, moves, changes their name or their alliance.`,
        `${SHIELDED} shielded · ${UNSHIELDED} unshielded`,
        '',
        `Watching on K${kid}${active ? '' : ' (switched off)'}:`,
    ];
    for (const { nick, tag } of players) lines.push(`• **${escapeMarkdown(nick)}**${tag ? ` [${escapeMarkdown(tag)}]` : ''}`);
    if (!players.length) lines.push('• nobody yet');
    return lines;
}

/** What a chat that is not in `TELEGRAM_CHAT_ID` gets for /start: its id, to hand to the owner. */
export function privateBotLine(chat) {
    return `Private bot. Your chat id is ${chat}: ask the owner to add it to TELEGRAM_CHAT_ID.`;
}

/** The warning that no new map came in for a long time: nothing can be told while the scans don't come. */
export function stalledLine(scanAt, now) {
    return `⚠️ ${NAME}: no new map scan for ${formatAge(scanAt, now)}, so nothing can be told. Check the keys and the map budget on the admin page.`;
}

/** The admin's test message. */
export const testLine = (now) => `✅ ${NAME}: test message · ${serverTime(now)}`;

// ---- Parts and formats ----------------------------------------------------------------------------------------

/** Who a player is, the same in every line: `**Name** [TAG]`, without the tag when the player has no alliance. */
function who({ nick, tag }) {
    return `**${escapeMarkdown(nick)}**${tag ? ` [${escapeMarkdown(tag)}]` : ''}`;
}

/** Where a player is: `**X 537 : Y 422** (K127)`. */
function where({ x, y, kid }) {
    return `**X ${x} : Y ${y}**${kid === null ? '' : ` (K${kid})`}`;
}

/** How old the tracker's map data of an entry is (or that the age is unknown). */
function mapAge(entry, now) {
    const age = formatAge(entry.scanAt, now);
    return age === null ? 'scan age unknown' : `scan ${age} old`;
}

/** The game's server time at a moment, as `23:15 ST`: server time is UTC−2 all year (the game day resets at its 00:00). */
export function serverTime(now) {
    const server = new Date(new Date(now).getTime() - 2 * 60 * 60_000);
    return `${server.toISOString().slice(11, 16)} ST`;
}

/** `189599950` as `189.6M`. */
export function formatPower(power) {
    if (typeof power !== 'number') return '?';
    if (power >= 1e9) return `${(power / 1e9).toFixed(1)}B`;
    if (power >= 1e6) return `${(power / 1e6).toFixed(1)}M`;
    if (power >= 1e3) return `${(power / 1e3).toFixed(1)}K`;
    return String(power);
}

/** Minutes since a moment in ms (never below 0), null when there is none. */
export function minutesSince(ms, now) {
    if (typeof ms !== 'number') return null;
    return Math.max(0, Math.round((new Date(now).getTime() - ms) / 60_000));
}

/** `138 min`, and from a day on `1 d 3 h`; null when there is no moment. */
export function formatAge(ms, now) {
    const minutes = minutesSince(ms, now);
    if (minutes === null) return null;
    if (minutes < 24 * 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

/** A name safe inside Discord's markdown. */
function escapeMarkdown(text) {
    return text.replace(/([\\*_`~|>])/g, '\\$1');
}

// ---- For Discord and Telegram -----------------------------------------------------------------------------------

// Discord refuses a message over 2000 characters.
const MESSAGE_LIMIT = 1900;

/** The messages for lines (one, or more when they would not fit in one message). */
export function chunkLines(lines) {
    const messages = [];
    let current = '';
    for (const line of lines) {
        if (current && current.length + line.length + 1 > MESSAGE_LIMIT) {
            messages.push(current);
            current = '';
        }
        current += (current ? '\n' : '') + line;
    }
    if (current) messages.push(current);
    return messages;
}

const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// What the texts use of Discord's markup: **bold** (a name inside has its markdown characters escaped with a backslash), and such an escaped character on its own.
const DISCORD_MARKUP = /\*\*((?:\\.|[^*\\])+)\*\*|\\([\\*_`~|>])/g;

/** A message written for Discord as Telegram HTML (`parse_mode: 'HTML'`): bold stays bold, escaped characters lose their backslash. */
export function toTelegramHtml(message) {
    let html = '';
    let last = 0;
    for (const match of message.matchAll(DISCORD_MARKUP)) {
        html += escapeHtml(message.slice(last, match.index));
        html += match[1] !== undefined ? `<b>${escapeHtml(match[1].replace(/\\(.)/g, '$1'))}</b>` : escapeHtml(match[2]);
        last = match.index + match[0].length;
    }
    return html + escapeHtml(message.slice(last));
}
