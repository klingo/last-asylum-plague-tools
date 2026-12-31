/**
 * Every text Player Watch posts to Discord and Telegram, in one place: change a wording here. (The log lines of Observability are not among them, they are
 * in index.js.) They are the texts of the old Unshield Watch, plus the rename and alliance lines.
 *
 * The texts are written for Discord's markdown: `**bold**`, and a name is passed through `escapeMarkdown` first. `toTelegramHtml` turns a finished text
 * into Telegram's HTML for the bot, so keep to what it knows: `**bold**` and the escapes `escapeMarkdown` makes. A text is either one line or, where the
 * function says `Lines`, a list of lines that are sent together.
 *
 * The alert, move, rename, alliance and gathering lines end with the game's server time (`serverTime`: UTC−2, `23:15 ST`).
 *
 * The texts, in the order they come up:
 *   alertLine        ⚔️ a player who is unshielded (first sighting, or the shield dropped)
 *   moveLine         📍 a player who moved, with 🛡️ (shielded) or ⚔️ (unshielded)
 *   renameLine       ✏️ a player who changed their name
 *   allianceLine     🚪 a player who left their alliance (for another, or none) / 🤝 joined one
 *   gatherLine       🌿 🌾 🪵 💎 a player who started gathering herbs, grain, timber or diamonds (sent as a message of its own, apart from the lines above)
 *   listChangeLines  📋 the watch list was changed, or the notifications switched off / on
 *   welcomeLines     🏴 the greeting of /start
 *   privateBotLine   the answer to /start from a chat that is not allowed
 *   testLine         ✅ the admin's test message
 */
import { serverClock } from '../../../public/shell/game-time.js';

// What the bot calls itself in its greeting and warnings.
const NAME = 'Player Watch';
// The shield state of a player in a text: shielded / unshielded.
const SHIELDED = '🛡️';
const UNSHIELDED = '⚔️';

// What a player gathers in a text: an emoji and the name of the resource, by `kind` (`detect.js`). A kind that isn't known gets the pickaxe and the tracker's own `type`.
const GATHERING = { herb: ['🌿', 'Herbs'], grain: ['🌾', 'Grain'], timber: ['🪵', 'Timber'], diamond: ['💎', 'Diamonds'] };
const UNKNOWN_GATHERING = '⛏️';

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
 * The line for a player who started gathering on a field: what (the emoji of its kind, the field's level), where, how long it still takes by the estimate of
 * `detect.js` (`gather.endsAt`: the start plus the field's amount at the gather rate; `time left unknown` without one) and how old the scan is. `entry` is the
 * player's reading (`nick`, `tag`), `view` the map's (`kid`, `scanAt`).
 */
export function gatherLine(entry, gather, view, now) {
    const [emoji, name] = GATHERING[gather.kind] ?? [UNKNOWN_GATHERING, gather.type ? escapeMarkdown(gather.type) : 'resources'];
    const level = gather.level === null ? '' : ` (Lv.${gather.level})`;
    const left = gather.endsAt === null ? 'time left unknown' : formatLeft(gather.endsAt - new Date(now).getTime());
    return `${emoji} ${who(entry)} is gathering ${name}${level} at ${where({ x: gather.x, y: gather.y, kid: view.kid ?? null })} · ${left} · ${mapAge(view, now)} · ${serverTime(now)}`;
}

/**
 * What changed between two watch lists (as `signatureOf` writes them: the one the channels were last told about, and the current one) as lines: the
 * players added or removed, and the notifications switched off or on. Null when nothing differs.
 */
export function listChangeLines(before, after) {
    const lines = [];
    if (before.active !== after.active) lines.push(after.active ? '▶️ notifications on' : '⏸ notifications off');
    const names = (side, other) => Object.entries(side.players).filter(([uid]) => !(uid in other.players)).map(([, name]) => `**${escapeMarkdown(name)}**`);
    lines.push(...names(after, before).map((name) => `+ ${name}`), ...names(before, after).map((name) => `− ${name}`));
    return lines.length ? ['📋 **Watch list changed**', ...lines] : null;
}

/** The greeting of a chat that starts the bot: what is watched. `players` are `{ nick, tag }`. */
export function welcomeLines({ kid, active, players }) {
    const lines = [
        `🏴 **${NAME}** alerts you when a watched player drops their shield, moves, changes their name or their alliance, or starts gathering resources.`,
        `${SHIELDED} shielded · ${UNSHIELDED} unshielded`,
        `${GATHERING.herb[0]} herbs · ${GATHERING.grain[0]} grain · ${GATHERING.timber[0]} timber · ${GATHERING.diamond[0]} diamonds`,
        '',
        `Watching on K${kid}${active ? '' : ' (notifications off)'}:`,
    ];
    for (const { nick, tag } of players) lines.push(`• **${escapeMarkdown(nick)}**${tag ? ` [${escapeMarkdown(tag)}]` : ''}`);
    if (!players.length) lines.push('• nobody yet');
    return lines;
}

/** What a chat that is not in `TELEGRAM_CHAT_ID` gets for /start: its id, to hand to the owner. */
export function privateBotLine(chat) {
    return `Private bot. Your chat id is ${chat}: ask the owner to add it to TELEGRAM_CHAT_ID.`;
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
export const serverTime = (now) => serverClock(new Date(now).getTime());

/** `189599950` as `189.6M`. */
function formatPower(power) {
    if (typeof power !== 'number') return '?';
    if (power >= 1e9) return `${(power / 1e9).toFixed(1)}B`;
    if (power >= 1e6) return `${(power / 1e6).toFixed(1)}M`;
    if (power >= 1e3) return `${(power / 1e3).toFixed(1)}K`;
    return String(power);
}

/** Minutes since a moment in ms (never below 0), null when there is none. */
function minutesSince(ms, now) {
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

/** How long a gathering still takes, as `~2 h 13 min left` (`~47 min left`, `under 1 min left`, `~1 d 3 h left`; `estimated to be over` where the estimate is past). */
export function formatLeft(ms) {
    if (ms <= 0) return 'estimated to be over';
    const minutes = Math.round(ms / 60_000);
    if (minutes < 1) return 'under 1 min left';
    if (minutes < 60) return `~${minutes} min left`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `~${hours} h ${String(minutes % 60).padStart(2, '0')} min left`;
    return `~${Math.floor(hours / 24)} d ${hours % 24} h left`;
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
