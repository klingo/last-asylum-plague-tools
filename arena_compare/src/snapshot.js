/**
 * What a day's arena answer is kept as (pure, no I/O). The tracker's `GET /api/players/{uid}/arena` is big (hero and gear
 * ids, icons, texts); a snapshot keeps only what the page compares, so a player's 30 days stay small:
 *
 *   { power, teams: [{ power, heroPower, troops, heroes: [{ id, seat, lv, star, q, awaken, power, skills, gear }] }],
 *     raven: { lv, stars, power, skillPower, skillPct, skin, gear: [{ slot, lv, q, exp }], sets: [{ slot, lv, q }] } | null }
 *
 * `skills` are the five skill levels in slot order (a slot the answer lacks is 0); `gear` is `[{ slot, tier, lv }]` of the
 * pieces the hero wears (a piece's id is `1 0 <rarity> <slot>`, read from the game's own EquipmentBase table: 100503 = a UR
 * piece, slot 3 = Gauntlets; `tier` here is that rarity digit, 2 R, 3 SR, 4 SSR, 5 UR; slots 1 to 4 are Sword, Armor, Gauntlets, Boots). `stars` of a hero are in fifths as the tracker gives them (50 = 10 stars). A player with no arena
 * team set has `teams: []`.
 */

export const SKILL_SLOTS = 5;
export const GEAR_SLOTS = 4;

const num = (value) => (Number.isFinite(value) ? value : 0);

/** The slot and quality tier a gear piece's id says (`100503`: slot 3, tier 5), or null for an id of another shape. */
export function gearInfo(id) {
    if (!Number.isInteger(id) || id < 100000 || id > 999999) return null;
    return { slot: id % 100, tier: Math.floor(id / 100) % 10 };
}

function heroOf(hero) {
    const skills = Array.from({ length: SKILL_SLOTS }, (_, i) => num((hero.skills ?? []).find((s) => s[0] === i + 1)?.[1]));
    const gear = (hero.gear ?? []).flatMap(([id, lv]) => {
        const info = gearInfo(id);
        return info ? [{ slot: info.slot, tier: info.tier, lv: num(lv) }] : [];
    });
    return { id: hero.id, seat: num(hero.seat), lv: num(hero.lv), star: num(hero.star), q: num(hero.q), awaken: num(hero.awaken), power: num(hero.power), skills, gear };
}

function ravenOf(raven) {
    if (!raven || typeof raven !== 'object') return null;
    return {
        lv: num(raven.lv),
        stars: num(raven.stars),
        power: num(raven.power),
        skillPower: num(raven.skill_power),
        skillPct: num(raven.skill_pct),
        skin: num(raven.skin),
        gear: (raven.gear ?? []).map((g) => ({ slot: num(g.slot), lv: num(g.lv), q: num(g.q), exp: num(g.exp_pct) })),
        sets: (raven.sets ?? []).map((s) => ({ slot: num(s.slot), lv: num(s.lv), q: num(s.q) })),
    };
}

/** The snapshot of an arena answer, or null where it isn't one (an error body, no `arena`). */
export function snapshotFromArena(body) {
    const arena = body?.arena;
    if (!body?.ok || !arena || typeof arena !== 'object' || !Array.isArray(arena.teams)) return null;
    return {
        power: num(arena.power),
        teams: arena.teams.map((team) => ({
            power: num(team.power),
            heroPower: num(team.hero_power),
            troops: num(team.troops),
            heroes: (team.heroes ?? []).map(heroOf),
        })),
        raven: ravenOf(arena.raven),
    };
}

/** The game's English names of the Raven's pieces and sets, from the answer's `names` (`gear0` to `gear5`, `set0`, `set1`). */
export function ravenNames(body) {
    const names = body?.names;
    if (!names || typeof names !== 'object') return null;
    const list = (prefix, count) => Array.from({ length: count }, (_, i) => (typeof names[`${prefix}${i}`] === 'string' ? names[`${prefix}${i}`] : null));
    return { gear: list('gear', 6), sets: list('set', 2) };
}

/** The game day (it starts at the 02:00 UTC reset) of a moment in seconds or a Date, as `YYYY-MM-DD`. */
export function gameDay(moment) {
    const ms = moment instanceof Date ? moment.getTime() : moment * 1000;
    return new Date(ms - 2 * 3600_000).toISOString().slice(0, 10);
}
