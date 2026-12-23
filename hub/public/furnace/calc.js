// The Blazing Furnace's next-upgrade arithmetic (pure, no DOM): the Iron Ore per hour of the player's mines, the Iron Ore the Blazing Furnace's
// next upgrade needs (less the player's resource cost reduction) and when it will be there.

export const MAX_FURNACE_LEVEL = 30; // the Blazing Furnace's level runs from 1 to this
/**
 * The Iron Ore the upgrade from a level to the next needs, before any reduction: `UPGRADE_ORE[level - 1]` (level 1 to 2 first, 29 in
 * all; the highest level has no upgrade). From lastasylum.gg's Blazing Furnace table, whose numbers are rounded (three significant
 * figures up to level 18, two from level 19 on): replace them with the game's exact values once those are known. They add up to the
 * 31.3M the site gives for the whole way.
 */
export const UPGRADE_ORE = [
    11_200, 22_400, 44_800, 89_600, 125_000, 163_000, 196_000, 235_000, 282_000, 338_000, 406_000, 487_000, 584_000, 701_000, 771_000, 848_000, 933_000,
    1_000_000, 1_100_000, 1_200_000, 1_400_000, 1_500_000, 1_700_000, 1_800_000, 2_200_000, 2_500_000, 2_900_000, 3_500_000, 4_300_000,
];

/** The Iron Ore the Furnace upgrade from `level` needs before any reduction, `null` where there is none (the highest level). */
export const upgradeOre = (level) => UPGRADE_ORE[level - 1] ?? null;

/**
 * A cost reduction typed by a person, in percent: a number from 0 to 99.9 with at most one decimal (point or comma), with or
 * without a `%`; nothing typed is 0. `null` for anything else.
 */
export function parsePercent(text) {
    const typed = String(text).trim().replace(/\s*%$/, '');
    if (typed === '') return 0;
    return /^\d{1,2}(?:[.,]\d)?$/.test(typed) ? Number(typed.replace(',', '.')) : null;
}

/** A reduction moved up or down (`direction` 1 or −1) by half a percent, kept within 0 to 99.9. */
export const stepPercent = (percent, direction) => Math.min(99.9, Math.max(0, Math.round(percent * 10 + direction * 5) / 10));

/** The cost after the reduction (percent, one decimal at most), rounded up so that the page never promises an upgrade too early. */
export const reducedCost = (base, percent) => Math.ceil((base * (1000 - Math.round(percent * 10))) / 1000);

/** The Furnace level as the page keeps it in localStorage (the number as text): 1 to `MAX_FURNACE_LEVEL`, else 1. */
export function parseFurnaceLevel(text) {
    const level = Number(text);
    return Number.isInteger(level) && level >= 1 && level <= MAX_FURNACE_LEVEL ? level : 1;
}

export const MINE_COUNT = 5; // the Iron Ore mines a player can have
export const MAX_MINE_LEVEL = 30; // a mine's level runs from 0 (inactive) to this
export const ORE_PER_MINE_LEVEL = 720; // Iron Ore per hour that every level of a mine gives

export const BONUS_ORE_PER_HOUR = 1_400; // an extra production some players have, of a source not known yet: the page lets them switch it on

/** The Iron Ore per hour of the mines, given as their levels, plus the extra production when `bonus` is on. */
export const orePerHour = (levels, bonus = false) => levels.reduce((sum, level) => sum + level * ORE_PER_MINE_LEVEL, bonus ? BONUS_ORE_PER_HOUR : 0);

/**
 * The mine levels as the page keeps them in localStorage (a JSON array): `MINE_COUNT` whole numbers from 0 to `MAX_MINE_LEVEL`.
 * All inactive (zeros) for text that is not that (nothing saved, damaged, another shape).
 */
export function parseMines(text) {
    let levels;
    try {
        levels = JSON.parse(text);
    } catch {
        levels = null;
    }
    const valid = Array.isArray(levels) && levels.length === MINE_COUNT && levels.every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_MINE_LEVEL);
    return valid ? levels : Array(MINE_COUNT).fill(0);
}

/**
 * An amount typed by a person, a whole number of at least 0. Either a number with a `k` or `m` after it (thousands, millions; a
 * point or comma is then the decimal point: `82.5k` is 82'500, `1,2m` 1'200'000), or digits that may carry apostrophe, space, comma
 * or point thousands (`20'000`, `20 000`, `20,000`, `20.000`). `null` for anything else.
 */
export function parseAmount(text) {
    const typed = String(text).trim().toLowerCase();
    const short = typed.match(/^(\d+(?:[.,]\d+)?)\s*([km])$/);
    if (short) return Math.round(Number(short[1].replace(',', '.')) * (short[2] === 'k' ? 1e3 : 1e6));
    const digits = typed.replace(/['\s,.\u2019]/g, '');
    return /^\d+$/.test(digits) ? Number(digits) : null;
}

/**
 * What is missing, how long the production takes to bring it and when that is. `now` and `readyAt` are milliseconds since the
 * epoch; `seconds` is rounded up, and `null` (with `readyAt` null) where something is missing and nothing is produced.
 */
export function furnaceEta({ have, need, perHour, now }) {
    const missing = Math.max(0, need - have);
    if (missing === 0) return { missing, seconds: 0, readyAt: now };
    if (!(perHour > 0)) return { missing, seconds: null, readyAt: null };
    const seconds = Math.ceil((missing / perHour) * 3600);
    return { missing, seconds, readyAt: now + seconds * 1000 };
}

/**
 * The inputs and the moment of the last calculation as the page keeps them in localStorage: `{ have, need, base, reduction, level,
 * perHour, at }`: the amounts whole numbers of at least 0 (`base` the upgrade's cost before the reduction, `need` after it), the
 * `reduction` a percentage from 0 to 99.9, the Furnace `level` one that has an upgrade, and `at` the moment (ms since the epoch) the
 * result was counted from. `null` for text that is not that (nothing saved, damaged, another shape), so the page starts empty.
 */
export function parseSaved(text) {
    let saved;
    try {
        saved = JSON.parse(text);
    } catch {
        return null;
    }
    if (saved === null || typeof saved !== 'object') return null;
    const { have, need, base, reduction, level, perHour, at } = saved;
    const amount = (n) => Number.isSafeInteger(n) && n >= 0;
    const valid =
        amount(have) && amount(need) && amount(base) && amount(perHour) && Number.isFinite(at) &&
        Number.isFinite(reduction) && reduction >= 0 && reduction < 100 && Number.isInteger(level) && upgradeOre(level) !== null;
    return valid ? { have, need, base, reduction, level, perHour, at } : null;
}
