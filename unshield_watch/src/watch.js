/**
 * The logic of the Unshield Watch, without any I/O (index.js does the calls): the config the Worker's `[vars]` make,
 * the request budget of a tick, the round-robin over the watched players, the shielded > unshielded detection and the
 * Discord text.
 *
 * Budget: the tracker allows 1000 requests per UTC day and the shield state is only on a player's profile (one request
 * per player), so a tick (5 minutes) gets what is left of the day's budget divided by the ticks left of the day, at
 * most `MAX_PER_TICK` (a Worker may make 50 subrequests, the webhook is one of them). The watched players are then
 * checked in rotation: few players are checked every tick, many take a while to come round.
 */

export const TICK_MINUTES = 5;
export const MAX_PER_TICK = 40;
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

/** The watch list and limits from the Worker's variables. */
export function readConfig(env) {
    const budget = Number(env.DAILY_BUDGET ?? 900);
    return {
        server: Number(env.SERVER),
        alliances: toList(env.ALLIANCES),
        players: toList(env.PLAYERS),
        dailyBudget: Number.isFinite(budget) ? budget : 900,
        fresh: env.FRESH === true || env.FRESH === 'true',
    };
}

/** What identifies a watch list: when it changes, the rosters and names are looked up again. */
export function configSignature(config) {
    return JSON.stringify([config.server, config.alliances, config.players]);
}

/** The state of a new KV (or after a change of the watch list; `players` keeps what is known of each player). */
export function freshState(day, players = {}) {
    return {
        day,
        used: 0,
        remaining: null,
        cursor: 0,
        signature: '',
        rosters: {},
        alliances: {},
        nameToUid: {},
        failed: {},
        players,
        warnedDay: '',
    };
}

/** Every watched uid (alliance members and the named players), sorted so the rotation is stable. */
export function watchedUids(state) {
    const uids = new Set([...Object.values(state.alliances).flat(), ...Object.values(state.nameToUid)]);
    return [...uids].sort((a, b) => Number(a) - Number(b));
}

/**
 * Compares a profile with what was stored. An alert only for a player seen shielded who now isn't (a first sighting is
 * only stored). A profile without a `shielding` number tells nothing: the stored entry stays.
 */
export function detectChanges(prev, profile) {
    if (typeof profile.shielding !== 'number') return { entry: prev, alert: false };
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
    return { entry, alert: prev?.shielding === 1 && shielding === 0 };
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

/** One alert line: who, where, and how old the tracker's map data is (an alert is only as fresh as that). */
export function alertLine(entry, now) {
    const where = entry.x === null || entry.y === null ? 'unknown coordinates' : `**X ${entry.x} : Y ${entry.y}**`;
    const alliance = entry.abbr ? ` [${escapeMarkdown(entry.abbr)}]` : '';
    const server = entry.kid === null ? '' : ` (K${entry.kid})`;
    const age = entry.map_updated_at
        ? ` · map data ${Math.max(0, (new Date(now).getTime() / 1000 - entry.map_updated_at) / 3600).toFixed(1)} h old`
        : '';
    const power = formatPower(entry.power);
    return `🔓 **${escapeMarkdown(entry.nick)}**${alliance} unshielded at ${where}${server} · power ${power}${age}`;
}

/** The Discord messages for a tick's alerts (one, or more when they would not fit in one message). */
export function formatAlerts(entries, now) {
    const messages = [];
    let current = '';
    for (const line of entries.map((entry) => alertLine(entry, now))) {
        if (current && current.length + line.length + 1 > MESSAGE_LIMIT) {
            messages.push(current);
            current = '';
        }
        current += (current ? '\n' : '') + line;
    }
    if (current) messages.push(current);
    return messages;
}
