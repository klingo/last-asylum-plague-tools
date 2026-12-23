/** The Blazing Furnace's way to level 30: the tables, the simulation and the Double Exchange plans. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_FURNACE_LEVEL, MAX_MINE_LEVEL, orePerHour } from '../../public/furnace/calc.js';
import { DAILY_EVENT_CHARCOAL, EXCHANGE, FURNACE_RES, HORIZON_DAYS, MIN_GAIN_MS, MINE_CHARCOAL, RES_MILESTONES, analyse, bestExchange, exchangeSteps, milestonesReached, resAt, simulate } from '../../public/furnace/sim.js';

const NOW = Date.UTC(2026, 11, 23);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const EVENT_PER_HOUR = DAILY_EVENT_CHARCOAL / 24;
const base = { mines: [10, 10, 8, 5, 0], level: 12, ore: 100_000, coal: 50_000, bonus: false, coalPerHour: 5_000, reduction: 12.5, now: NOW };
const maxed = Array(5).fill(MAX_MINE_LEVEL);

test('the tables cover every level and add up to the site totals', () => {
    assert.equal(MINE_CHARCOAL.length, MAX_MINE_LEVEL);
    assert.equal(Math.round(MINE_CHARCOAL.reduce((sum, coal) => sum + coal, 0) / 1e5) / 10, 4.6);
    assert.ok(MINE_CHARCOAL.every((coal, i) => i === 0 || coal > MINE_CHARCOAL[i - 1]));
    assert.equal(FURNACE_RES.length, MAX_FURNACE_LEVEL);
    assert.ok(FURNACE_RES.every((res, i) => i === 0 || res > FURNACE_RES[i - 1]));
    assert.deepEqual([FURNACE_RES[0], FURNACE_RES[4], FURNACE_RES[14], FURNACE_RES[19], FURNACE_RES[28], FURNACE_RES[29]], [100, 500, 3_000, 5_000, 9_500, 10_250]);
});

test('the RES of a level, plus the Weekly Era Pass (250) and the Phantom Skin (100)', () => {
    assert.equal(resAt(30), 10_250);
    assert.equal(resAt(30, { pass: true }), 10_500);
    assert.equal(resAt(30, { skin: true }), 10_350);
    assert.equal(resAt(1, { pass: true, skin: true }), 450);
});

test('maxed mines and enough Iron Ore reach level 30 at once, one level after the other', () => {
    const result = simulate({ ...base, mines: maxed, level: 28, ore: 10_000_000, reduction: 0 });
    assert.equal(result.finishedAt, NOW);
    assert.deepEqual(result.reached.map(({ level, hours, mineTotal }) => [level, hours, mineTotal]), [[29, 0, 150], [30, 0, 150]]);
    assert.equal(result.minesMaxedAt, NOW);
    assert.deepEqual(result.exchanges, []);
});

test('a Furnace already at level 30 is done at once with nothing reached', () => {
    const result = simulate({ ...base, level: 30 });
    assert.equal(result.finishedAt, NOW);
    assert.deepEqual(result.reached, []);
});

test('the Charcoal buys the lowest mine first, the lowest number on a tie', () => {
    // 2'100 Charcoal on hand: one level 1 → 2 (1'400) is bought, the 700 left buy nothing (the next mine needs 1'400 too)
    const some = simulate({ ...base, mines: [3, 1, 1, 2, 2], level: 29, ore: 5_000_000, coal: 2_100, coalPerHour: 0, reduction: 0, now: NOW });
    assert.equal(some.reached[0].mineTotal, 9 + 1);
    const more = simulate({ ...base, mines: [3, 1, 1, 2, 2], level: 29, ore: 5_000_000, coal: 2_800, coalPerHour: 0, reduction: 0, now: NOW });
    assert.equal(more.reached[0].mineTotal, 9 + 2); // 1'400 + 1'400: mines 2 and 3 both reach level 2
});

test('the mines get Charcoal from the events alone, and a reduction makes every level cheaper', () => {
    const lone = { ...base, mines: [0, 0, 0, 0, 0], level: 29, ore: 0, coal: 0, coalPerHour: 0, reduction: 0 };
    const plain = simulate(lone);
    const cheaper = simulate({ ...lone, reduction: 50 });
    assert.ok(plain.finishedAt > NOW);
    assert.ok(cheaper.finishedAt < plain.finishedAt);
    assert.ok(plain.finishedAt - NOW < HORIZON_DAYS * DAY);
    assert.equal(EVENT_PER_HOUR, 16_250);
});

test('the Furnace upgrade waits for the Iron Ore: all mines at 29 make 104400 an hour, the Charcoal lifts the first one on the way', () => {
    const result = simulate({ ...base, mines: Array(5).fill(29), level: 29, ore: 0, coal: 0, coalPerHour: 0, reduction: 0 });
    const hours = (result.finishedAt - NOW) / HOUR;
    assert.ok(hours > 4_300_000 / orePerHour(Array(5).fill(30)), 'never faster than five maxed mines');
    assert.ok(hours < 4_300_000 / orePerHour(Array(5).fill(29)), 'faster than the mines as they are: the first one is upgraded on the way (359000 Charcoal, 22 hours)');
});

test('a run that nothing moves (no Charcoal, no mines, no Iron Ore) is not done, with nothing reached', () => {
    const stuck = simulate({ ...base, mines: [0, 0, 0, 0, 0], level: 29, ore: 0, coal: 0, coalPerHour: -EVENT_PER_HOUR, reduction: 0 });
    assert.deepEqual([stuck.finishedAt, stuck.reached, stuck.minesMaxedAt], [null, [], null]);
});

test('the Double Exchange: 25k of one into 50k of the other, at the first moment and then every 47.5 hours', () => {
    const toOre = simulate({ ...base, mines: maxed, level: 20, ore: 0, coal: 1_000_000, coalPerHour: 0, reduction: 0, plan: Array(6).fill('ore') });
    const first = toOre.exchanges[0];
    assert.deepEqual([first.direction, first.amount, first.at], ['toOre', EXCHANGE.give, NOW]);
    assert.equal(toOre.exchanges[1].at - first.at, 47.5 * HOUR);
    assert.ok(toOre.exchanges.every((made) => made.direction === 'toOre' && made.amount <= EXCHANGE.give));
    const toCoal = simulate({ ...base, mines: [0, 0, 0, 0, 0], level: 29, ore: 100_000, coal: 0, coalPerHour: 0, reduction: 0, plan: ['coal', 'coal'] });
    assert.deepEqual(toCoal.exchanges.slice(0, 2).map(({ direction, amount }) => [direction, amount]), [['toCoal', 25_000], ['toCoal', 25_000]]);
    assert.equal(toCoal.exchanges[0].at, NOW);
});

test('a skipped moment makes no exchange, the next one is 47.5 hours later; no plan never exchanges', () => {
    const lone = { ...base, mines: maxed, level: 20, ore: 0, coal: 1_000_000, coalPerHour: 0, reduction: 0 };
    assert.equal(simulate({ ...lone, plan: ['skip', 'ore'] }).exchanges[0].at, NOW + 47.5 * HOUR);
    assert.deepEqual(simulate({ ...lone, plan: ['skip', 'skip'] }).exchanges, []);
    assert.deepEqual(simulate({ ...lone, plan: null }).exchanges, []);
});

test('less than 25k on hand exchanges what there is', () => {
    const result = simulate({ ...base, mines: maxed, level: 29, ore: 1_000, coal: 4_000, coalPerHour: 0, reduction: 0, plan: ['ore'] });
    assert.deepEqual([result.exchanges[0].amount, result.exchanges[0].direction], [4_000, 'toOre']);
});

test('Iron Ore is not turned into Charcoal once every mine is maxed', () => {
    const result = simulate({ ...base, mines: maxed, level: 20, ore: 500_000, coal: 0, coalPerHour: 0, reduction: 0, plan: Array(8).fill('coal') });
    assert.deepEqual(result.exchanges, []);
});

test('with the tail the run goes on after level 30 until all mines are maxed, the Iron Ore left turns into Charcoal', () => {
    const inputs = { ...base, mines: [10, 10, 10, 10, 10], level: 28, ore: 5_000_000, coal: 0, coalPerHour: 0, reduction: 0 };
    const stopped = simulate(inputs);
    assert.equal(stopped.minesMaxedAt, null);
    const tail = simulate({ ...inputs, tail: true });
    assert.equal(tail.finishedAt, stopped.finishedAt, 'the tail changes nothing up to level 30');
    assert.ok(tail.minesMaxedAt > tail.finishedAt);
    const exchanged = simulate({ ...inputs, tail: true, plan: [] });
    assert.ok(exchanged.exchanges.length > 0 && exchanged.exchanges.every((made) => made.direction === 'toCoal' && made.at >= exchanged.finishedAt));
    assert.ok(exchanged.minesMaxedAt < tail.minesMaxedAt, 'the Iron Ore that is no longer needed makes the mines finish sooner');
});

test('the best exchange plan is never later than none, and is none where it does not help', () => {
    const { without, best } = bestExchange(base);
    assert.ok(best.result.finishedAt <= without.finishedAt);
    assert.equal(best.plan === null, without.finishedAt - best.result.finishedAt < MIN_GAIN_MS);
    const flat = { ...base, mines: maxed, level: 29, ore: 4_300_000, coal: 0, coalPerHour: 0, reduction: 0 };
    assert.equal(bestExchange(flat).best.plan, null, 'level 30 at once: nothing to gain');
});

test('maxed mines: Charcoal is worth nothing, so the plan turns it all into Iron Ore', () => {
    const stuck = { ...base, mines: maxed, level: 5, ore: 0, coal: 2_000_000, coalPerHour: 0, reduction: 0 };
    const { without, best } = bestExchange(stuck);
    assert.ok(best.result.finishedAt < without.finishedAt);
    const steps = exchangeSteps(best.result.exchanges);
    assert.deepEqual(steps.map((step) => step.direction), ['toOre']);
    assert.ok(steps[0].count > 1);
});

test('Iron Ore into Charcoal first helps when the mines are the bottleneck, and Charcoal into Iron Ore takes over later', () => {
    const early = { ...base, mines: [10, 10, 10, 10, 10], level: 22, ore: 100_000, coal: 0, coalPerHour: 0, reduction: 0 };
    const { without, best } = bestExchange(early);
    assert.ok(best.result.finishedAt < without.finishedAt);
    const steps = exchangeSteps(best.result.exchanges);
    assert.deepEqual(steps.map((step) => step.direction), ['toCoal', 'toOre']);
    assert.ok(steps[0].to < steps[1].from);
});

test('the search finds the best plan that trying every combination of an 8 moments run finds, within half an hour', () => {
    const inputs = { ...base, mines: [0, 0, 0, 0, 0], level: 26, ore: 0, coal: 0, coalPerHour: 0, reduction: 0 };
    const none = simulate(inputs);
    const slots = Math.ceil((none.finishedAt - NOW) / (47.5 * HOUR)) + 1;
    assert.ok(slots <= 8);
    let optimum = none.finishedAt;
    for (let n = 0; n < 3 ** slots; n++) {
        const plan = Array.from({ length: slots }, (_, i) => ['coal', 'ore', 'skip'][Math.floor(n / 3 ** i) % 3]);
        optimum = Math.min(optimum, simulate({ ...inputs, plan }).finishedAt);
    }
    assert.ok(optimum < none.finishedAt, 'the case is one where an exchange helps');
    const { best } = bestExchange(inputs);
    assert.ok(best.result.finishedAt - optimum <= MIN_GAIN_MS, `${(best.result.finishedAt - optimum) / HOUR} h from the best`);
});

test('exchanges in one direction at consecutive moments are one step, a skipped moment in between starts a new one', () => {
    assert.deepEqual(exchangeSteps([]), []);
    const at = (n) => NOW + n * 47.5 * HOUR;
    assert.deepEqual(
        exchangeSteps([
            { at: at(0), direction: 'toCoal', amount: 1 },
            { at: at(1), direction: 'toCoal', amount: 1 },
            { at: at(2), direction: 'toOre', amount: 1 },
            { at: at(3), direction: 'toOre', amount: 1 },
            { at: at(5), direction: 'toOre', amount: 1 }, // moment 4 skipped: a new step
        ]),
        [
            { direction: 'toCoal', from: at(0), to: at(1), count: 2 },
            { direction: 'toOre', from: at(2), to: at(3), count: 2 },
            { direction: 'toOre', from: at(5), to: at(5), count: 1 },
        ],
    );
});

test('the page view follows the options: the table of the best plan with the exchange on, RES with the pass and the skin', () => {
    const early = { ...base, mines: [10, 10, 10, 10, 10], level: 22, ore: 100_000, coal: 0, coalPerHour: 0, reduction: 0 };
    const plain = analyse(early);
    const withExchange = analyse(early, { exchange: true, pass: true, skin: true });
    assert.deepEqual(plain.rows.map((row) => row.level), Array.from({ length: 8 }, (_, i) => i + 23));
    assert.equal(plain.rows.at(-1).at, plain.without.finishedAt);
    assert.equal(withExchange.rows.at(-1).at, withExchange.best.result.finishedAt);
    assert.ok(withExchange.rows.at(-1).at < plain.rows.at(-1).at);
    assert.deepEqual([plain.rows.at(-1).res, withExchange.rows.at(-1).res, withExchange.resNow], [10_250, 10_600, 6_000 + 350]);
    assert.ok(plain.rows.every((row, i) => i === 0 || (row.at >= plain.rows[i - 1].at && row.mineTotal >= plain.rows[i - 1].mineTotal)));
    assert.ok(plain.steps.length > 0 && plain.chosen.minesMaxedAt > plain.chosen.finishedAt, 'the mines are estimated to be maxed after level 30');
});

test('the RES milestones: a level reaches those whose RES it passes, from Lv.2 to Lv.6 zones', () => {
    assert.deepEqual(RES_MILESTONES.map(({ zone }) => zone), [2, 3, 4, 5, 6]);
    const zones = (res, before) => milestonesReached(res, before).map(({ zone }) => zone);
    assert.deepEqual([[5_749, 5_500], [5_750, 5_500], [6_100, 5_600], [6_100, 5_750]].map(([res, before]) => zones(res, before)), [[], [2], [2], []]);
    assert.deepEqual(zones(10_250, 9_500), [5, 6], 'one level can reach two');
    assert.deepEqual(zones(100, 0), []);
});

test('the table marks the level that first reaches each milestone, with or without the pass and the skin', () => {
    const early = { ...base, mines: [10, 10, 10, 10, 10], level: 22, ore: 100_000, coal: 0, coalPerHour: 0, reduction: 0 };
    const marked = (options) => analyse(early, options).rows.filter((row) => row.milestones.length > 0).map((row) => [row.level, row.res, row.milestones.map(({ zone }) => zone)]);
    assert.deepEqual(marked({}), [[26, 8_000, [3]], [29, 9_500, [4]], [30, 10_250, [5, 6]]]);
    assert.deepEqual(marked({ pass: true }), [[25, 7_750, [3]], [28, 9_250, [4]], [29, 9_750, [5]], [30, 10_500, [6]]]);
    assert.deepEqual(marked({ skin: true }), [[26, 8_100, [3]], [29, 9_600, [4]], [30, 10_350, [5, 6]]]);
    assert.deepEqual(marked({ pass: true, skin: true }), [[25, 7_850, [3]], [28, 9_350, [4]], [29, 9_850, [5]], [30, 10_600, [6]]]);
});
