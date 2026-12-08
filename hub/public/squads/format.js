// How the page writes numbers and ages (pure, no DOM: test/squads/page.test.js imports it in Node).
// One number style in every language: apostrophe thousands, point decimals (20'000, 34.8M).

const MINUS = '−';

/** A whole number with apostrophe thousands: 94'150'367. */
export function fmt(value) {
    return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

/** A might short: 34.8M, 1.25B (the full number goes in a tooltip); an em dash for none. */
export function fmtPower(value) {
    if (value === null || value === undefined) return '—';
    const size = Math.abs(value);
    if (size >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
    if (size >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
    if (size >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
    return String(Math.round(value));
}

/** A change of might: +2.1M, −0.4M, ±0; empty for none. */
export function fmtChange(value) {
    if (value === null || value === undefined) return '';
    if (value === 0) return '±0';
    return `${value > 0 ? '+' : MINUS}${fmtPower(Math.abs(value))}`;
}

/** Whether a value is an https link: the only kind of picture address the page loads (it comes from the tracker's data). */
export function isHttpsUrl(value) {
    return typeof value === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(value);
}

/** Whole days between a Unix time (seconds) and now (seconds); never negative. */
export function ageDays(unixSeconds, nowSeconds) {
    return Math.max(0, Math.floor((nowSeconds - unixSeconds) / 86400));
}

/** Whole hours between a Unix time (seconds) and now (seconds); never negative. */
export function ageHours(unixSeconds, nowSeconds) {
    return Math.max(0, Math.floor((nowSeconds - unixSeconds) / 3600));
}

/** The reference time of a table, in Unix seconds: its fetch time, else the end of its date. */
export function referenceSeconds(table) {
    const time = Date.parse(table.fetchedAt ?? `${table.date}T23:59:59Z`);
    return time / 1000;
}

/** A moment (ISO time) as date and time in the viewer's local time zone and the page's language: 4 Dec 2026, 21:21. */
export function fmtMoment(iso, lang) {
    return new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}
