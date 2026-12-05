// How the page writes numbers, ages and picture links (pure, no DOM: test/page.test.js imports it in Node).
// One number style in every language: apostrophe thousands, point decimals (20'000, 189.6M, 123.4).

/** A whole number with apostrophe thousands: 94'150'367. */
export function fmt(value) {
    return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

/** A might short: 189.6M, 1.25B; an em dash for none. */
export function fmtPower(value) {
    if (value === null || value === undefined) return '—';
    if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
    if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
    if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
    return String(Math.round(value));
}

/** A distance on the map: one decimal, apostrophe thousands (1'234.5). */
export function fmtDistance(value) {
    const [whole, decimals] = value.toFixed(1).split('.');
    return `${fmt(Number(whole))}.${decimals}`;
}

/** Whether a value is an https link: the only kind of picture address the page loads (it comes from the tracker's data). */
export function isHttpsUrl(value) {
    return typeof value === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(value);
}

export const TRACKER_SITE = 'https://lastasylumtracker.com';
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

/** The player's page on the tracker's site (the id is digits only, so nothing else can end up in the address). */
export function playerUrl(uid) {
    return /^\d+$/.test(String(uid)) ? `${TRACKER_SITE}/player/${uid}` : null;
}

/** An age in seconds as the largest whole unit: `{ unit: 'min' | 'hour' | 'day', n }` (a minute at least, never negative). */
export function ageParts(seconds) {
    const s = Math.max(0, seconds);
    if (s >= 86400) return { unit: 'day', n: Math.floor(s / 86400) };
    if (s >= 3600) return { unit: 'hour', n: Math.floor(s / 3600) };
    return { unit: 'min', n: Math.max(1, Math.floor(s / 60)) };
}
