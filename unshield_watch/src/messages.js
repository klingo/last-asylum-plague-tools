/**
 * Every text the Worker posts to Discord and Telegram, in one place: change a wording here. (The log lines of
 * `wrangler tail` are not among them, they are in index.js.)
 *
 * The texts are written for Discord's markdown: `**bold**`, and a name is passed through `escapeMarkdown` first.
 * `toTelegramHtml` turns a finished text into Telegram's HTML for the bot, so keep to what it knows: `**bold**`, the
 * escapes `escapeMarkdown` makes and the date `<t:seconds:f>` (`<t:seconds:R>` is dropped for Telegram). A text is
 * either one line or, where the function says `Lines`, a list of lines that are sent together.
 *
 * The alert, move and left lines end with the game's server time (`serverTime`: UTC−2, `23:15 ST`).
 *
 * The texts, in the order they come up:
 *   alertLine        ⚔️ a player who is unshielded (first sighting, or the shield dropped)
 *   moveLine         📍 a player who moved, with 🛡️ (shielded) or ⚔️ (unshielded)
 *   leftLine         🚪 a named player who left the alliance written after the name
 *   listChangeLines  📋 the watch list was changed
 *   welcomeLines     🏴 the greeting of /start
 *   privateBotLine   the answer to /start from a chat that is not allowed
 *   keyRejectedLine  ⚠️ an API key was rejected (401)
 *   limitLine        ⚠️ the daily request limit is used up
 */
import { checkInterval, nextMidnight, parsePlayer, watchedUids } from './watch.js';

// What the bot calls itself in its greeting and warnings.
const NAME = 'STBF Watcher';
// The shield state of a player in a text: shielded / unshielded.
const SHIELDED = '🛡️';
const UNSHIELDED = '⚔️';

// Map data this old (minutes) is flagged in an alert: the player may have shielded again since the scan.
export const STALE_MINUTES = 60;

// ---- The texts ------------------------------------------------------------------------------------------------

/** One alert line: who, where, and how old the tracker's map data is (an alert is only as fresh as that). */
export function alertLine(entry, now) {
    const where = entry.x === null || entry.y === null ? 'unknown coordinates' : `**X ${entry.x} : Y ${entry.y}**`;
    const server = entry.kid === null ? '' : ` (K${entry.kid})`;
    const age = mapDataNote(entry, now);
    const power = formatPower(entry.power);
    return `${UNSHIELDED} ${who(entry)} unshielded at ${where}${server} · power ${power}${age} · ${serverTime(now)}`;
}

/** The line for a player who moved: where to, where from, their shield state, and the scan's age. */
export function moveLine(entry, from, now) {
    const to = `X ${entry.x} : Y ${entry.y}`;
    const icon = entry.shielding === 1 ? SHIELDED : UNSHIELDED;
    return `📍${icon} ${who(entry)} moved to ${to} (was X ${from.x} : Y ${from.y}) · ${mapAge(entry, now)} · ${serverTime(now)}`;
}

/** The line for a named player who is no longer in the alliance he or she was to stay in: where last seen. */
export function leftLine({ nick, tag, abbr, x, y, kid }, now) {
    const where = x === null || y === null ? 'unknown coordinates' : `**X ${x} : Y ${y}**`;
    const nowIn = abbr ? `[${escapeMarkdown(abbr)}]` : 'no alliance';
    const server = kid === null ? '' : ` (K${kid})`;
    const left = `left [${escapeMarkdown(tag)}] → ${nowIn}`;
    return `🚪 **${escapeMarkdown(nick)}** ${left} · last seen at ${where}${server} · no longer watched · ${serverTime(now)}`;
}

/**
 * What changed between two watch lists (as `configSignature` writes them: the one the channels were last told about,
 * and the current one) as lines: the server, and the alliances and players added or removed. Null when nothing
 * differs (the order alone doesn't count) or a signature can't be read.
 */
export function listChangeLines(before, after) {
    let old;
    let now;
    try {
        [old, now] = [JSON.parse(before), JSON.parse(after)];
    } catch {
        return null;
    }
    const lines = [];
    if (old[0] !== now[0]) lines.push(`server K${old[0]} → K${now[0]}`);
    const diff = (sign, list, other, part) =>
        list.filter((item) => !other.includes(item)).map((item) => `${sign} ${part(item)}`);
    const alliance = (tag) => `alliance **${escapeMarkdown(tag)}**`;
    const player = (item) => {
        const { name, tag } = parsePlayer(item);
        return `**${escapeMarkdown(name)}**${tag ? ` [${escapeMarkdown(tag)}]` : ''}`;
    };
    lines.push(...diff('+', now[1], old[1], alliance), ...diff('−', old[1], now[1], alliance));
    lines.push(...diff('+', now[2], old[2], player), ...diff('−', old[2], now[2], player));
    return lines.length ? ['📋 **Watch list changed**', ...lines] : null;
}

/** The greeting of a chat that starts the bot: what is watched and how often. `state` is null before the first tick. */
export function welcomeLines(config, state) {
    const lines = [
        `🏴 **${NAME}** alerts you when a watched player drops their shield or moves.`,
        `${SHIELDED} shielded · ${UNSHIELDED} unshielded`,
        '',
        `Watching on K${config.server}:`,
    ];
    const listed = lines.length;
    for (const tag of config.alliances) {
        const count = state?.alliances?.[tag]?.length;
        lines.push(`• alliance **${escapeMarkdown(tag)}**${count ? ` (${count} members)` : ''}`);
    }
    for (const { name, tag } of config.players) {
        const alliance = tag ? ` [${escapeMarkdown(tag)}]` : '';
        const dropped = state?.dropped?.[name] === tag ? ' (left the alliance, no longer watched)' : '';
        lines.push(`• **${escapeMarkdown(name)}**${alliance}${dropped}`);
    }
    if (lines.length === listed) lines.push('• nobody yet');
    const watched = state ? watchedUids(state).length : 0;
    if (watched && config.dailyBudget > 0) {
        lines.push('', `⏱ Each player is checked about every ${checkInterval(watched, config.dailyBudget)}.`);
    }
    return lines;
}

/** What a chat that is not in `TELEGRAM_CHAT_ID` gets for /start: its id, to hand to the owner. */
export function privateBotLine(chat) {
    return `Private bot. Your chat id is ${chat}: ask the owner to add it to TELEGRAM_CHAT_ID.`;
}

/** The warning that the tracker rejected an API key (`index` counts from 0; the number only shows with several keys). */
export function keyRejectedLine(index, total) {
    const which = total > 1 ? ` ${index + 1}` : '';
    return `⚠️ ${NAME}: API key${which} rejected (401).`;
}

/** The warning that the daily request limit is used up: until when the checks pause (the UTC reset; Discord shows it in local time). */
export function limitLine(now) {
    const reset = Math.floor(nextMidnight(now) / 1000);
    const until = `<t:${reset}:f> (<t:${reset}:R>)`;
    return `⚠️ ${NAME}: daily request limit used up, paused until ${until}.`;
}

// ---- Parts and formats ----------------------------------------------------------------------------------------

/** Who a player is, the same in the alert and the move: `**Name** [TAG]`, without the tag when the player has no alliance. */
function who({ nick, abbr }) {
    return `**${escapeMarkdown(nick)}**${abbr ? ` [${escapeMarkdown(abbr)}]` : ''}`;
}

/** How old the tracker's map data of an entry is, as a line part (or that the age is unknown). */
function mapAge(entry, now) {
    const age = formatAge(entry.map_updated_at, now);
    return age === null ? 'scan age unknown' : `scan ${age} old`;
}

/** The alert's note on the map data: its age, with a warning when it is old. */
function mapDataNote(entry, now) {
    const stale = minutesSince(entry.map_updated_at, now) >= STALE_MINUTES ? ' ⚠️ stale' : '';
    return ` · ${mapAge(entry, now)}${stale}`;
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

/** Minutes since a Unix timestamp in seconds (never below 0), null when there is no timestamp. */
export function minutesSince(seconds, now) {
    if (typeof seconds !== 'number') return null;
    return Math.max(0, Math.round((new Date(now).getTime() / 1000 - seconds) / 60));
}

/** `138 min`, and from a day on `1 d 3 h`; null when there is no timestamp. */
export function formatAge(seconds, now) {
    const minutes = minutesSince(seconds, now);
    if (minutes === null) return null;
    if (minutes < 24 * 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

/** A name safe inside Discord's markdown. */
function escapeMarkdown(text) {
    return text.replace(/([\\*_`~|>])/g, '\\$1');
}

// ---- For Telegram ---------------------------------------------------------------------------------------------

const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// What the texts use of Discord's markup: **bold** (a name inside has its markdown characters escaped with a
// backslash), such an escaped character on its own, and a full date `<t:seconds:f>`.
const DISCORD_MARKUP = /\*\*((?:\\.|[^*\\])+)\*\*|\\([\\*_`~|>])|<t:(\d+):f>/g;

/**
 * A message written for Discord as Telegram HTML (`parse_mode: 'HTML'`): bold stays bold, escaped characters lose
 * their backslash, a date `<t:…:f>` is written out in UTC and the relative one (`<t:…:R>`, which Telegram can't show)
 * is dropped.
 */
export function toTelegramHtml(message) {
    const text = message.replace(/ \(<t:\d+:R>\)/g, '');
    let html = '';
    let last = 0;
    for (const match of text.matchAll(DISCORD_MARKUP)) {
        html += escapeHtml(text.slice(last, match.index));
        if (match[1] !== undefined) html += `<b>${escapeHtml(match[1].replace(/\\(.)/g, '$1'))}</b>`;
        else if (match[2] !== undefined) html += escapeHtml(match[2]);
        else html += `${new Date(Number(match[3]) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
        last = match.index + match[0].length;
    }
    return html + escapeHtml(text.slice(last));
}
