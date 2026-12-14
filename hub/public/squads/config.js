/** The rules of the ranking; nothing else in the tool names the periods. The server and the alliance are in wrangler.toml. */

/**
 * How many days (today included) a player's file keeps. Older days are dropped on every run, and a file with no day left
 * is deleted: a player who left the alliance disappears this many days after their last day. Raising it is enough to
 * keep more from then on (what was dropped is gone).
 */
export const HISTORY_DAYS = 90;

/** The rank and might change compare with the newest snapshot at least this many days old. */
export const COMPARE_DAYS = 7;

/** Squads that count: a player has up to four, the strongest this many are ranked. */
export const TOP_SQUADS = 3;

/**
 * A squad whose reading is more than this many hours older than the newest reading of the same player is marked as
 * possibly outdated: the tracker has seen the player since, and gear moves between squads, so a squad it hasn't seen again
 * may have lost (or gained) gear in the meantime.
 */
export const OUTDATED_HOURS = 24;

/**
 * Whether a player's details show their world place (the chips that open /ranks/). Off while the world rank sweep is paused (the
 * tracker's website routes it reads are blocked, see cron.js): the page then asks for no ranks and shows no chips. Set it back to
 * true together with the sweep.
 */
export const SHOW_WORLD_RANKS = false;

/** A squad the tracker last saw on the map longer ago than this many days is shown faint. */
export const STALE_SQUAD_DAYS = 14;
