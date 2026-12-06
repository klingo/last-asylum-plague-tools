/**
 * The Arena Compare's state and its rules (pure, no I/O: index.js does the KV and the calls).
 *
 * One KV entry, `state`:
 *   { meUid, meName, names, players: { <uid>: player }, refreshedAt, lastAttemptAt }
 * A player is `{ uid, name, tag, avatar_url, sid, addedAt, failed_at, days }`: `days` is the history, newest first, one entry
 * per game day (`{ day: '2026-12-06', at: <seconds of the tracker's read>, snap }`, the snapshot of snapshot.js), at most
 * `HISTORY_DAYS`. A second read on the same game day replaces that day's entry. A failed read adds nothing and sets
 * `failed_at` (ISO) until a read works again, so the last good day stays. `names` are the game's names of the Raven's pieces.
 */

import { gameDay } from './snapshot.js';

/** Players that may be added besides the own one: a run reads two routes per player and must stay under a Worker's 50 subrequests. */
export const MAX_PLAYERS = 20;
/** Days of history kept per player. */
export const HISTORY_DAYS = 30;
/** A manual refresh is refused for this long after the last one (ms): every arena read is a live lookup at the tracker. */
export const REFRESH_COOLDOWN = 10 * 60_000;

export const emptyState = () => ({ meUid: null, meName: null, names: null, players: {}, refreshedAt: null, lastAttemptAt: null });

/** What the page's add field holds: `{ uid }` for digits only, `{ name }` for a name of 2 to 40 characters, else null. */
export function parseQuery(text) {
    const query = String(text ?? '').trim();
    if (/^\d{6,20}$/.test(query)) return { uid: query };
    if (query.length >= 2 && query.length <= 40 && !/[\u0000-\u001f<>]/.test(query)) return { name: query };
    return null;
}

/** The player's record for a profile of the tracker; `prev` is the same player's record before (history and dates stay). */
export function playerFromProfile(profile, prev, now) {
    return {
        uid: String(profile.uid ?? profile.player_id ?? prev?.uid),
        name: profile.nick ?? profile.nick_name ?? prev?.name ?? null,
        tag: profile.union_abbr ?? profile.alliance_abbr ?? prev?.tag ?? null,
        avatar_url: profile.avatar_url ?? prev?.avatar_url ?? null,
        sid: Number.isFinite(profile.sid) ? profile.sid : (prev?.sid ?? null),
        addedAt: prev?.addedAt ?? now.toISOString(),
        failed_at: prev?.failed_at ?? null,
        days: prev?.days ?? [],
    };
}

/** The player with a day's snapshot recorded (replacing the entry of the same game day), the failure mark cleared. */
export function recordDay(player, snap, at, now) {
    const day = gameDay(Number.isFinite(at) ? at : now);
    const days = [{ day, at: Number.isFinite(at) ? at : now.getTime() / 1000, snap }, ...player.days.filter((entry) => entry.day !== day)];
    days.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
    return { ...player, days: days.slice(0, HISTORY_DAYS), failed_at: null };
}

/** The player marked as failed at `now` (ISO), history untouched. */
export const markFailed = (player, now) => ({ ...player, failed_at: now.toISOString() });

/** The newest day that has a snapshot, or null. */
export const latestDay = (player) => player.days.find((entry) => entry.snap) ?? null;

/** Whether no more players besides the own one can be added. */
export function isFull(state) {
    const others = Object.keys(state.players).filter((uid) => uid !== state.meUid);
    return others.length >= MAX_PLAYERS;
}

/** When a manual refresh may be asked again (ISO), or null when it may now. */
export function nextRefreshAllowedAt(lastAttemptAt, now = new Date()) {
    if (!lastAttemptAt) return null;
    const at = new Date(lastAttemptAt).getTime() + REFRESH_COOLDOWN;
    return at > now.getTime() ? new Date(at).toISOString() : null;
}
