// How the page writes numbers and ages (pure, no DOM: test/squads/page.test.js imports it in Node).
// One number style in every language (`fmt`, `fmtPower`: the shell's).
import { fmtPower } from '../shell/format.js';

export { fmt, fmtPower } from '../shell/format.js';

const MINUS = '−';

/** A change of might: +2.1M, −0.4M, ±0; empty for none. */
export function fmtChange(value) {
    if (value === null || value === undefined) return '';
    if (value === 0) return '±0';
    return `${value > 0 ? '+' : MINUS}${fmtPower(Math.abs(value))}`;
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
