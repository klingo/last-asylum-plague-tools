// How every page writes numbers, ages and picture links (pure, no DOM). One number style in every language: apostrophe
// thousands, point decimals (20'000, 189.6M, 12.5).

/** A whole number with apostrophe thousands: 94'150'367. */
export function fmt(value) {
    return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

/** A might short: 189.6M, 1.25B, 3.4K; the plain number below a thousand, an em dash for none. */
export function fmtPower(value) {
    if (!Number.isFinite(value)) return '—';
    const abs = Math.abs(value);
    if (abs >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
    if (abs >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
    return String(Math.round(value));
}

/** A time in seconds as its largest two units: `[['min', 2], ['s', 50]]`, `[['h', 1], ['min', 5]]`; `[['s', 0]]` for none. */
export function durationParts(seconds) {
    const total = Math.max(0, Math.round(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours > 0) return minutes > 0 ? [['h', hours], ['min', minutes]] : [['h', hours]];
    if (minutes > 0) return secs > 0 ? [['min', minutes], ['s', secs]] : [['min', minutes]];
    return [['s', secs]];
}

/** An age in seconds as the largest whole unit: `{ unit: 'min' | 'hour' | 'day', n }` (a minute at least, never negative). */
export function ageParts(seconds) {
    const s = Math.max(0, seconds);
    if (s >= 86400) return { unit: 'day', n: Math.floor(s / 86400) };
    if (s >= 3600) return { unit: 'hour', n: Math.floor(s / 3600) };
    return { unit: 'min', n: Math.max(1, Math.floor(s / 60)) };
}

/** Whether a value is an https link: the only kind of picture address a page loads (it comes from the tracker's data). */
export function isHttpsUrl(value) {
    return typeof value === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(value);
}

export const TRACKER_SITE = 'https://lastasylumtracker.com';

/** The tracker's page of a server's map, where its own "Update Map" button is; null for anything but a whole server number. */
export function mapUrl(kid) {
    return Number.isInteger(kid) && kid > 0 ? `${TRACKER_SITE}/map?kid=${kid}` : null;
}

/** The picture of a player without an avatar link or a default head of their own. */
export const DEFAULT_AVATAR = `${TRACKER_SITE}/static/avatars/head_90001.png`;

/**
 * The picture address of a player: their avatar link (the tracker gives a relative `/static/...` one for a default head,
 * which lives on its own site), else the default head their `icon_id` names, else `DEFAULT_AVATAR`. Always an https address.
 */
export function avatarSrc(avatarUrl, iconId) {
    if (isHttpsUrl(avatarUrl)) return avatarUrl;
    if (typeof avatarUrl === 'string' && /^\/static\/[\w./-]+$/.test(avatarUrl) && !avatarUrl.includes('..')) {
        return `${TRACKER_SITE}${avatarUrl}`;
    }
    if (Number.isInteger(iconId) && iconId > 0) return `${TRACKER_SITE}/static/avatars/head_${iconId}.png`;
    return DEFAULT_AVATAR;
}

/**
 * The state of a server's map scan (the Worker's `update`: job, cooldownSec, problem, budgetUsed) as one word: `queued` or `running` while a
 * scan goes, `outage` (the game is down) or `paused` (the tracker's map updates are off) while that lasts, `failed` after a scan that did not
 * finish, `budget` when the day's map calls are used up, `cooldown` while the kingdom's or the keys' wait is not over, else `ready`.
 * `cooldownSec` is what is left now (the answer's, less the time since it came).
 */
export function updateKind(update, cooldownSec = update.cooldownSec) {
    const status = update.job?.status;
    if (status === 'queued') return 'queued';
    if (status === 'logging_in' || status === 'scanning' || status === 'saving') return 'running';
    if (update.problem === 'game_outage') return 'outage';
    if (update.problem === 'map_updates_unavailable') return 'paused';
    if (status === 'failed' || status === 'lost') return 'failed';
    if (update.budgetUsed) return 'budget';
    return cooldownSec > 0 ? 'cooldown' : 'ready';
}
