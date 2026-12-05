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

/** An age in seconds as the largest whole unit: `{ unit: 'min' | 'hour' | 'day', n }` (a minute at least, never negative). */
export function ageParts(seconds) {
    const s = Math.max(0, seconds);
    if (s >= 86400) return { unit: 'day', n: Math.floor(s / 86400) };
    if (s >= 3600) return { unit: 'hour', n: Math.floor(s / 3600) };
    return { unit: 'min', n: Math.max(1, Math.floor(s / 60)) };
}
