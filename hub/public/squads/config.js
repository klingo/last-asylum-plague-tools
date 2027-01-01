/** The rules of the ranking; nothing else in the tool names the periods. The server and the alliance are in wrangler.toml. */

/**
 * How many days (today included) the page is given: `GET /api/squads/data` has the days from this many back, and a player with no day in
 * them is left out, so one who left the alliance disappears from the ranking this many days after their last day. It is only a window:
 * the database keeps every day (src/tools/squads/store.js), so raising it shows more at once.
 */
export const HISTORY_DAYS = 90;

/** The rank and might change compare with the newest snapshot at least this many days old. */
export const COMPARE_DAYS = 7;

/** Squads that count: a player has up to four, the strongest this many are ranked. */
export const TOP_SQUADS = 3;

/**
 * A squad whose reading is more than this many hours older than the newest reading of the same player is marked as
 * possibly outdated: the tracker has seen the player since, so a squad it hasn't seen again may have changed in the meantime.
 */
export const OUTDATED_HOURS = 24;

/**
 * A squad's rise of at least this much over its last counted reading waits for the tracker's next sighting of that squad before the
 * ranking counts it (the user's figure: gear is worth 3M to about 12M and no squad gains 3M between two readings by itself, so such a
 * rise is gear moved in from another squad, which the tracker may not have seen leave yet). Drops count at once.
 */
export const JUMP_CONFIRM = 3_000_000;

/**
 * A rise is measured against the highest might the squad counted with in this many days, so a squad that dipped and is back where it was
 * (gear off for a day) counts again at once: it is a restore, not a gain (DebbySaphira, 2026-12-26: two squads 5M down for a day).
 */
export const PEAK_DAYS = 7;

/** The next sighting confirms a waiting jump when its might is at least this share of the jumped might (confirmed jumps stayed within -1.6 %, reverts fell 7 % or more). */
export const CONFIRM_SHARE = 0.95;

/** A squad the tracker last saw on the map longer ago than this many days is shown faint. */
export const STALE_SQUAD_DAYS = 14;
