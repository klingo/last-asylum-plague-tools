/**
 * What a squad snapshot keeps of the tracker's answers (pure, no I/O: job.js takes it and `players.js` merges it into the
 * players' files).
 *
 *   { date, fetched_at, server, alliance, failed: [{ uid, name, status }],
 *     members: [{ uid, name, rank, vip, level, avatar_url, skin_id, troop_tier, squads }] }
 *
 * Besides the squads a member carries what the player file remembers once: `vip`, `level`, `avatar_url`, `skin_id` (the
 * castle skin, whose picture stands for the sanctuary) and `troop_tier`, the highest troop tier (1 to 10) of their
 * squads. A profile that could not be read has no `vip` and no `troop_tier` (null) and takes `level` and `avatar_url`
 * from the roster, which lists them too.
 *
 * Every member of the roster is in `members`, so a member whose profile could not be read still counts as present that
 * day: their `squads` is `null` (unknown, as against `[]`: the tracker knows none) and they are listed in `failed`.
 * A squad keeps what the tracker says: `slot`, `power`, `soldier_load` (the most soldiers it can lead: the current
 * number, `soldiers`, goes up and down with every fight and isn't kept), `troop_tier` (the highest tier, 1 to 10, of its
 * troops: the soldiers' icon depends on it), `seen_at` (when the tracker last saw it on the map, as a Unix time) and its
 * `heroes`; the troops aren't kept but for their highest tier. The player's own total power isn't kept either: nothing
 * uses it.
 */

/** A squad as stored: the tracker's `squad` is the slot. Null for an entry without a might. */
export function normalizeSquad(squad) {
    if (!Number.isFinite(squad?.power) || !Number.isFinite(squad?.squad)) return null;
    return {
        slot: squad.squad,
        power: squad.power,
        soldier_load: squad.soldier_load ?? null,
        troop_tier: highestTroopTier([squad]),
        seen_at: squad.seen_at ?? null,
        heroes: (squad.heroes ?? []).map(({ id, lv, star, q, awaken, honor, ue, tier }) => ({ id, lv, star, q, awaken, honor, ue, tier })),
    };
}

/** The highest troop tier among the troops of a profile's squads (raw, as the tracker sends them); null when none. */
export function highestTroopTier(squads) {
    const tiers = (Array.isArray(squads) ? squads : [])
        .flatMap((squad) => (squad?.troops ?? []).map((troop) => troop?.tier))
        .filter(Number.isFinite);
    return tiers.length ? Math.max(...tiers) : null;
}

const numberOrNull = (value) => (Number.isFinite(value) ? value : null);

/** The squads of a profile, slot order; `[]` for a profile without any. */
export function normalizeSquads(squads) {
    return (Array.isArray(squads) ? squads : [])
        .map(normalizeSquad)
        .filter(Boolean)
        .sort((a, b) => a.slot - b.slot);
}

/** A member as the roster lists them, before their profile is read. */
export function memberFromRoster(entry) {
    const uid = Number(entry.uid);
    return {
        uid,
        name: entry.nick_name ?? entry.name ?? String(uid),
        rank: entry.rank_label ?? null,
        vip: null,
        level: numberOrNull(entry.level ?? entry.lv),
        avatar_url: entry.avatar_url ?? null,
        skin_id: null,
        troop_tier: null,
        squads: null,
    };
}

/** The member with what their profile says. */
export function withProfile(member, body) {
    return {
        ...member,
        name: body.nick ?? body.nick_name ?? member.name,
        vip: numberOrNull(body.vip),
        level: numberOrNull(body.level ?? body.lv) ?? member.level,
        avatar_url: body.avatar_url ?? member.avatar_url,
        skin_id: numberOrNull(body.skin_id),
        troop_tier: highestTroopTier(body.squads),
        squads: normalizeSquads(body.squads),
    };
}
