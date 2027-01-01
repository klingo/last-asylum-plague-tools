// What the Blazing Furnace page shows, worked out from its state (pure, no DOM): `buildModel(state, now)` turns the state of store.js
// into one object per card. The Iron Ore and Charcoal on hand are counted from the moment they were typed (`state.amountsAt`, never
// later than `now`), so a reload hours later still gives the right dates; a moment that lies before `now` by then is `past` and the
// page says "should be there by now" instead of a negative time. The next upgrade is its own exact calculation (the mines and the Iron
// Ore as they are), the way to level 30 and the Double Exchange come from sim.js.
import { MAX_FURNACE_LEVEL, MAX_MINE_LEVEL, furnaceEta, orePerHour, reducedCost, upgradeOre } from './calc.js';
import { CHARCOAL_WORKSHOP_PER_HOUR, DAILY_EVENT_CHARCOAL, IRON_WORKSHOP_PER_HOUR, MIN_GAIN_MS, analyse, resAt } from './sim.js';

export const STALE_MS = 24 * 3_600_000; // amounts typed longer ago than this are called old
const HOUR_MS = 3_600_000;

/** The next upgrade of the Furnace: `state` is `max` | `enough` | `never` | `ready` | `wait`, the numbers are those of the cost. */
function nextUpgrade(state, perHour, from, now) {
    const base = upgradeOre(state.level);
    if (base === null) return { state: 'max' };
    const need = reducedCost(base, state.reduction);
    const { missing, seconds, readyAt } = furnaceEta({ have: state.ore, need, perHour, now: from });
    const haveNow = state.ore + (perHour * (now - from)) / HOUR_MS;
    const next = { from: state.level, to: state.level + 1, base, need, reduction: state.reduction, missing, have: state.ore, perHour, progress: need === 0 ? 1 : Math.min(1, haveNow / need) };
    if (missing === 0) return { ...next, state: 'enough', surplus: state.ore - need };
    if (seconds === null) return { ...next, state: 'never' };
    return { ...next, state: readyAt <= now ? 'ready' : 'wait', readyAt, left: Math.max(0, readyAt - now), seconds };
}

/** Why an exchange step is made: Iron Ore into Charcoal early (`coal`), Charcoal into Iron Ore later (`ore`) or once the mines are maxed (`oreMaxed`). */
const whyOf = (step, minesMaxedAt) => (step.direction === 'toCoal' ? 'coal' : minesMaxedAt !== null && step.from >= minesMaxedAt ? 'oreMaxed' : 'ore');

/** The Double Exchange card: `state` is `none` (nothing to decide) | `not` | `worth`. */
function exchangeCard({ without, best, steps }, used) {
    if (without.finishedAt === null) return { state: 'none', used };
    if (best.plan === null) return { state: 'not', used, minutes: MIN_GAIN_MS / 60_000 };
    return {
        state: 'worth',
        used,
        saving: without.finishedAt - best.result.finishedAt,
        withAt: best.result.finishedAt,
        withoutAt: without.finishedAt,
        steps: steps.map((step) => ({ ...step, why: whyOf(step, best.result.minesMaxedAt) })),
    };
}

/** The moments worth a line: now, the level that reaches each RES milestone, level 30 and the estimate for the mines, in time order. */
function keyDates(state, rows, chosen, from, now) {
    const entries = [{ kind: 'now', level: state.level, res: resAt(state.level, state), at: from, past: false }];
    rows.forEach((row) => {
        if (row.milestones.length > 0 || row.level === MAX_FURNACE_LEVEL) {
            entries.push({ kind: row.level === MAX_FURNACE_LEVEL ? 'max' : 'milestone', level: row.level, at: row.at, res: row.res, milestones: row.milestones, past: row.at <= now });
        }
    });
    const maxed = state.mines.every((level) => level >= MAX_MINE_LEVEL);
    if (!maxed) entries.push({ kind: 'mines', at: chosen.minesMaxedAt, past: chosen.minesMaxedAt !== null && chosen.minesMaxedAt <= now });
    return entries.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
}

/**
 * `{ from, age, production, income, next, headline, exchange, road }`:
 *  - `from`: the moment the amounts count from, `age`: `{ ms, stale }` since then;
 *  - `production`: Iron Ore per hour (the mines' and, with the Alliance Iron Mine Workshop, its `IRON_WORKSHOP_PER_HOUR`); `income`: Charcoal `{ strongholds, workshop, daily, perHour }` per hour (the strongholds', the Alliance Charcoal Workshop's: 0 without it), a day and in all per hour;
 *  - `next`: the next upgrade (`nextUpgrade`);
 *  - `headline`: `{ state: 'done' | 'never' | 'reached', finishedAt, left, past, resNow, resMax, mines }` (`mines`: `{ state: 'done' |
 *    'at' | 'never', at }`, when all mines are maxed);
 *  - `exchange`: the Double Exchange card (`exchangeCard`), `road`: `{ entries, rows }`, the key dates and every level to come
 *    (`{ level, at, mineTotal, res, milestones, past }`).
 */
export function buildModel(state, now) {
    const from = Math.min(state.amountsAt ?? now, now);
    const oreBonus = state.ironWorkshop ? IRON_WORKSHOP_PER_HOUR : 0; // the Alliance Iron Mine Workshop's Iron Ore per hour
    const perHour = orePerHour(state.mines) + oreBonus;
    const age = { ms: now - from, stale: now - from > STALE_MS };
    const own = state.coalRate + (state.workshop ? CHARCOAL_WORKSHOP_PER_HOUR : 0); // the player's own Charcoal per hour
    const income = { strongholds: state.coalRate, workshop: state.workshop ? CHARCOAL_WORKSHOP_PER_HOUR : 0, daily: DAILY_EVENT_CHARCOAL, perHour: own + DAILY_EVENT_CHARCOAL / 24 };
    const next = nextUpgrade(state, perHour, from, now);
    const resNow = resAt(state.level, state);
    const resMax = resAt(MAX_FURNACE_LEVEL, state);
    const model = { from, age, production: perHour, income, next };
    if (state.level >= MAX_FURNACE_LEVEL) {
        return { ...model, headline: { state: 'done', resNow, resMax }, exchange: { state: 'none', used: state.exchange }, road: { entries: [], rows: [] } };
    }

    const analysis = analyse(
        { mines: state.mines, level: state.level, ore: state.ore, coal: state.coal, coalPerHour: own, oreBonus, reduction: state.reduction, now: from },
        { pass: state.pass, skin: state.skin, exchange: state.exchange },
    );
    const { chosen } = analysis;
    const maxed = state.mines.every((level) => level >= MAX_MINE_LEVEL);
    const mines = maxed ? { state: 'done' } : chosen.minesMaxedAt === null ? { state: 'never' } : { state: 'at', at: chosen.minesMaxedAt };
    const exchange = exchangeCard(analysis, state.exchange);
    if (chosen.finishedAt === null) return { ...model, headline: { state: 'never', resNow, resMax, mines }, exchange, road: { entries: [], rows: [] } };

    const rows = analysis.rows.map((row) => ({ ...row, past: row.at <= now }));
    const headline = { state: 'reached', finishedAt: chosen.finishedAt, left: Math.max(0, chosen.finishedAt - now), past: chosen.finishedAt <= now, resNow, resMax, mines };
    return { ...model, headline, exchange, road: { entries: keyDates(state, rows, chosen, from, now), rows } };
}
