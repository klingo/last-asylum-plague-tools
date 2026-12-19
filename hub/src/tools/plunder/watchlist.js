/**
 * The pure logic of the Plunder Watch (no I/O): what a target's entry keeps of a tracker profile, the distance on the
 * square map, the sort order and the checks of what the page sends.
 *
 * An entry is what the page shows: `uid`, `nick`, `abbr` (alliance tag), `kid` (kingdom), `x`, `y`, `power`, `vip`,
 * `level`, `avatar_url`, `icon_id` (the tracker's default head, a picture of its own when there is no avatar link), `shielding`, `map_updated_at` (the tracker's scan, epoch seconds), `refreshed_at` (our last
 * successful read, ISO), `failed_at` (a failed read since, ISO or null), `moved` (where the player was before their
 * last change of place: `{ x, y, kid, at }`, `at` = when we saw the change), `alliance_joined_at` (ISO: set when a read
 * finds a player who had no alliance before in one, kept while they stay in one, null again once they have none; a
 * player first seen in an alliance isn't marked: the page flags a set one, as such a player is not to be plundered) and `ratio` (the Grain / Herb / Timber share
 * the user typed in when adding the player, three whole percentages adding up to 100; null when they typed none). The
 * tracker knows nothing of a player's resources, so it is only ever the user's, set once and never changed.
 */

/** Targets the list may hold: a refresh reads them all in one run. */
export const MAX_TARGETS = 50;
/** The requests a free Worker may send in one run: a refresh of a full list reads the own base in a run of its own. */
export const RUN_REQUESTS = 50;
/** A manual refresh is refused for this long after the last one (milliseconds). */
export const REFRESH_COOLDOWN = 5 * 60_000;

const RESOURCES = ['grain', 'herb', 'timber'];

const number = (value) => (Number.isFinite(value) ? value : null);

/** The entry for a profile; `prev` is the same player's entry before (it keeps the ratio and the last move). */
export function entryFromProfile(profile, prev, now) {
    const x = number(profile.x) ?? prev?.x ?? null;
    const y = number(profile.y) ?? prev?.y ?? null;
    const kid = number(profile.sid ?? profile.kid) ?? prev?.kid ?? null;
    const placed = prev && prev.x !== null && prev.y !== null;
    const changed = placed && x !== null && y !== null && (x !== prev.x || y !== prev.y || kid !== prev.kid);
    // a profile without any alliance field says nothing (an empty tag is a player without an alliance): the last tag stands
    const abbr = profile.union_abbr ?? profile.alliance_abbr ?? prev?.abbr ?? null;
    const joined = !abbr ? null : prev && !prev.abbr ? now.toISOString() : (prev?.alliance_joined_at ?? null);
    return {
        uid: String(profile.uid ?? profile.player_id),
        nick: profile.nick ?? profile.nick_name ?? prev?.nick ?? null,
        abbr,
        kid,
        x,
        y,
        power: number(profile.power) ?? prev?.power ?? null,
        vip: number(profile.vip) ?? prev?.vip ?? null,
        level: number(profile.level ?? profile.lv) ?? prev?.level ?? null,
        avatar_url: profile.avatar_url ?? prev?.avatar_url ?? null,
        icon_id: number(profile.icon_id) ?? prev?.icon_id ?? null,
        shielding: number(profile.shielding) ?? prev?.shielding ?? null,
        map_updated_at: number(profile.map_updated_at) ?? prev?.map_updated_at ?? null,
        refreshed_at: now.toISOString(),
        failed_at: null,
        alliance_joined_at: joined,
        moved: changed ? { x: prev.x, y: prev.y, kid: prev.kid, at: now.toISOString() } : (prev?.moved ?? null),
        ratio: prev?.ratio ?? null,
    };
}

/** The straight-line distance on the square map; null when a place is unknown or the two are in different kingdoms. */
export function distance(a, b) {
    if (!a || !b || a.x === null || a.y === null || b.x === null || b.y === null) return null;
    if (a.kid !== null && b.kid !== null && a.kid !== b.kid) return null;
    return Math.hypot(a.x - b.x, a.y - b.y);
}

/** The targets (an object by uid, or a list) with their `distance` from `me`, nearest first; those without one last, by name. */
export function sortTargets(targets, me) {
    const list = Object.values(targets).map((target) => ({ ...target, distance: distance(target, me) }));
    const name = (target) => String(target.nick ?? target.uid);
    return list.sort((a, b) => {
        if (a.distance !== null && b.distance !== null) return a.distance - b.distance || name(a).localeCompare(name(b));
        if (a.distance !== null) return -1;
        if (b.distance !== null) return 1;
        return name(a).localeCompare(name(b));
    });
}

/** What the add form's text is: a player id (nine digits or more) or a name; null for nothing. */
export function parseQuery(text) {
    const query = String(text ?? '').trim();
    if (!query) return null;
    return /^\d{9,}$/.test(query) ? { uid: query } : { name: query };
}

/**
 * The share of three absolute amounts (what the player holds of each resource) as whole percentages adding up to 100
 * (largest remainder, the first resource on a tie); null when an amount isn't a number of 0 or more, or all are 0.
 * Only this share is kept, never the amounts.
 */
export function ratioFromAmounts(amounts) {
    if (!amounts || typeof amounts !== 'object') return null;
    const values = RESOURCES.map((key) => amounts[key]);
    if (!values.every((v) => Number.isFinite(v) && v >= 0)) return null;
    const total = values.reduce((a, b) => a + b, 0);
    if (total <= 0) return null;
    const exact = values.map((v) => (v * 100) / total);
    const shares = exact.map((e) => Math.floor(e + 1e-9));
    const byRemainder = exact.map((e, i) => i).sort((a, b) => exact[b] - shares[b] - (exact[a] - shares[a]) || a - b);
    for (let left = 100 - shares.reduce((a, b) => a + b, 0), i = 0; left > 0; left--, i++) shares[byRemainder[i]] += 1;
    return { grain: shares[0], herb: shares[1], timber: shares[2] };
}

/** When a manual refresh is allowed again (ISO), or null while none has run. */
export function nextRefreshAllowedAt(lastAttemptAt) {
    return lastAttemptAt ? new Date(new Date(lastAttemptAt).getTime() + REFRESH_COOLDOWN).toISOString() : null;
}
