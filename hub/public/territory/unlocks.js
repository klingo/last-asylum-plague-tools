// When the kingdom unlocks the higher city levels and the Royal City, for the Territory Plan page (pure, no DOM).
// Stored in game time, which is the game server's time: UTC-2, so its 00:00 is 02:00 UTC (03:00 CET). Every unlock is global, the same moment for everybody; the
// page shows it in the viewer's local time. A row leaves the list when its moment is reached; with none left the page hides the whole box. Add the next unlock
// here when the game announces it.

/** The game server's offset to UTC in hours (its 00:00 = our 02:00 UTC). */
export const GAME_UTC_OFFSET_HOURS = -2;

/** The unlocks in the order they come: `kind` is `city` (with its `level`) or `royal`; `at` is "YYYY-MM-DD HH:MM" in game time. */
export const UNLOCKS = [
    { kind: 'city', level: 3, at: '2026-12-30 12:00' },
    { kind: 'city', level: 4, at: '2027-01-02 12:00' },
    { kind: 'city', level: 5, at: '2027-01-06 12:00' },
    { kind: 'city', level: 6, at: '2027-01-09 12:00' },
    { kind: 'royal', at: '2027-01-17 12:00' },
];

/** A game time "YYYY-MM-DD HH:MM" as a moment in ms (UTC epoch). */
export function gameTimeMs(gameTime) {
    const [, year, month, day, hour, minute] = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(gameTime) ?? [];
    if (year === undefined) throw new Error(`not a game time: ${gameTime}`);
    return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour) - GAME_UTC_OFFSET_HOURS, Number(minute));
}

/** The unlocks still to come at `nowMs`, as `{ kind, level?, at, atMs }` in their order. */
export const pendingUnlocks = (nowMs) =>
    UNLOCKS.map((unlock) => ({ ...unlock, atMs: gameTimeMs(unlock.at) })).filter((unlock) => unlock.atMs > nowMs);

/** What is left until a moment, `ms` away, as `{ days, time }`: whole days and "HH:MM:SS" for the rest (0 and "00:00:00" for a moment that is past). */
export function countdown(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const pad = (n) => String(n).padStart(2, '0');
    return { days: Math.floor(total / 86_400), time: `${pad(Math.floor((total % 86_400) / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}` };
}
