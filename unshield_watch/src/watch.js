/**
 * The logic of the Unshield Watch, without any I/O (index.js does the calls): the config the Worker's `[vars]` make,
 * the request budget of a tick, the round-robin over the watched players, the shielded > unshielded detection, the
 * check that a named player is still in the alliance written after the name (`Name:TAG`) and the Discord text.
 *
 * Budget: a key allows 1000 (free) or 2000 (paid) requests per UTC day and the shield state is only on a player's
 * profile (one request per player), so a tick (5 minutes) gets what is left of each key's day budget divided by the
 * ticks left of the day, at most `MAX_PER_TICK` altogether (a Worker may make 50 subrequests, the webhooks are among
 * them). With several keys their budgets add up. The watched players are then checked in rotation: few players are
 * checked every tick, many take a while to come round.
 */

export const TICK_MINUTES = 5;
export const MAX_PER_TICK = 40;
// Map data this old (minutes) is flagged in an alert: the player may have shielded again since the scan.
export const STALE_MINUTES = 60;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// Discord refuses a message over 2000 characters.
const MESSAGE_LIMIT = 1900;

/** The UTC day of a moment as `YYYY-MM-DD` (the API's quota resets at 00:00 UTC). */
export function dayOf(now) {
    return new Date(now).toISOString().slice(0, 10);
}

/** The first moment of the next UTC day (ms). */
export function nextMidnight(now) {
    const t = new Date(now).getTime();
    return t - (t % DAY) + DAY;
}

/** How many ticks are left of the UTC day, the current one included (at least 1). */
export function ticksLeftToday(now) {
    const t = new Date(now).getTime();
    return Math.max(1, Math.ceil((nextMidnight(t) - t) / (TICK_MINUTES * MINUTE)));
}

/**
 * How many API requests this tick may make: the day's budget left, spread over the ticks left, never more than the
 * last `remaining` the API reported (null = not known yet) or `MAX_PER_TICK`.
 */
export function batchSize({ budget, used, remaining = null, now }) {
    let left = Math.max(0, budget - used);
    if (remaining !== null) left = Math.min(left, remaining);
    return Math.min(MAX_PER_TICK, Math.ceil(left / ticksLeftToday(now)));
}

/** The next `n` items of `list` after `cursor`, wrapping round, and the cursor behind them. */
export function nextBatch(list, cursor, n) {
    if (!list.length) return { batch: [], cursor: 0 };
    const count = Math.min(n, list.length);
    const batch = [];
    for (let i = 0; i < count; i++) batch.push(list[(cursor + i) % list.length]);
    return { batch, cursor: (cursor + count) % list.length };
}

/** A list from a `[vars]` value: an array or a comma separated string. */
function toList(value) {
    const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
    return items.map((item) => String(item).trim()).filter(Boolean);
}

/** A `PLAYERS` entry: `Name`, or `Name:TAG` (the alliance the player must stay in; `[TAG]` is fine too). */
export function parsePlayer(item) {
    const colon = item.lastIndexOf(':');
    if (colon < 0) return { name: item, tag: '' };
    const tag = item.slice(colon + 1).trim().replace(/^\[|\]$/g, '');
    return { name: item.slice(0, colon).trim(), tag };
}

/**
 * The watch list and limits from the Worker's variables. `LAT_API_KEY` holds one key or several (comma separated);
 * `DAILY_BUDGET` is one number or a list, one per key in the same order (the last one stands for any key after it;
 * 900 without any). `keys` pairs them, `dailyBudget` is the sum over all keys.
 */
export function readConfig(env) {
    const budgetList = toList(typeof env.DAILY_BUDGET === 'number' ? [env.DAILY_BUDGET] : env.DAILY_BUDGET)
        .map(Number)
        .filter(Number.isFinite);
    const keyList = toList(env.LAT_API_KEY);
    const budgets = Array.from({ length: Math.max(1, keyList.length) }, (_, i) => budgetList[i] ?? budgetList.at(-1) ?? 900);
    return {
        server: Number(env.SERVER),
        alliances: toList(env.ALLIANCES),
        players: toList(env.PLAYERS).map(parsePlayer).filter((player) => player.name),
        keys: keyList.map((key, i) => ({ key, budget: budgets[i] })),
        dailyBudget: budgets.reduce((sum, budget) => sum + budget, 0),
        fresh: env.FRESH === true || env.FRESH === 'true',
        shieldedMoves: env.SHIELDED_MOVES !== false && env.SHIELDED_MOVES !== 'false',
        webhooks: toList(env.DISCORD_WEBHOOK_URL),
        telegram: {
            token: String(env.TELEGRAM_BOT_TOKEN ?? '').trim(),
            chats: toList(env.TELEGRAM_CHAT_ID),
            secret: String(env.TELEGRAM_WEBHOOK_SECRET ?? '').trim(),
        },
    };
}

/** What identifies a watch list: when it changes, the rosters and names are looked up again. */
export function configSignature(config) {
    const players = config.players.map(({ name, tag }) => (tag ? `${name}:${tag}` : name));
    return JSON.stringify([config.server, config.alliances, players]);
}

/** `Name:TAG` of a signature's player entry as a line part: **Name** [TAG]. */
function playerPart(item) {
    const { name, tag } = parsePlayer(item);
    return `**${escapeMarkdown(name)}**${tag ? ` [${escapeMarkdown(tag)}]` : ''}`;
}

/**
 * What changed between two watch lists (as `configSignature` writes them: the one the channels were last told about,
 * and the current one) as Discord text lines: the server, and the alliances and players added or removed. Null when
 * nothing differs (the order alone doesn't count) or a signature can't be read.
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
    lines.push(...diff('+', now[1], old[1], alliance), ...diff('−', old[1], now[1], alliance));
    lines.push(...diff('+', now[2], old[2], playerPart), ...diff('−', old[2], now[2], playerPart));
    return lines.length ? ['📋 **Watch list changed**', ...lines] : null;
}

/**
 * The state of a new KV (or after a change of the watch list). What a change keeps: `players` (what is known of each
 * player), `dropped` (the named players who left their alliance: name > the tag they left, no longer watched) and
 * `nameToUid` (name > player id, so a name isn't looked up again and a renamed player stays followed). `server` is
 * the one the ids belong to. `announced` is the signature of the watch list the channels were last told about.
 * `used`, `remaining` (what the API last said was left, null = not known) and `warnedDay` (the day a rejected key was
 * reported) have one entry per API key, in the order of `LAT_API_KEY`.
 */
export function freshState(day, { players = {}, dropped = {}, nameToUid = {}, server = null, keys = 1 } = {}) {
    return {
        day,
        used: Array(keys).fill(0),
        remaining: Array(keys).fill(null),
        cursor: 0,
        signature: '',
        announced: '',
        server,
        rosters: {},
        alliances: {},
        nameToUid,
        failed: {},
        players,
        dropped,
        warnedDay: Array(keys).fill(''),
        limitWarnedDay: '',
    };
}

/** Every watched uid (alliance members and the named players who haven't left), sorted so the rotation is stable. */
export function watchedUids(state) {
    const named = Object.entries(state.nameToUid)
        .filter(([name]) => !state.dropped[name])
        .map(([, uid]) => uid);
    const uids = new Set([...Object.values(state.alliances).flat(), ...named]);
    return [...uids].sort((a, b) => Number(a) - Number(b));
}

/**
 * Compares a profile with what was stored. An alert for a player who is unshielded and was seen shielded before, or
 * wasn't seen before (the watch starts: whoever is already open is told once). `moved` is where a player was before,
 * when the position changed (shielded or not, a move is rare and costly, so every one is told), except at the drop
 * of the shield, whose alert has the new position. A profile without a `shielding` number tells nothing: the stored
 * entry stays.
 */
export function detectChanges(prev, profile) {
    if (typeof profile.shielding !== 'number') return { entry: prev, alert: false, moved: null };
    const shielding = profile.shielding > 0 ? 1 : 0;
    const entry = {
        shielding,
        x: profile.x ?? prev?.x ?? null,
        y: profile.y ?? prev?.y ?? null,
        map_updated_at: profile.map_updated_at ?? null,
        nick: profile.nick ?? profile.nick_name ?? prev?.nick ?? '?',
        abbr: profile.union_abbr ?? profile.alliance_abbr ?? prev?.abbr ?? '',
        kid: profile.sid ?? profile.kid ?? prev?.kid ?? null,
        power: profile.power ?? prev?.power ?? null,
    };
    const alert = shielding === 0 && (prev === undefined || prev.shielding === 1);
    const known = prev?.x != null && prev?.y != null && profile.x != null && profile.y != null;
    const changed = known && (profile.x !== prev.x || profile.y !== prev.y);
    const moved = changed && !alert ? { x: prev.x, y: prev.y } : null;
    return { entry, alert, moved };
}

/** The alliance tag a profile shows ('' = none), undefined when the profile doesn't say. */
export function allianceOf(profile) {
    if (!('union_abbr' in profile) && !('alliance_abbr' in profile)) return undefined;
    return profile.union_abbr || profile.alliance_abbr || '';
}

/** Whether a profile shows another alliance than `tag` (the case doesn't matter; unknown is not a change). */
export function leftAlliance(profile, tag) {
    const abbr = allianceOf(profile);
    return abbr !== undefined && abbr.toLowerCase() !== tag.toLowerCase();
}

/** `189599950` as `189.6M`. */
export function formatPower(power) {
    if (typeof power !== 'number') return '?';
    if (power >= 1e9) return `${(power / 1e9).toFixed(1)}B`;
    if (power >= 1e6) return `${(power / 1e6).toFixed(1)}M`;
    if (power >= 1e3) return `${(power / 1e3).toFixed(1)}K`;
    return String(power);
}

/** A name safe inside Discord's markdown. */
function escapeMarkdown(text) {
    return text.replace(/([\\*_`~|>])/g, '\\$1');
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

/** How old the tracker's map data of an entry is, as a line part (or that the age is unknown). */
function mapAge(entry, now) {
    const age = formatAge(entry.map_updated_at, now);
    return age === null ? 'map data age unknown' : `map data ${age} old`;
}

/** The alert's note on the map data: its age, with a warning when it is old. */
function mapDataNote(entry, now) {
    const stale = minutesSince(entry.map_updated_at, now) >= STALE_MINUTES ? ' ⚠️ old, may be shielded again' : '';
    return ` · ${mapAge(entry, now)}${stale}`;
}

/** One alert line: who, where, and how old the tracker's map data is (an alert is only as fresh as that). */
export function alertLine(entry, now) {
    const where = entry.x === null || entry.y === null ? 'unknown coordinates' : `**X ${entry.x} : Y ${entry.y}**`;
    const alliance = entry.abbr ? ` [${escapeMarkdown(entry.abbr)}]` : '';
    const server = entry.kid === null ? '' : ` (K${entry.kid})`;
    const age = mapDataNote(entry, now);
    const power = formatPower(entry.power);
    return `🔓 **${escapeMarkdown(entry.nick)}**${alliance} unshielded at ${where}${server} · power ${power}${age}`;
}

/** The line for a player who moved: where to, where from, a note when they are shielded, and the map data's age. */
export function moveLine(entry, from, now) {
    const to = `X ${entry.x} : Y ${entry.y}`;
    const shield = entry.shielding === 1 ? ' · shielded' : '';
    return `📍 **${escapeMarkdown(entry.nick)}** moved to ${to} (was X ${from.x} : Y ${from.y})${shield} · ${mapAge(entry, now)}`;
}

/** The warning that the key's daily limit is used up: until when the checks pause (Discord shows it in local time). */
export function limitLine(now) {
    const reset = Math.floor(nextMidnight(now) / 1000);
    const until = `<t:${reset}:f> (<t:${reset}:R>)`;
    return `⚠️ Unshield Watch: the daily request limit is used up, so checks are paused until ${until}, the UTC reset.`;
}

/** The line for a named player who is no longer in the alliance he or she was to stay in: where last seen. */
export function leftLine({ nick, tag, abbr, x, y, kid }) {
    const where = x === null || y === null ? 'unknown coordinates' : `**X ${x} : Y ${y}**`;
    const nowIn = abbr ? `in [${escapeMarkdown(abbr)}]` : 'in no alliance';
    const server = kid === null ? '' : ` (K${kid})`;
    const left = `left [${escapeMarkdown(tag)}], now ${nowIn}`;
    return `🚪 **${escapeMarkdown(nick)}** ${left} · last seen at ${where}${server} · no longer watched`;
}

/** The greeting of a chat that starts the bot: what is watched (Discord markup, like every message). */
export function welcomeLines(config, state) {
    const lines = [
        '🏴 **STBF Unshield Watcher** tells you here when a watched player drops their shield, and when one who is unshielded moves.',
        '',
        `Watching on K${config.server}:`,
    ];
    for (const tag of config.alliances) {
        const count = state?.alliances?.[tag]?.length;
        lines.push(`• alliance **${escapeMarkdown(tag)}**${count ? ` (${count} members)` : ''}`);
    }
    for (const { name, tag } of config.players) {
        const alliance = tag ? ` [${escapeMarkdown(tag)}]` : '';
        const dropped = state?.dropped?.[name] === tag ? ' (left the alliance, no longer watched)' : '';
        lines.push(`• **${escapeMarkdown(name)}**${alliance}${dropped}`);
    }
    if (lines.length === 3) lines.push('• nobody yet');
    const watched = state ? watchedUids(state).length : 0;
    if (watched && config.dailyBudget > 0) {
        lines.push('', `⏱ Every player is checked about every ${checkInterval(watched, config.dailyBudget)}.`);
    }
    return lines;
}

/** How often each of `players` is checked: the day's budget gives a tick this many profiles, they come round in turn. */
export function checkInterval(players, budget) {
    const perTick = Math.min(MAX_PER_TICK, budget / ((24 * 60) / TICK_MINUTES));
    const minutes = Math.max(TICK_MINUTES, Math.round((players / perTick) * TICK_MINUTES));
    return minutes < 120 ? `${minutes} min` : `${(minutes / 60).toFixed(1)} h`;
}

const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// What a message of this file uses of Discord's markup: **bold** (a name inside has its markdown characters escaped
// with a backslash), such an escaped character on its own, and a full date `<t:seconds:f>`.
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

/** The Discord messages for a tick's lines (one, or more when they would not fit in one message). */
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
