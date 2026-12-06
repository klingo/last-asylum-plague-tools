/**
 * The maths of the comparison (pure, no DOM, no I/O). It lives in `public/` because the page and the Worker both use it:
 * the page imports it as `./compare.js`, `src/index.js` as `../public/compare.js` (wrangler bundles it).
 *
 * A snapshot (src/snapshot.js) becomes a row of `METRICS`; a row is ranked against the others; a player's heroes are set against
 * my copy of the same hero (by id, in any team). A value that is not there is `null` and never ranks.
 */

/** The columns of the overview, in order. `skillSum` counts the five skill slots of every hero, `gearSum` the levels of every worn piece. */
export const METRICS = ['power', 'skillSum', 'gearSum', 'heroes', 'ravenLv', 'ravenPower', 'ravenGearSum'];

const sum = (values) => values.reduce((a, b) => a + b, 0);

/** The numbers of a snapshot as `{ [metric]: number | null }`; all null for no snapshot, the arena ones null for no team. */
export function metricsOf(snap) {
    if (!snap) return Object.fromEntries(METRICS.map((key) => [key, null]));
    const heroes = snap.teams.flatMap((team) => team.heroes);
    const hasTeams = heroes.length > 0;
    return {
        power: hasTeams ? snap.power : null,
        skillSum: hasTeams ? sum(heroes.flatMap((hero) => hero.skills)) : null,
        gearSum: hasTeams ? sum(heroes.flatMap((hero) => hero.gear.map((piece) => piece.lv))) : null,
        heroes: hasTeams ? heroes.length : null,
        ravenLv: snap.raven ? snap.raven.lv : null,
        ravenPower: snap.raven ? snap.raven.power : null,
        ravenGearSum: snap.raven ? sum(snap.raven.gear.map((piece) => piece.lv)) : null,
    };
}

/** The middle value of a list of numbers (the mean of the two middle ones for an even count), null for none. */
export function median(values) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * My place in every column: `{ [metric]: { mine, rank, of, best, median } }`. `rank` is 1 + the players above me (ties share
 * a place); `of` counts everyone with a value including me; null where I have no value.
 */
export function standing(mine, others) {
    const result = {};
    for (const key of METRICS) {
        const all = [mine[key], ...others.map((row) => row[key])].filter((value) => value !== null);
        const have = mine[key] !== null;
        result[key] = {
            mine: mine[key],
            rank: have ? 1 + all.filter((value) => value > mine[key]).length : null,
            of: all.length,
            best: all.length ? Math.max(...all) : null,
            median: median(all),
        };
    }
    return result;
}

/** The change of every metric from `before` to `now` (both from `metricsOf`); null where either side has none. */
export function changeOf(now, before) {
    return Object.fromEntries(METRICS.map((key) => [key, now[key] === null || before?.[key] === null || before?.[key] === undefined ? null : now[key] - before[key]]));
}

/** The newest day (of a history, newest first) that has a snapshot and is at least `days` game days older than `latest`, or null. */
export function dayAtLeast(history, latest, days) {
    if (!latest) return null;
    const limit = Date.parse(`${latest.day}T00:00:00Z`) - days * 86_400_000;
    return history.find((entry) => entry.snap && Date.parse(`${entry.day}T00:00:00Z`) <= limit) ?? null;
}

/** The daily totals of a history, oldest first: `[{ day, ...metrics }]` for the days with a snapshot (the page's trend line). */
export function series(history) {
    return history
        .filter((entry) => entry.snap)
        .map((entry) => ({ day: entry.day, ...metricsOf(entry.snap) }))
        .reverse();
}

/** What a gear piece is worth for a comparison: the tier first, then the level. */
export const gearScore = (piece) => (piece ? piece.tier * 1000 + piece.lv : null);

/** The heroes of a snapshot's teams as `{ team, hero }` (team index from 0). */
export function heroesOf(snap) {
    return snap ? snap.teams.flatMap((team, index) => team.heroes.map((hero) => ({ team: index, hero }))) : [];
}

/** A hero's numbers as the comparison reads them: `{ lv, star, awaken, power, s1..s5, g1..g4 }` (gear as `gearScore`, null where not worn). */
export function heroFields(hero) {
    const fields = { lv: hero.lv, star: hero.star, awaken: hero.awaken, power: hero.power };
    hero.skills.forEach((level, i) => (fields[`s${i + 1}`] = level));
    for (let slot = 1; slot <= 4; slot++) fields[`g${slot}`] = gearScore(hero.gear.find((piece) => piece.slot === slot));
    return fields;
}

export const HERO_FIELDS = ['lv', 'star', 'awaken', 'power', 's1', 's2', 's3', 's4', 's5', 'g1', 'g2', 'g3', 'g4'];

/** A player's hero set against mine, by id: `[{ hero, mine: hero | null }]` in their teams' order, one list per team. */
export function teamsAgainst(theirSnap, mySnap) {
    const mine = new Map();
    for (const { hero } of heroesOf(mySnap)) if (!mine.has(hero.id) || hero.power > mine.get(hero.id).power) mine.set(hero.id, hero);
    return (theirSnap?.teams ?? []).map((team) => team.heroes.map((hero) => ({ hero, mine: mine.get(hero.id) ?? null })));
}
