import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TILES } from '../../public/territory/grid.js';
import { MAX_STEPS, addStep, withDate, candidates, chain, dayEnd, emptyState, evaluate, foundation, implement, ownersOf, paint, removeLastStep, setStep, tally, toggle, validState } from '../../public/territory/plan.js';

// The east edge of the map (X across, Y up), kinds and levels as the grid has them:
//   Y 412   C5:662  S4:737  C3:812  S2:887  C1:962
//   Y 337   S5:662  C4:737  S3:812  C2:887  S1:962   <- the start of SoIM, 962:337
//   Y 262   C4:662  S4:737  C3:812  S2:887  C1:962
//   Y 187   S3:662  C3:737  S3:812  C2:887  S1:962
//   Y 112   C2:662  S2:737  C2:812  S2:887  C1:962
// the alliances by their tracker id
const ME = 16_805_095; // SoIM
const FLOK = 16_806_461;
const NSK = 16_805_816;
const VCS = 16_807_618;
/** Who holds what: the ids SoIM holds, and others `{ id: alliance id }`, as the map has them from the hand-made owners. */
const held = (ids, others = {}) => ownersOf([], { ...Object.fromEntries(ids.map((id) => [id, ME])), ...others });
const plan = (take = [], release = []) => ({ take, release });
const run = (take, release, owners) => evaluate(plan(take, release), owners, ME);
/** `ok` or the reason, per action in the order of the plan (takes first). */
const outcome = (result) => result.actions.map((action) => (action.ok ? 'ok' : action.reason));
const START = ['962:337'];

test('the tally counts cities and strongholds per alliance, most territories first (then most Fire Crystals per hour, then most Charcoal per hour, then tag)', () => {
    const owners = held(['962:337', '887:337', '962:412'], { '887:412': NSK, '812:337': NSK, '812:262': FLOK, '812:187': FLOK }); // SOIM S1 C2 C1, NSK S2 S3, FLOK C3 S3
    assert.deepEqual(tally(owners), [
        { aid: ME, tag: 'SOIM', city: 2, stronghold: 1, total: 3, charcoal: 2736, crystals: 850 }, // S1 + C2 + C1
        { aid: FLOK, tag: 'FLOK', city: 1, stronghold: 1, total: 2, charcoal: 3024, crystals: 570 }, // ties NSK on 2, but gives more Fire Crystals (its Charcoal is lower, which doesn't matter)
        { aid: NSK, tag: 'NSK', city: 0, stronghold: 2, total: 2, charcoal: 5904, crystals: 230 },
    ]);
    assert.deepEqual(tally({}), []);
});

test('the tally breaks a tie in the total by Fire Crystals per hour, then Charcoal per hour, then tag', () => {
    // two strongholds each, taken from the tiles' own income: whatever differs decides
    const strongholds = TILES.filter((tile) => tile.kind === 'stronghold').sort((a, b) => a.income.crystals - b.income.crystals || a.income.charcoal - b.income.charcoal);
    const [low, mid, high] = [strongholds[0], strongholds[Math.floor(strongholds.length / 2)], strongholds.at(-1)];
    const one = (tile, aid) => ({ [tile.id]: aid });
    const ranked = (...pairs) => tally(ownersOf([], Object.assign({}, ...pairs.map(([tile, aid]) => one(tile, aid))))).map((row) => row.aid);
    assert.ok(high.income.crystals > low.income.crystals);
    assert.deepEqual(ranked([low, NSK], [high, FLOK]), [FLOK, NSK], 'more Fire Crystals first, whatever the tag');
    assert.deepEqual(ranked([high, NSK], [low, FLOK]), [NSK, FLOK]);
    // the same Fire Crystals from different tiles: a stronghold of 100 and a city of 450 give what a stronghold of 150 and a city of 400 give, but the second pair gives more Charcoal
    const find = (kind, crystals) => TILES.find((tile) => tile.kind === kind && tile.income.crystals === crystals);
    const [poor, rich] = [[find('stronghold', 100), find('city', 450)], [find('stronghold', 150), find('city', 400)]];
    assert.equal(poor[0].income.crystals + poor[1].income.crystals, rich[0].income.crystals + rich[1].income.crystals);
    assert.deepEqual(ranked([poor[0], FLOK], [poor[1], FLOK], [rich[0], NSK], [rich[1], NSK]), [NSK, FLOK], 'equal Fire Crystals: more Charcoal first, whatever the tag');
    assert.deepEqual(ranked([poor[0], NSK], [poor[1], NSK], [rich[0], FLOK], [rich[1], FLOK]), [FLOK, NSK]);
});

test('a protected territory can only be taken in a step whose day ends after its protection: the game day, ending at 02:00 UTC of the next date', () => {
    const owners = held(START);
    assert.equal(dayEnd('2026-12-28'), Date.UTC(2026, 11, 29, 2));
    assert.equal(dayEnd('2026-12-31'), Date.UTC(2027, 0, 1, 2)); // over a month's end
    const at = (iso) => Date.parse(iso);
    const takes = (date, ends, id = '887:262') => outcome(evaluate({ ...plan([id]), ...(date ? { date } : {}) }, owners, ME, ends === undefined ? {} : { [id]: ends }));
    assert.deepEqual(takes('2026-12-28', at('2026-12-29T01:59:00Z')), ['ok']); // over before that day's end
    assert.deepEqual(takes('2026-12-28', at('2026-12-29T02:00:00Z')), ['ok']); // exactly at its end
    assert.deepEqual(takes('2026-12-28', at('2026-12-29T02:00:01Z')), ['protected']);
    assert.deepEqual(takes('2026-12-30', at('2026-12-29T02:00:01Z')), ['ok']); // a later day
    assert.deepEqual(takes(undefined, at('2027-01-30T00:00:00Z')), ['ok']); // no day: nothing to compare with
    assert.deepEqual(takes('2026-12-28', undefined), ['ok']); // not protected
    // a refused take counts for nothing: it doesn't use up the daily limit, nor serve a later take as its neighbour
    const result = evaluate({ ...plan(['887:262', '812:337']), date: '2026-12-28' }, owners, ME, { '887:262': at('2027-01-01T00:00:00Z') });
    assert.deepEqual(outcome(result), ['protected', 'not_adjacent']);
    assert.deepEqual(result.taken, { city: 0, stronghold: 0 });
    // it is not offered as a candidate, and a click on it is refused
    const shield = { '887:262': at('2027-01-01T00:00:00Z') };
    assert.ok(candidates(plan(), owners, ME).includes('887:262'));
    assert.ok(!candidates({ ...plan(), date: '2026-12-28' }, owners, ME, shield).includes('887:262'));
    assert.deepEqual(toggle({ ...plan(), date: '2026-12-28' }, owners, ME, '887:262', shield), { refused: 'protected' });
    assert.deepEqual(toggle({ ...plan(), date: '2027-01-02' }, owners, ME, '887:262', shield), { step: { take: ['887:262'], release: [], date: '2027-01-02' } });
});

test('in a chain each step is checked against its own day, and a tile an earlier step gave up has no protection of interest', () => {
    const owners = held(['962:337', '887:412']);
    const shield = { '887:262': Date.parse('2026-12-30T12:00:00Z'), '887:412': Date.parse('2027-02-01T00:00:00Z') };
    const steps = [{ ...plan(['887:262']), date: '2026-12-29' }, { ...plan(['812:337']), date: '2026-12-31' }, { ...plan(['887:262']), date: '2026-12-31' }];
    const links = chain(owners, steps, ME, shield);
    assert.deepEqual(links.map((link) => outcome(link.evaluation)), [['protected'], ['ok'], ['ok']]); // step 1: still protected on the 29th; step 3, on the 31st: over
    assert.deepEqual(Object.keys(links[0].protection).sort(), ['887:262', '887:412']);
    // 887:412 is protected for months and ours; step 1 gives it up, step 2 takes it back: the old protection no longer counts
    const back = chain(owners, [{ ...plan([], ['887:412']), date: '2026-12-29' }, { ...plan(['887:412']), date: '2026-12-30' }], ME, shield);
    assert.deepEqual(back.map((link) => outcome(link.evaluation)), [['ok'], ['ok']]);
    assert.deepEqual(Object.keys(back[1].protection), ['887:262']);
    // "Implemented" makes true only what the rules allow
    const done = implement({ version: 1, owners: {}, steps: [{ ...plan(['887:262']), date: '2026-12-29' }, plan()] }, owners, ME, shield);
    assert.deepEqual(done.owners, {});
});

test('a take must touch a tile we hold, diagonals included', () => {
    const owners = held(START);
    const result = run(['887:262', '962:412'], [], owners); // diagonal and straight above
    assert.deepEqual(outcome(result), ['ok', 'ok']);
    assert.deepEqual(result.actions.map((action) => action.via), ['962:337', '962:337']);
    assert.deepEqual(outcome(run(['812:337'], [], owners)), ['not_adjacent']); // two steps away
    assert.deepEqual(outcome(run(['887:262'], [], held([]))), ['not_adjacent']); // we hold nothing
});

test('a take may rest on an earlier take of the plan (a chain), never on a later one', () => {
    const owners = held(START);
    const chain = run(['887:262', '812:337'], [], owners);
    assert.deepEqual(outcome(chain), ['ok', 'ok']);
    assert.equal(chain.actions[1].via, '887:262');
    assert.deepEqual(outcome(run(['812:337', '887:262'], [], owners)), ['not_adjacent', 'ok']);
});

test('at most 2 strongholds and 3 cities are taken per day: the next one is refused and counts for nothing', () => {
    const owners = held(START);
    const strongholds = run(['887:262', '887:412', '812:337'], [], owners); // S2 S2 S3, all touching
    assert.deepEqual(outcome(strongholds), ['ok', 'ok', 'daily_limit']);
    assert.deepEqual(strongholds.taken, { city: 0, stronghold: 2 });
    const cities = run(['962:262', '962:412', '887:337', '887:187'], [], owners); // C1 C1 C2 C2
    assert.deepEqual(outcome(cities), ['ok', 'ok', 'ok', 'daily_limit']);
    assert.deepEqual(cities.taken, { city: 3, stronghold: 0 });
    const mixed = run(['962:262', '887:262', '962:412', '887:412', '887:337'], [], owners); // the two kinds have a cap of their own
    assert.deepEqual(outcome(mixed), ['ok', 'ok', 'ok', 'ok', 'ok']);
    assert.deepEqual(mixed.taken, { city: 3, stronghold: 2 });
});

test('at 4 strongholds held a take of a stronghold is refused until one is released, and 6 cities hold the same for cities', () => {
    const four = held(['962:337', '887:262', '887:412', '962:187']);
    assert.deepEqual(outcome(run(['812:337'], [], four)), ['held_limit']);
    const released = run(['812:337'], ['962:187'], four);
    assert.deepEqual(outcome(released), ['ok', 'ok']);
    assert.equal(released.actions[1].releaseFirst, '962:187');
    assert.deepEqual([released.held, released.after], [{ city: 0, stronghold: 4 }, { city: 0, stronghold: 4 }]);
    assert.deepEqual(outcome(run(['812:337'], ['962:337', '887:412'], four)), ['ok', 'ok', 'ok']); // the first release of the kind is the one that is used
    assert.equal(run(['812:337'], ['962:337', '887:412'], four).actions[1].releaseFirst, '962:337');
    // a release of the other kind makes no room
    const cities = held(['962:337', '887:262', '887:412', '962:187', '962:262', '962:412', '962:112', '887:337', '887:187', '812:262']);
    assert.deepEqual(outcome(run(['812:412'], [], cities)), ['held_limit']); // 6 cities held (C1 C1 C1 C2 C2 C3)
    assert.deepEqual(outcome(run(['812:412'], ['962:187'], cities)), ['held_limit', 'ok']);
    assert.equal(run(['812:412'], ['962:112'], cities).actions[1].releaseFirst, '962:112');
});

test('the actions come in the order to carry them out: a take at the limit follows the release that makes room for it', () => {
    const four = held(['962:337', '887:262', '887:412', '962:187']);
    const result = run(['812:337', '812:187'], ['962:337', '962:187'], four); // 4 of 4 strongholds: take 2, release 2
    assert.deepEqual(
        result.actions.map((action) => `${action.type}:${action.id}`),
        ['release:962:337', 'take:812:337', 'release:962:187', 'take:812:187'],
    );
    assert.deepEqual(outcome(result), ['ok', 'ok', 'ok', 'ok']);
    assert.deepEqual([result.actions[1].releaseFirst, result.actions[3].releaseFirst], ['962:337', '962:187']);
    // a release nothing waits for stays behind the takes, in its own order
    const below = run(['887:112'], ['962:187'], held(['962:337', '887:262', '962:187']));
    assert.deepEqual(below.actions.map((action) => action.type), ['take', 'release']);
});

test('a tile marked for release counts as a neighbour only below the limit; at the limit it is released first and no longer counts', () => {
    // 887:112 (S2) touches only 962:187 of what we hold
    const three = held(['962:337', '887:262', '962:187']);
    assert.deepEqual(outcome(run(['887:112'], ['962:187'], three)), ['ok', 'ok']); // 3 strongholds: below the limit, the neighbour still counts
    assert.equal(run(['887:112'], ['962:187'], three).actions[0].via, '962:187');
    const four = held(['962:337', '887:262', '887:412', '962:187']);
    assert.deepEqual(outcome(run(['887:112'], ['962:187'], four)), ['not_adjacent', 'ok']); // at 4 the release comes first: nothing touches it any more
    assert.deepEqual(outcome(run(['887:112'], ['962:187', '887:262'], four)), ['not_adjacent', 'ok', 'ok']);
});

test('a refused take changes nothing: the release it would have needed stays pending for the next one', () => {
    const four = held(['962:337', '887:262', '887:412', '962:187']);
    const result = run(['887:112', '812:337'], ['962:187'], four); // the first is refused (not adjacent after the release), the second then uses the release
    assert.deepEqual(outcome(result), ['not_adjacent', 'ok', 'ok']);
    assert.equal(result.actions[2].releaseFirst, '962:187');
});

test('a mark the map has overtaken is nothing to do and counts for nothing', () => {
    const owners = held(['962:337', '887:262']);
    const result = run(['887:262', '887:412'], ['962:187'], owners);
    assert.deepEqual(outcome(result), ['already_held', 'ok', 'not_held']);
    assert.deepEqual(result.taken, { city: 0, stronghold: 1 }); // 887:262 is not a take of the day
    assert.deepEqual([result.held, result.after], [{ city: 0, stronghold: 2 }, { city: 0, stronghold: 3 }]);
});

test('taking a tile another alliance holds is allowed: it only has to touch ours', () => {
    const owners = held(START, { '887:262': FLOK });
    assert.deepEqual(outcome(run(['887:262'], [], owners)), ['ok']);
});

test('the counts: held now, held once the whole plan is done, and taken', () => {
    const owners = held(['962:337', '962:262', '962:412']);
    const result = run(['887:262', '887:337'], ['962:412'], owners);
    assert.deepEqual([result.held, result.after, result.taken], [{ city: 2, stronghold: 1 }, { city: 2, stronghold: 2 }, { city: 1, stronghold: 1 }]);
});

test('a click marks a tile to take, or one of ours to release, or removes its mark; a refused click says why and changes nothing', () => {
    const owners = held(START);
    let state = plan();
    const click = (id) => {
        const result = toggle(state, owners, ME, id);
        if (result.step) state = result.step;
        return result;
    };
    click('887:262');
    assert.deepEqual(state.take, ['887:262']);
    click('962:337');
    assert.deepEqual([state.take, state.release], [['887:262'], ['962:337']]);
    assert.deepEqual(click('887:262').step.take, []); // unmarked
    assert.deepEqual(click('812:187').refused, 'not_adjacent');
    assert.deepEqual(click('500:500').refused, 'royal');
    assert.deepEqual(state.take, []);
    click('887:262');
    click('887:412');
    assert.equal(click('812:337').refused, 'daily_limit'); // the third stronghold of the day
});

test('the tiles a new take is valid on: neighbours of ours and of the takes before, never ours or the marked ones', () => {
    const owners = held(START);
    const none = candidates(plan(), owners, ME);
    assert.ok(none.includes('887:262') && none.includes('962:412'));
    assert.ok(!none.includes('812:337') && !none.includes('962:337'));
    const after = candidates(plan(['887:262']), owners, ME);
    assert.ok(after.includes('812:337') && !after.includes('887:262'));
});

test("the tracker's rows are the owners of the tiles they list; any other tile has its hand-made owner", () => {
    const hand = { '887:262': FLOK, '962:337': ME, '812:337': NSK };
    const owners = ownersOf([{ id: '887:262', tag: 'VCS', allianceId: VCS }, { id: '812:337', tag: '', allianceId: null }], hand);
    assert.deepEqual(owners['887:262'], { aid: VCS, tag: 'VCS', source: 'api' }); // the tracker wins
    assert.equal(owners['812:337'], undefined); // the tracker lists it as nobody's
    assert.deepEqual(owners['962:337'], { aid: ME, tag: 'SOIM', source: 'hand' }); // the listed alliance's tag
    assert.deepEqual(ownersOf([{ id: '887:262', tag: 'WLV', allianceId: 16_806_738 }, { id: '962:337', tag: 'SOIM', allianceId: null }], {}), { '887:262': { aid: 16_806_738, tag: 'WLV', source: 'api' }, '962:337': { aid: null, tag: 'SOIM', source: 'api' } }); // a row without an id has none
    assert.deepEqual(ownersOf(null, null), {});
    // a hand-made owner wears the tag the tracker gives its alliance now, so a rename shows at once; the list is the fallback
    const renamed = ownersOf([{ id: '887:262', tag: 'NEWTAG', allianceId: FLOK }], { '962:337': FLOK, '812:337': 16_806_738 });
    assert.deepEqual([renamed['962:337'].tag, renamed['812:337'].tag], ['NEWTAG', 'WINK']);
});

test('the state is checked before it is kept: tiles that can be taken, alliance ids, no tile twice in a step, 1 to ${MAX_STEPS} steps', () => {
    const good = { version: 3, owners: { '962:337': ME }, steps: [{ take: ['887:262'], release: ['962:187'] }, { take: ['887:262'], release: [] }] };
    assert.deepEqual(validState(good), { version: 3, owners: { '962:337': ME }, steps: good.steps }); // a tile may come up in several steps
    const step = good.steps[0];
    const bad = [
        null,
        { ...good, version: -1 },
        { ...good, version: 1.5 },
        { ...good, owners: [] },
        { ...good, owners: { '500:500': ME } }, // the Royal City
        { ...good, owners: { '1:1': ME } },
        { ...good, owners: { '962:337': 'SOIM' } }, // a tag is no id (owners are alliance ids)
        { ...good, owners: { '962:337': 0 } },
        { ...good, owners: { '962:337': -5 } },
        { ...good, owners: { '962:337': 1.5 } },
        { ...good, steps: [] },
        { ...good, steps: Array.from({ length: MAX_STEPS + 1 }, () => step) },
        { ...good, steps: [null] },
        { ...good, steps: [{ ...step, take: ['500:500'] }] },
        { ...good, steps: [{ ...step, take: ['887:262', '887:262'] }] },
        { ...good, steps: [{ take: ['887:262'], release: ['887:262'] }] },
        { ...good, steps: [{ ...step, take: Array.from({ length: 31 }, () => '887:262') }] },
        { ...good, steps: [{ ...step, release: 'x' }] },
    ];
    for (const doc of bad) assert.equal(validState(doc), null, JSON.stringify(doc));
    assert.equal(validState({ ...good, steps: Array.from({ length: MAX_STEPS }, () => step) }).steps.length, MAX_STEPS);
});

test('a step may have a day it is planned for: a real calendar day, kept with the step, moved along by "Implemented"', () => {
    const doc = { version: 1, owners: {}, steps: [{ take: ['887:262'], release: [], date: '2026-12-28' }, { take: [], release: [] }, { take: [], release: [], date: null }] };
    const kept = validState(doc);
    assert.deepEqual(kept.steps.map((step) => step.date), ['2026-12-28', undefined, undefined]); // no day: no field
    for (const date of ['2026-02-30', '28.12.2026', '2026-12-28T10:00', 20261228, '']) assert.equal(validState({ ...doc, steps: [{ ...doc.steps[0], date }] }), null, String(date));
    assert.deepEqual(withDate(plan(['887:262']), '2026-12-29'), { take: ['887:262'], release: [], date: '2026-12-29' });
    assert.deepEqual(withDate({ ...plan(), date: '2026-12-29' }, ''), plan());
    const moved = implement({ ...kept, steps: [{ take: [], release: [], date: '2026-12-28' }, { take: [], release: [], date: '2026-12-30' }] }, held(START), ME);
    assert.deepEqual(moved.steps, [{ take: [], release: [], date: '2026-12-30' }]);
});

test('a document saved before the steps ({ take, release }) is step 1 of three', () => {
    const old = { version: 2, owners: {}, take: ['887:262'], release: ['962:187'] };
    assert.deepEqual(validState(old), { version: 2, owners: {}, steps: [{ take: ['887:262'], release: ['962:187'] }, plan(), plan()] });
    assert.equal(validState({ version: 2, owners: {}, take: ['500:500'], release: [] }), null);
    assert.equal(emptyState().steps.length, 3);
});

test('each step rests on the steps before it: the owners at its start are the owners with the earlier steps done, refused actions left out', () => {
    const owners = held(START);
    const steps = [plan(['887:262', '812:337'], []), plan(['812:187'], ['962:337']), plan(['962:187'], [])];
    const links = chain(owners, steps, ME);
    assert.deepEqual(links.map((link) => outcome(link.evaluation)), [['ok', 'ok'], ['ok', 'ok'], ['ok']]); // step 2 rests on 887:262 (taken in step 1)
    assert.equal(links[0].owners['887:262'], undefined);
    assert.deepEqual(links[1].owners['887:262'], { aid: ME, tag: 'SOIM', source: 'step', step: 0 });
    assert.deepEqual(links[1].owners['962:337'], { aid: ME, tag: 'SOIM', source: 'hand' });
    assert.equal(links[2].owners['962:337'], undefined); // released in step 2
    assert.deepEqual(foundation(owners, steps, 2, ME), links[2].owners);
    // a step the rules refuse changes nothing for the next one: 812:187 needs 887:262 or a neighbour of it
    const broken = chain(owners, [plan(['812:187'], []), plan(['887:112'], [])], ME);
    assert.deepEqual(outcome(broken[0].evaluation), ['not_adjacent']);
    assert.equal(broken[1].owners['812:187'], undefined);
    // the daily limit is per step: three strongholds in a day are too many, one in each of three steps are fine
    assert.deepEqual(outcome(run(['887:262', '887:412', '812:337'], [], owners)), ['ok', 'ok', 'daily_limit']);
    assert.deepEqual(chain(owners, [plan(['887:262']), plan(['887:412']), plan(['812:337'])], ME).map((link) => outcome(link.evaluation)), [['ok'], ['ok'], ['ok']]);
});

test('changing an earlier step keeps the later ones: what it no longer allows turns invalid there, and valid again once it is allowed again', () => {
    const owners = held(START);
    const steps = [plan(['887:262']), plan(['812:337']), plan(['812:187'])]; // 812:337 and 812:187 both touch 887:262, which step 1 takes
    const outcomes = (list) => chain(owners, list, ME).map((link) => outcome(link.evaluation));
    assert.deepEqual(outcomes(steps), [['ok'], ['ok'], ['ok']]);
    const changed = setStep({ ...emptyState(), steps }, 0, plan()).steps; // step 1 no longer takes 887:262
    assert.equal(changed.length, 3);
    assert.deepEqual(changed.slice(1), steps.slice(1)); // the later steps are untouched
    assert.deepEqual(outcomes(changed), [[], ['not_adjacent'], ['not_adjacent']]); // both lost the neighbour they rested on
    assert.deepEqual(outcomes(steps), [['ok'], ['ok'], ['ok']]); // and they work again with step 1 as it was
});

test('the tiles an earlier step gives up are listed for the steps after it, until somebody takes them again', () => {
    const owners = held(['962:337', '887:412']);
    const links = chain(owners, [plan([], ['887:412']), plan([], []), plan(['887:412'], []), plan([], [])], ME);
    assert.deepEqual(links.map((link) => link.released), [{}, { '887:412': 0 }, { '887:412': 0 }, {}]);
    assert.deepEqual(chain(owners, [plan(['812:187'], ['887:412']), plan()], ME)[1].released, { '887:412': 0 }); // a refused take changes nothing
});

test('"Implemented": step 1 goes into the hand-made owners and the other steps move down, one step less (a lone step leaves an empty one)', () => {
    const owners = held(START);
    const state = { version: 4, owners: { '962:337': ME, '812:187': FLOK }, steps: [plan(['887:262'], ['962:337']), plan(['812:337'], []), plan(['812:187'], [])] };
    const done = implement(state, owners, ME);
    assert.deepEqual(done.owners, { '887:262': ME, '812:187': FLOK }); // the take is ours, the release is gone, the rest untouched
    assert.deepEqual(done.steps, [plan(['812:337'], []), plan(['812:187'], [])]);
    assert.equal(done.version, 4);
    // the new step 1 starts where the old step 2 started
    assert.deepEqual(outcome(evaluate(done.steps[0], ownersOf([], done.owners), ME)), ['ok']);
    // a refused action of step 1 is not made true
    const refused = implement({ ...state, steps: [plan(['812:187'], []), plan()] }, owners, ME);
    assert.deepEqual(refused.owners, state.owners);
    assert.deepEqual(implement({ ...state, steps: [plan(['887:262'])] }, owners, ME).steps, [plan()]);
});

test('steps are added up to the limit, only the last one is removed, and changing a step keeps the others', () => {
    let state = emptyState();
    state = addStep(state);
    assert.equal(state.steps.length, 4);
    for (let i = 0; i < 20; i += 1) state = addStep(state);
    assert.equal(state.steps.length, MAX_STEPS);
    let few = { ...emptyState(), steps: [plan(['887:262']), plan(['812:337']), plan(['812:187'])] };
    assert.deepEqual(removeLastStep(few).steps, [plan(['887:262']), plan(['812:337'])]);
    assert.equal(removeLastStep({ ...few, steps: [plan()] }).steps.length, 1);
    few = setStep(few, 0, plan(['962:412']));
    assert.deepEqual(few.steps.map((step) => step.take), [['962:412'], ['812:337'], ['812:187']]);
});

test('giving a tile to an alliance by hand, or to nobody', () => {
    let state = paint(emptyState(), '887:262', FLOK);
    assert.deepEqual(state.owners, { '887:262': FLOK });
    state = paint(state, '887:262', NSK);
    assert.deepEqual(state.owners, { '887:262': NSK });
    assert.deepEqual(paint(state, '887:262', 0).owners, {});
});

test('an alliance is its id: a renamed alliance is one row of the tally and holds what it held, and a row without an id is told apart by its tag', () => {
    const owners = ownersOf(
        [
            { id: '962:337', tag: 'WINK', allianceId: 16_806_738 },
            { id: '887:262', tag: 'WINK', allianceId: 16_806_738 },
            { id: '812:337', tag: 'XYZ', allianceId: null },
        ],
        { '962:412': 16_806_738 }, // set by hand while the alliance was WLV: it follows the tracker's tag
    );
    assert.deepEqual(tally(owners).map((row) => [row.aid, row.tag, row.total]), [[16_806_738, 'WINK', 3], [null, 'XYZ', 1]]);
    assert.deepEqual(outcome(evaluate(plan(['887:337']), owners, 16_806_738)).length, 1);
    assert.deepEqual(evaluate(plan([], ['962:337']), owners, null).actions.map((action) => action.reason), ['not_held']); // no id of ours: nothing is ours
});
