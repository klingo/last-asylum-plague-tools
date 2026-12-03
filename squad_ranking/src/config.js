/** What the tool is about and the rules of the ranking; nothing else in the tool names the alliance or the windows. */

/** The server (kingdom) and the alliance's tag. The tag is `SoIM`: a capital i, not an l. */
export const SERVER = 127;
export const ALLIANCE = 'SoIM';

/**
 * How many days (today included) a player's file keeps. Older days are dropped on every run, and a file with no day left
 * is deleted: a player who left the alliance disappears this many days after their last day. Raising it is enough to
 * keep more from then on (what was dropped is only in git's history).
 */
export const HISTORY_DAYS = 90;

/** A squad counts with its highest might of the last this many days (today included), so a dip doesn't cost a rank. */
export const WINDOW_DAYS = 7;

/** The rank and might change compare with the newest snapshot at least this many days old. */
export const COMPARE_DAYS = 7;

/** Squads that count: a player has up to four, the strongest this many are ranked. */
export const TOP_SQUADS = 3;

/** A squad the tracker last saw on the map longer ago than this many days is shown faint. */
export const STALE_SQUAD_DAYS = 14;
