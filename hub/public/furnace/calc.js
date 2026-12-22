// The Furnace Upgrade's arithmetic (pure, no DOM): when the Iron Ore needed for an upgrade will be there.

/**
 * An amount typed by a person, a whole number of at least 0. Either a number with a `k` or `m` after it (thousands, millions; a
 * point or comma is then the decimal point: `82.5k` is 82'500, `1,2m` 1'200'000), or digits that may carry apostrophe, space, comma
 * or point thousands (`20'000`, `20 000`, `20,000`, `20.000`). `null` for anything else.
 */
export function parseAmount(text) {
    const typed = String(text).trim().toLowerCase();
    const short = typed.match(/^(\d+(?:[.,]\d+)?)\s*([km])$/);
    if (short) return Math.round(Number(short[1].replace(',', '.')) * (short[2] === 'k' ? 1e3 : 1e6));
    const digits = typed.replace(/['\s,.\u2019]/g, '');
    return /^\d+$/.test(digits) ? Number(digits) : null;
}

/**
 * What is missing, how long the production takes to bring it and when that is. `now` and `readyAt` are milliseconds since the
 * epoch; `seconds` is rounded up, and `null` (with `readyAt` null) where something is missing and nothing is produced.
 */
export function furnaceEta({ have, need, perHour, now }) {
    const missing = Math.max(0, need - have);
    if (missing === 0) return { missing, seconds: 0, readyAt: now };
    if (!(perHour > 0)) return { missing, seconds: null, readyAt: null };
    const seconds = Math.ceil((missing / perHour) * 3600);
    return { missing, seconds, readyAt: now + seconds * 1000 };
}

/**
 * The inputs and the moment of the last calculation as the page keeps them in localStorage: `{ have, need, perHour, at }`, the
 * amounts whole numbers of at least 0 and `at` the moment (ms since the epoch) the result was counted from. `null` for text that is
 * not that (nothing saved, damaged, another shape), so the page starts empty.
 */
export function parseSaved(text) {
    let saved;
    try {
        saved = JSON.parse(text);
    } catch {
        return null;
    }
    if (saved === null || typeof saved !== 'object') return null;
    const { have, need, perHour, at } = saved;
    const amount = (n) => Number.isSafeInteger(n) && n >= 0;
    return amount(have) && amount(need) && amount(perHour) && Number.isFinite(at) ? { have, need, perHour, at } : null;
}
