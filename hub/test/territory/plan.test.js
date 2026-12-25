import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candidates, emptyState, evaluate, ownersOf, paint, toggle, validState } from '../../public/territory/plan.js';

// The east edge of the map (X across, Y up), kinds and levels as the grid has them:
//   Y 412   C5:662  S4:737  C3:812  S2:887  C1:962
//   Y 337   S5:662  C4:737  S3:812  C2:887  S1:962   <- the start of SoIM, 962:337
//   Y 262   C4:662  S4:737  C3:812  S2:887  C1:962
//   Y 187   S3:662  C3:737  S3:812  C2:887  S1:962
//   Y 112   C2:662  S2:737  C2:812  S2:887  C1:962
const ME = 'SOIM';
/** Who holds what: the ids SoIM holds, and others `{ id: tag }`, as the map has them from the hand-made owners. */
const held = (ids, others = {}) => ownersOf([], { ...Object.fromEntries(ids.map((id) => [id, ME])), ...others });
const plan = (take = [], release = []) => ({ ...emptyState(), take, release });
const run = (take, release, owners) => evaluate(plan(take, release), owners, ME);
/** `ok` or the reason, per action in the order of the plan (takes first). */
const outcome = (result) => result.actions.map((action) => (action.ok ? 'ok' : action.reason));
const START = ['962:337'];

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
    const owners = held(START, { '887:262': 'FLOK' });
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
        if (result.state) state = result.state;
        return result;
    };
    click('887:262');
    assert.deepEqual(state.take, ['887:262']);
    click('962:337');
    assert.deepEqual([state.take, state.release], [['887:262'], ['962:337']]);
    assert.deepEqual(click('887:262').state.take, []); // unmarked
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
    const hand = { '887:262': 'flok', '962:337': 'SoIM', '812:337': 'NSK' };
    const owners = ownersOf([{ id: '887:262', tag: 'VCS' }, { id: '812:337', tag: '' }], hand);
    assert.deepEqual(owners['887:262'], { tag: 'VCS', source: 'api' }); // the tracker wins
    assert.equal(owners['812:337'], undefined); // the tracker lists it as nobody's
    assert.deepEqual(owners['962:337'], { tag: 'SOIM', source: 'hand' });
    assert.deepEqual(ownersOf(null, null), {});
});

test('the state is checked before it is kept: tiles that can be taken, listed alliances\' tags, no tile twice', () => {
    const good = { version: 3, owners: { '962:337': 'soim' }, take: ['887:262'], release: ['962:187'] };
    assert.deepEqual(validState(good), { version: 3, owners: { '962:337': 'SOIM' }, take: ['887:262'], release: ['962:187'] });
    const bad = [
        null,
        { ...good, version: -1 },
        { ...good, version: 1.5 },
        { ...good, owners: [] },
        { ...good, owners: { '500:500': 'SOIM' } }, // the Royal City
        { ...good, owners: { '1:1': 'SOIM' } },
        { ...good, owners: { '962:337': 'bad tag!' } },
        { ...good, take: ['500:500'] },
        { ...good, take: ['887:262', '887:262'] },
        { ...good, take: ['887:262'], release: ['887:262'] },
        { ...good, take: Array.from({ length: 31 }, () => '887:262') },
        { ...good, release: 'x' },
    ];
    for (const doc of bad) assert.equal(validState(doc), null, JSON.stringify(doc));
});

test('giving a tile to an alliance by hand, or to nobody', () => {
    let state = paint(emptyState(), '887:262', 'flok');
    assert.deepEqual(state.owners, { '887:262': 'FLOK' });
    state = paint(state, '887:262', 'NSK');
    assert.deepEqual(state.owners, { '887:262': 'NSK' });
    assert.deepEqual(paint(state, '887:262', '').owners, {});
});
