// The game's clocks (pure, no DOM; the pages and the Worker both import it): its server time, its day and the tracker's pauses between scans.

/** The game's server time is UTC−2 all year (its day resets at its 00:00, our 02:00 UTC). */
export const SERVER_OFFSET_HOURS = -2;

/** The hour (UTC) of the game's daily reset. */
export const RESET_HOUR_UTC = -SERVER_OFFSET_HOURS;

const HOUR_MS = 3_600_000;

/** A moment (ms) shifted onto the game's clock: a Date whose UTC fields read the server's time. */
export const serverDate = (ms) => new Date(ms + SERVER_OFFSET_HOURS * HOUR_MS);

/** A moment (ms) on the game's clock, as `23:15 ST` (ST = server time). */
export const serverClock = (ms) => `${serverDate(ms).toISOString().slice(11, 16)} ST`;

/** The game day (it starts at the reset) of a moment (ms), as `YYYY-MM-DD`. */
export const gameDay = (ms) => serverDate(ms).toISOString().slice(0, 10);

/** When the game day `date` ("YYYY-MM-DD") is over, in ms: the day D ends at D+1 at the reset, the same moment for everybody. */
export const gameDayEnd = (date) => {
    const [year, month, day] = date.split('-').map(Number);
    return Date.UTC(year, month - 1, day + 1, RESET_HOUR_UTC);
};

/**
 * How long the tracker refuses a new scan of a kingdom after its last one (by anybody, through its website or the API): 10 minutes (the maintainer said 5, but the tracker's `fresh` answers of 2026-12-26 put the next scan 10 minutes after the last one), counted from the
 * map's `scanned_at`, which every map answer carries. So the page and the Worker know a scan is pointless without asking (a refused one costs a
 * request all the same). If the tracker says otherwise (`fresh: true` with `next_update_after_sec`), the Worker takes its word (update.js).
 */
export const KINGDOM_GAP_MS = 600_000;

/** How long one key must wait after starting a scan of any server before it may start the next (the key's own cooldown, across all servers). */
export const KEY_GAP_MS = 600_000;
