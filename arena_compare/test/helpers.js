/** Test fixtures: an arena answer shaped like the tracker website's (fields: tracker_api/openapi.json), small inline data. */

/** One hero as the arena route lists it: skill levels `[slot, level]` and gear `[id, level]`. */
export function arenaHero(id, { seat = 1, lv = 150, star = 50, q = 5, awaken = 0, power = 3_000_000, skills = [20, 20, 20, 20], gear = [30, 30, 30, 30], tier = 5 } = {}) {
    return {
        seat,
        id,
        lv,
        star,
        q,
        awaken,
        power,
        cap: 400,
        skills: [...skills.map((level, i) => [i + 1, level]), [5, 1]],
        gear: gear.map((level, i) => [100000 + tier * 100 + i + 1, level]),
    };
}

/** An arena answer: `teams` is a list of lists of heroes. */
export function arenaAnswer({ uid = 1, teams = [[arenaHero(10007)]], fetchedAt = 1_796_584_000, raven = {}, names = true } = {}) {
    return {
        ok: true,
        status: 'ok',
        fetched_at: fetchedAt,
        arena: {
            arena_id: 4001,
            player_id: uid,
            teams: teams.map((heroes) => ({ power: heroes.reduce((a, h) => a + h.power, 0), hero_power: 1000, troops: 2000, heroes })),
            power: teams.flat().reduce((a, h) => a + h.power, 0),
            raven: {
                level_id: 239,
                lv: 100,
                stars: 4,
                power: 5_000_000,
                skill_power: 900_000,
                skill_pct: 1500.5,
                skin: 6003,
                skin_url: '/static/raven/skin_6003.png',
                skill_icon: '/static/raven/skill.png',
                gear: [0, 1, 2, 3, 4, 5].map((slot) => ({ slot, lv: 8, q: 6, exp_pct: 10 * slot, icon: 'x', frame: 'y' })),
                sets: [0, 1].map((slot) => ({ slot, lv: 8, q: 6, icon: 'x', frame: 'y' })),
                ...raven,
            },
            multi: true,
        },
        names: names ? { gear0: 'Heart of Wisdom', gear1: 'Feather', gear2: 'Beak', gear3: 'Tail', gear4: 'Claw', gear5: 'Eye', set0: 'Mask', set1: 'Cloak' } : {},
    };
}

/** A profile row as the website's player route and the search give it. */
export const profileOf = (uid, nick, { sid = 127, tag = 'EXMP' } = {}) => ({
    uid,
    player_id: uid,
    nick,
    nick_name: nick,
    sid,
    kid: sid,
    union_abbr: tag,
    alliance_abbr: tag,
    avatar_url: `https://phs-image.globallap.com/V1_ASTC6_${uid}_1.jpg`,
});
