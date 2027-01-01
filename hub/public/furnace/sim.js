// The Blazing Furnace's way to level 30 (pure, no DOM): Charcoal buys mine levels, the mines make Iron Ore, Iron Ore buys Furnace
// levels, and the Double Exchange skill may turn one resource into the other. `simulate` plays it through hour by hour with
// continuous resources and instant upgrades (the build times are ignored: the player is assumed to speed them up); `bestExchange`
// searches the exchange plan that reaches level 30 first; `analyse` is what the page shows. The costs of an upgrade come from
// calc.js (`upgradeOre`, `reducedCost`), the mine production from `orePerHour`.
//
// The rules the simulation follows:
//  - the Charcoal buys the LOWEST mine's next level (the lowest number on a tie): all mines cost the same per level, so this is the
//    cheapest +720 Iron Ore per hour, and it keeps the game's "levels 16 to 30 need another mine at 15 / 16" rule;
//  - the Iron Ore buys the Furnace's next level whenever it is there; it comes from the mines and, with the Alliance Iron Mine
//    Workshop, a flat `IRON_WORKSHOP_PER_HOUR` on top (the same whatever the mines' levels);
//  - Charcoal comes from the player's own production (the strongholds' and, with the Alliance Charcoal Workshop, its `CHARCOAL_WORKSHOP_PER_HOUR`) and, on top, the Alliance Duel and Survival Battle (`DAILY_EVENT_CHARCOAL` a
//    day, spread evenly over the 24 hours);
//  - the Double Exchange can be used the moment it is available (the first one now, then every 47.5 hours), up to 25'000 of what is
//    on hand. A plan says what to do with each of those moments: `'coal'` (Iron Ore into Charcoal), `'ore'` (Charcoal into Iron Ore)
//    or `'skip'` (not this time; a later moment is the next chance, as using it later is the player's choice too). Once the Furnace is
//    done only Charcoal matters, so the exchanges after that (`tail`) turn the Iron Ore that is left into Charcoal.
import { MAX_FURNACE_LEVEL, MAX_MINE_LEVEL, orePerHour, reducedCost, upgradeOre } from './calc.js';

/**
 * The Charcoal a mine's upgrade to a level costs, before any reduction: `MINE_CHARCOAL[level - 1]` (level 1 first, 30 in all; the same
 * for all five mines). From lastasylum.gg's Iron Mine Workshop page, whose numbers are rounded (three significant figures from
 * 100K on): replace them with the game's exact values once those are known. They add up to the 4.6M the site gives for the whole way.
 */
export const MINE_CHARCOAL = [
    700, 1_400, 2_800, 5_600, 11_200, 16_800, 25_200, 37_800, 56_700, 85_100, 93_600, 103_000, 113_000, 125_000, 137_000, 151_000, 166_000, 182_000,
    201_000, 221_000, 232_000, 243_000, 255_000, 268_000, 282_000, 296_000, 310_000, 326_000, 342_000, 359_000,
];

/** The RES the Blazing Furnace gives at a level: `FURNACE_RES[level - 1]` (lastasylum.gg's Blazing Furnace page). */
export const FURNACE_RES = [
    100, 200, 300, 400, 500, 750, 1_000, 1_250, 1_500, 1_750, 2_000, 2_250, 2_500, 2_750, 3_000, 3_400, 3_800, 4_200, 4_600, 5_000, 5_500, 6_000,
    6_500, 7_000, 7_500, 8_000, 8_500, 9_000, 9_500, 10_250,
];

/** The RES targets that unlock the zones of a level: the first Furnace level whose RES is at or above a target unlocks them. */
export const RES_MILESTONES = [
    { from: 5_750, zone: 2 },
    { from: 7_750, zone: 3 },
    { from: 9_250, zone: 4 },
    { from: 9_750, zone: 5 },
    { from: 10_250, zone: 6 },
];

/** The milestones a RES value reaches coming from `before` (those whose RES lies above `before` and at most `res`), lowest first. */
export const milestonesReached = (res, before) => RES_MILESTONES.filter(({ from }) => from > before && from <= res);

export const ERA_PASS_RES = 250; // RES the Weekly Era Pass adds
export const PHANTOM_SKIN_RES = 100; // RES the Phantom Skin adds
export const DAILY_EVENT_CHARCOAL = 390_000; // Charcoal a day from the Alliance Duel and the Survival Battle together
export const CHARCOAL_WORKSHOP_PER_HOUR = 5_400; // Charcoal an hour the Alliance Charcoal Workshop adds to the player's own production, when they have it
export const IRON_WORKSHOP_PER_HOUR = 1_440; // Iron Ore an hour the Alliance Iron Mine Workshop adds on top of the mines, when the player has it
/** The Double Exchange: `give` of one resource become `get` of the other (up to `give`), every `cooldownHours` (the game's 47.5 h). */
export const EXCHANGE = { give: 25_000, get: 50_000, cooldownHours: 47.5 };
export const HORIZON_DAYS = 365; // a simulation that is not done by then says so
export const MIN_GAIN_MS = 30 * 60_000; // an exchange plan that saves less than this is "not worth it"

const MAX_SLOTS = 60; // the exchange moments a search looks at (about 120 days)
const MAX_SWEEPS = 8; // the rounds of the search that tries each moment's three choices once more
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const EPSILON = 1e-6; // float noise when a resource meets a price
const CHOICES = ['coal', 'ore', 'skip'];

/** The RES of the Furnace at a level, with the Weekly Era Pass and the Phantom Skin when the player has them. */
export const resAt = (level, { pass = false, skin = false } = {}) => FURNACE_RES[level - 1] + (pass ? ERA_PASS_RES : 0) + (skin ? PHANTOM_SKIN_RES : 0);

const sum = (numbers) => numbers.reduce((total, n) => total + n, 0);

/**
 * Plays the way to level 30 through. `mines` are the five mine levels, `level` the Furnace's, `ore` and `coal` what is on hand,
 * `coalPerHour` the player's own Charcoal production, `oreBonus` the Iron Ore per hour on top of the mines' (the Alliance Iron Mine
 * Workshop's, 0 without it), `reduction` the cost reduction in percent, `now` the start in ms since the
 * epoch, `plan` what to do at each exchange moment (`null`: never exchange; else an array of `'coal'` / `'ore'` / `'skip'`, a moment
 * beyond its end is a `'skip'`). With `tail` the run goes on after level 30 until all mines are maxed (for the estimate of that).
 * Returns `{ finishedAt, reached, minesMaxedAt, exchanges }`: `finishedAt` is the moment level 30 is reached (`null` when it is not
 * within `HORIZON_DAYS`), `reached` one `{ level, at, hours, mineTotal }` per Furnace level gained (`hours` since `now`, `mineTotal`
 * the mines' levels added up), `minesMaxedAt` the moment all five mines are at 30 (`null` if they were not when the run ended),
 * `exchanges` the exchanges made as `{ at, direction: 'toCoal' | 'toOre', amount }`.
 */
export function simulate({ mines, level, ore, coal, coalPerHour, oreBonus = 0, reduction = 0, now, plan = null, tail = false }) {
    const levels = [...mines];
    const coalRate = coalPerHour + DAILY_EVENT_CHARCOAL / 24;
    const horizon = HORIZON_DAYS * 24;
    const at = (hours) => now + Math.round(hours * HOUR_MS);
    const reached = [];
    const exchanges = [];
    const minesMaxed = () => Math.min(...levels) >= MAX_MINE_LEVEL;
    const mineCost = () => reducedCost(MINE_CHARCOAL[Math.min(...levels)], reduction);
    const furnaceCost = () => reducedCost(upgradeOre(furnace), reduction);
    let furnace = level;
    let finishedAt = null;
    let hours = 0;
    let due = 0; // when the next exchange is available, in hours
    let slot = 0; // the exchange moments so far
    let minesMaxedAt = minesMaxed() ? at(0) : null;

    const spend = () => {
        for (;;) {
            if (!minesMaxed() && coal >= mineCost() - EPSILON) {
                coal = Math.max(0, coal - mineCost());
                levels[levels.indexOf(Math.min(...levels))]++;
                if (minesMaxed()) minesMaxedAt = at(hours);
            } else if (furnace < MAX_FURNACE_LEVEL && ore >= furnaceCost() - EPSILON) {
                ore = Math.max(0, ore - furnaceCost());
                furnace++;
                reached.push({ level: furnace, at: at(hours), hours, mineTotal: sum(levels) });
            } else {
                return;
            }
        }
    };

    const exchange = () => {
        const choice = finishedAt !== null ? 'coal' : (plan[slot] ?? 'skip'); // the Furnace is done: only Charcoal still matters
        slot++;
        if (choice === 'skip' || (choice === 'coal' && minesMaxed())) return;
        const intoCoal = choice === 'coal';
        const amount = Math.min(EXCHANGE.give, intoCoal ? ore : coal);
        if (amount <= 0) return;
        const gained = amount * (EXCHANGE.get / EXCHANGE.give);
        if (intoCoal) {
            ore -= amount;
            coal += gained;
        } else {
            coal -= amount;
            ore += gained;
        }
        exchanges.push({ at: at(hours), direction: intoCoal ? 'toCoal' : 'toOre', amount });
    };

    for (;;) {
        spend();
        if (furnace >= MAX_FURNACE_LEVEL && finishedAt === null) finishedAt = at(hours);
        if (finishedAt !== null && (!tail || minesMaxed())) break;
        if (plan !== null && hours >= due - EPSILON) {
            exchange();
            due += EXCHANGE.cooldownHours;
            continue;
        }
        const oreRate = orePerHour(levels) + oreBonus;
        let step = plan !== null ? due - hours : Infinity; // to the next thing that happens: an exchange, or a resource meeting a price
        if (!minesMaxed() && coalRate > 0) step = Math.min(step, (mineCost() - coal) / coalRate);
        if (furnace < MAX_FURNACE_LEVEL && oreRate > 0) step = Math.min(step, (furnaceCost() - ore) / oreRate);
        if (hours + step > horizon) break;
        hours += step;
        coal += coalRate * step;
        ore += oreRate * step;
    }
    return { finishedAt, reached, minesMaxedAt, exchanges };
}

/**
 * The exchanges of a result as steps of the plan: ones in the same direction at consecutive moments (no skipped moment in between) are one `{ direction, from, to, count }`.
 */
export function exchangeSteps(exchanges) {
    const steps = [];
    for (const { at, direction } of exchanges) {
        const last = steps[steps.length - 1];
        const gapMs = last ? at - last.to : 0;
        if (last && last.direction === direction && gapMs <= EXCHANGE.cooldownHours * HOUR_MS * 1.5) {
            last.to = at;
            last.count++;
        } else {
            steps.push({ direction, from: at, to: at, count: 1 });
        }
    }
    return steps;
}

/**
 * Searches the exchange plan that reaches level 30 first: from the plans "Iron Ore into Charcoal for the first n moments, then
 * Charcoal into Iron Ore (or nothing)" it improves one moment's choice (Iron Ore into Charcoal, Charcoal into Iron Ore, skip) at a
 * time while that reaches level 30 sooner, then drops every exchange that does not matter. A plan counts only when it saves at least
 * `MIN_GAIN_MS`. Returns `{ without, best }`, `best` being `{ plan, result }` (`plan: null` where no exchange is worth it).
 * `inputs` are `simulate`'s, without `plan` and `tail`. This is a search, not a proof: the choices are made at the fixed exchange
 * moments (the first now, then every 47.5 hours), not at any time in between.
 */
export function bestExchange(inputs) {
    const without = simulate({ ...inputs, plan: null });
    const none = { without, best: { plan: null, result: without } };
    if (without.finishedAt === null) return none;
    const slots = Math.min(MAX_SLOTS, Math.ceil((without.finishedAt - inputs.now) / (EXCHANGE.cooldownHours * HOUR_MS)) + 1);
    let best = none.best;
    const consider = (plan) => {
        const result = simulate({ ...inputs, plan });
        if (result.finishedAt === null || result.finishedAt >= best.result.finishedAt - MINUTE_MS) return false;
        best = { plan, result };
        return true;
    };

    for (let lead = 0; lead <= slots; lead++) {
        for (const rest of ['ore', 'skip']) consider([...Array(lead).fill('coal'), ...Array(slots - lead).fill(rest)]);
    }
    let current = best.plan ?? Array(slots).fill('skip');
    for (let sweep = 0; sweep < MAX_SWEEPS; sweep++) {
        let changed = false;
        for (let i = 0; i < slots; i++) {
            for (const choice of CHOICES) {
                if (current[i] === choice) continue;
                if (consider(current.map((was, j) => (j === i ? choice : was)))) {
                    current = best.plan;
                    changed = true;
                }
            }
        }
        if (!changed) break;
    }
    if (best.plan === null || without.finishedAt - best.result.finishedAt < MIN_GAIN_MS) return none;

    const target = best.result.finishedAt + MINUTE_MS; // drop the exchanges that don't matter: the plan keeps only what pays
    for (let i = 0; i < slots; i++) {
        if (best.plan[i] === 'skip') continue;
        const plan = best.plan.map((was, j) => (j === i ? 'skip' : was));
        const result = simulate({ ...inputs, plan });
        if (result.finishedAt !== null && result.finishedAt <= target) best = { plan, result };
    }
    return { without, best };
}

/**
 * Everything the page shows: the run without exchange and the best plan (`bestExchange`), the one the table follows (`chosen`: the
 * best plan when `exchange` is on, else the one without, run on until all mines are maxed) and its `rows`, one per Furnace level to
 * come: `{ level, at, mineTotal, res, milestones }` (`milestones`: the `RES_MILESTONES` this level reaches first, usually none or one); `steps` are the best plan's exchanges (`exchangeSteps`). `pass` and `skin` add their RES.
 */
export function analyse(inputs, { pass = false, skin = false, exchange = false } = {}) {
    const { without, best } = bestExchange(inputs);
    const chosen = simulate({ ...inputs, plan: exchange ? best.plan : null, tail: true });
    const resNow = resAt(inputs.level, { pass, skin });
    let before = resNow;
    const rows = chosen.reached.map(({ level, at, mineTotal }) => {
        const res = resAt(level, { pass, skin });
        const row = { level, at, mineTotal, res, milestones: milestonesReached(res, before) };
        before = res;
        return row;
    });
    return { without, best, steps: exchangeSteps(best.result.exchanges), chosen, rows, resNow };
}
