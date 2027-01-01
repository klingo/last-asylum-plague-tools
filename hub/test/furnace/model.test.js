/** What the Blazing Furnace page shows: the next upgrade, the headline, the Double Exchange card and the key dates. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_MINE_LEVEL, reducedCost, upgradeOre } from '../../public/furnace/calc.js';
import { CHARCOAL_WORKSHOP_PER_HOUR, DAILY_EVENT_CHARCOAL, IRON_WORKSHOP_PER_HOUR } from '../../public/furnace/sim.js';
import { STALE_MS, buildModel } from '../../public/furnace/model.js';

const NOW = Date.UTC(2026, 11, 23, 12);
const HOUR = 3_600_000;
const state = {
    mines: [10, 10, 8, 5, 0],
    reduction: 0,
    level: 12,
    ore: 100_000,
    coal: 50_000,
    coalRate: 5_000,
    workshop: false,
    ironWorkshop: false,
    pass: false,
    skin: false,
    exchange: false,
    amountsAt: NOW,
};
const maxedMines = Array(5).fill(MAX_MINE_LEVEL);

test('next upgrade: the cost, what is missing and when it is there', () => {
    const model = buildModel({ ...state, reduction: 12.5 }, NOW);
    const need = reducedCost(upgradeOre(12), 12.5);
    assert.equal(model.production, 33 * 720);
    assert.equal(model.next.state, 'wait');
    assert.deepEqual([model.next.from, model.next.to, model.next.need, model.next.missing], [12, 13, need, need - 100_000]);
    assert.equal(model.next.readyAt, NOW + Math.ceil(((need - 100_000) / model.production) * 3600) * 1000);
    assert.equal(model.next.left, model.next.readyAt - NOW);
    assert.ok(model.next.progress > 0 && model.next.progress < 1);
});

test('next upgrade: enough Iron Ore, no production, the highest level', () => {
    const enough = buildModel({ ...state, ore: 10_000_000 }, NOW).next;
    assert.equal(enough.state, 'enough');
    assert.equal(enough.surplus, 10_000_000 - upgradeOre(12));
    assert.equal(enough.progress, 1);
    assert.equal(buildModel({ ...state, mines: [0, 0, 0, 0, 0] }, NOW).next.state, 'never');
    assert.equal(buildModel({ ...state, level: 30 }, NOW).next.state, 'max');
});

test('amounts are counted from the moment they were typed: the time passed is not lost, and never negative', () => {
    const later = NOW + 5 * HOUR;
    const fresh = buildModel(state, NOW);
    const old = buildModel(state, later);
    assert.equal(old.next.readyAt, fresh.next.readyAt);
    assert.equal(old.next.left, fresh.next.left - 5 * HOUR);
    assert.ok(old.next.progress > fresh.next.progress);
    assert.equal(old.headline.finishedAt, fresh.headline.finishedAt);

    const forgotten = buildModel(state, NOW + 400 * 24 * HOUR);
    assert.equal(forgotten.next.state, 'ready');
    assert.equal(forgotten.next.left, 0);
    assert.equal(forgotten.headline.past, true);
    assert.equal(forgotten.headline.left, 0);
    assert.ok(forgotten.road.rows.every((row) => row.past));
});

test('amounts typed in the future count from now', () => {
    assert.equal(buildModel({ ...state, amountsAt: NOW + HOUR }, NOW).from, NOW);
});

test('amounts are old after a day', () => {
    assert.equal(buildModel(state, NOW + STALE_MS).age.stale, false);
    assert.equal(buildModel(state, NOW + STALE_MS + 1).age.stale, true);
    assert.equal(buildModel(state, NOW + HOUR).age.ms, HOUR);
});

test('income: the strongholds, the Alliance Charcoal Workshop where there is one, and the 390k a day together', () => {
    const { income } = buildModel(state, NOW);
    assert.deepEqual(income, { strongholds: 5_000, workshop: 0, daily: DAILY_EVENT_CHARCOAL, perHour: 5_000 + DAILY_EVENT_CHARCOAL / 24 });
    const withWorkshop = buildModel({ ...state, workshop: true }, NOW);
    assert.equal(CHARCOAL_WORKSHOP_PER_HOUR, 5_400);
    assert.deepEqual(withWorkshop.income, { strongholds: 5_000, workshop: 5_400, daily: DAILY_EVENT_CHARCOAL, perHour: 5_000 + 5_400 + DAILY_EVENT_CHARCOAL / 24 });
    // more Charcoal buys the mine levels sooner, so level 30 comes no later
    assert.ok(withWorkshop.headline.finishedAt <= buildModel(state, NOW).headline.finishedAt);
});

test('the Alliance Iron Mine Workshop adds 1440 Iron Ore an hour to the mines, in the next upgrade and in the way to level 30', () => {
    assert.equal(IRON_WORKSHOP_PER_HOUR, 1_440);
    const plain = buildModel(state, NOW);
    const withWorkshop = buildModel({ ...state, ironWorkshop: true }, NOW);
    assert.equal(withWorkshop.production, plain.production + 1_440);
    assert.equal(withWorkshop.next.perHour, plain.next.perHour + 1_440);
    assert.ok(withWorkshop.next.readyAt < plain.next.readyAt);
    assert.ok(withWorkshop.headline.finishedAt < plain.headline.finishedAt);
    // it is flat: it makes Iron Ore even where every mine is inactive
    assert.equal(buildModel({ ...state, mines: [0, 0, 0, 0, 0], ironWorkshop: true }, NOW).next.state, 'wait');
});

test('headline: level 30 reached, with the RES now and at 30 (bonuses included)', () => {
    const { headline } = buildModel({ ...state, pass: true, skin: true }, NOW);
    assert.equal(headline.state, 'reached');
    assert.ok(headline.finishedAt > NOW);
    assert.equal(headline.left, headline.finishedAt - NOW);
    assert.equal(headline.past, false);
    assert.deepEqual([headline.resNow, headline.resMax], [2_250 + 350, 10_250 + 350]);
});

test('headline: already at level 30', () => {
    const done = buildModel({ ...state, level: 30, pass: true }, NOW);
    assert.deepEqual(done.headline, { state: 'done', resNow: 10_500, resMax: 10_500 });
    assert.deepEqual(done.road, { entries: [], rows: [] });
    assert.equal(done.exchange.state, 'none');
});

test('headline: without mines and strongholds the events alone still get there (they buy the mines)', () => {
    const bare = buildModel({ ...state, mines: [0, 0, 0, 0, 0], coalRate: 0, coal: 0, ore: 0, level: 1 }, NOW);
    assert.equal(bare.headline.state, 'reached');
    assert.equal(bare.next.state, 'never');
});

test('mines: maxed already, or maxed at a moment', () => {
    assert.equal(buildModel({ ...state, mines: maxedMines }, NOW).headline.mines.state, 'done');
    const at = buildModel(state, NOW).headline.mines;
    assert.equal(at.state, 'at');
    assert.ok(at.at > NOW);
});

test('key dates: now first, one entry per milestone, level 30, in time order', () => {
    const { entries } = buildModel({ ...state, pass: true }, NOW).road;
    assert.equal(entries[0].kind, 'now');
    assert.deepEqual([entries[0].level, entries[0].res], [12, 2_500]);
    const milestones = entries.filter((entry) => entry.kind === 'milestone');
    assert.ok(milestones.length >= 3);
    assert.ok(milestones.every((entry) => entry.milestones.length === 1));
    const zones = entries.flatMap((entry) => (entry.milestones ?? []).map(({ zone }) => zone));
    assert.deepEqual(zones, [2, 3, 4, 5, 6]);
    assert.equal(entries.filter((entry) => entry.kind === 'max').length, 1);
    assert.equal(entries.filter((entry) => entry.kind === 'max')[0].level, 30);
    const times = entries.map((entry) => entry.at ?? Infinity);
    assert.deepEqual(times, [...times].sort((a, b) => a - b));
});

test('key dates: every milestone has a line whichever RES bonuses are on', () => {
    for (const bonuses of [{}, { pass: true }, { skin: true }, { pass: true, skin: true }]) {
        const zones = buildModel({ ...state, ...bonuses }, NOW).road.entries.flatMap((entry) => (entry.milestones ?? []).map(({ zone }) => zone));
        assert.deepEqual(zones, [2, 3, 4, 5, 6], JSON.stringify(bonuses));
    }
});

test('key dates: the mines estimate is a line of its own unless they are maxed', () => {
    assert.equal(buildModel(state, NOW).road.entries.filter((entry) => entry.kind === 'mines').length, 1);
    assert.equal(buildModel({ ...state, mines: maxedMines }, NOW).road.entries.filter((entry) => entry.kind === 'mines').length, 0);
});

test('every level to come is a row, the past ones marked', () => {
    const { rows } = buildModel(state, NOW + 10 * 24 * HOUR).road;
    assert.equal(rows.length, 18);
    assert.deepEqual(rows.map((row) => row.level), Array.from({ length: 18 }, (_, i) => 13 + i));
    assert.ok(rows[0].past);
    assert.ok(rows.some((row) => !row.past));
});

test('Double Exchange: not worth it when the Furnace is nearly done', () => {
    const fast = buildModel({ ...state, mines: maxedMines, level: 29, ore: 5_000_000 }, NOW);
    assert.equal(fast.exchange.state, 'not');
    assert.equal(fast.exchange.minutes, 30);
});

test('Double Exchange: a worthwhile plan has steps with a reason and the saving', () => {
    const { exchange, headline } = buildModel(state, NOW);
    assert.equal(exchange.state, 'worth');
    assert.ok(exchange.saving >= 30 * 60_000);
    assert.equal(exchange.withAt, exchange.withoutAt - exchange.saving);
    assert.equal(exchange.used, false);
    assert.equal(headline.finishedAt, exchange.withoutAt, 'switched off, the dates are those without');
    assert.deepEqual(exchange.steps.map((step) => [step.direction, step.why]), [['toCoal', 'coal'], ['toOre', 'ore']]);
    assert.ok(exchange.steps.every((step) => step.count >= 1 && step.to >= step.from));
});

test('Double Exchange: switched on, the dates follow the plan', () => {
    const off = buildModel(state, NOW);
    const on = buildModel({ ...state, exchange: true }, NOW);
    assert.equal(on.exchange.used, true);
    assert.equal(on.headline.finishedAt, off.exchange.withAt);
    assert.ok(on.headline.finishedAt < off.headline.finishedAt);
    assert.equal(on.exchange.saving, off.exchange.saving);
});
