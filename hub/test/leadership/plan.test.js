import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    LIMITS,
    PRESETS,
    SEATS,
    addGroup,
    addList,
    addTask,
    deleteGroup,
    deleteTask,
    emptyPlan,
    moveGroup,
    moveTask,
    moveToGroup,
    nameIn,
    partOf,
    partsOf,
    presetOf,
    renameGroup,
    samePlan,
    seat,
    seatOf,
    setPart,
    setTranslation,
    tapPart,
    updateTask,
    validPlan,
    warnings,
} from '../../public/leadership/plan.js';

const [ANNA, BOB, CARA] = ['111111111', '222222222', '333333333'];

/** A plan with Anna as R5, Bob as Diplomat, one group "G" with the task "t". */
function plan() {
    let p = seat(seat(emptyPlan(), 'r5', ANNA), 'diplomat', BOB);
    p = addTask(addGroup(p, 'G', 'g'), 'g', 'Task', 't');
    return p;
}
const task = (p, id = 't') => p.groups.flatMap((g) => g.tasks).find((k) => k.id === id);

test('there is one R5 and eight R4 seats', () => {
    assert.equal(SEATS.length, 9);
    assert.deepEqual(Object.values(emptyPlan().seats), Array(9).fill(null));
});

test('a person sits once: placing someone seated swaps the two seats; null empties a seat', () => {
    let p = seat(seat(emptyPlan(), 'r5', ANNA), 'recruiter', BOB);
    p = seat(p, 'r5', BOB);
    assert.deepEqual([p.seats.r5, p.seats.recruiter], [BOB, ANNA]);
    p = seat(p, 'goddess', BOB); // onto an empty seat: they move
    assert.deepEqual([p.seats.goddess, p.seats.r5], [BOB, null]);
    assert.equal(seat(p, 'goddess', null).seats.goddess, null);
    assert.equal(seatOf(p, ANNA), 'recruiter');
    assert.equal(seatOf(p, CARA), null);
});

test('someone who is no member is kept by name while they sit', () => {
    const added = seat(emptyPlan(), 'r4_1', CARA, { name: 'Cara', avatar: null });
    assert.deepEqual(added.outsiders, { [CARA]: { name: 'Cara', avatar: null } });
    assert.deepEqual(seat(added, 'r4_1', ANNA).outsiders, {});
    assert.deepEqual(seat(added, 'r4_2', CARA).outsiders, added.outsiders);
});

test('a task has one lead: a new one moves the old one into the team', () => {
    let p = setPart(plan(), 't', 'r5', 'lead');
    p = setPart(p, 't', 'diplomat', 'lead');
    assert.deepEqual([partOf(p, task(p), 'r5'), partOf(p, task(p), 'diplomat')], ['team', 'lead']);
    p = setPart(p, 't', 'diplomat', null);
    assert.deepEqual(task(p).people, { [ANNA]: 'team' });
    assert.equal(setPart(p, 't', 'goddess', 'team'), p); // nobody sits there
});

test('taps: the first becomes the lead, the next joins the team, a second tap promotes, a tap on the lead removes', () => {
    const tap = (p, seatId) => tapPart(p, 't', seatId);
    let p = tap(plan(), 'r5');
    assert.deepEqual(task(p).people, { [ANNA]: 'lead' });
    p = tap(p, 'diplomat');
    assert.deepEqual(task(p).people, { [ANNA]: 'lead', [BOB]: 'team' });
    p = tap(p, 'diplomat');
    assert.deepEqual(task(p).people, { [ANNA]: 'team', [BOB]: 'lead' });
    p = tap(p, 'diplomat');
    assert.deepEqual(task(p).people, { [ANNA]: 'team' });
    assert.equal(tapPart(p, 'gone', 'r5'), p);
    // tied to a position: that leads, so a tap only adds to the team or removes
    p = tap(updateTask(plan(), 't', { position: 'diplomat' }), 'r5');
    assert.deepEqual(task(p).people, { [ANNA]: 'team' });
    assert.deepEqual(task(tap(p, 'r5')).people, {});
    assert.equal(tap(p, 'diplomat'), p);
});

test('a person’s parts move with them', () => {
    let p = setPart(plan(), 't', 'r5', 'team');
    p = seat(p, 'goddess', ANNA);
    assert.deepEqual([partOf(p, task(p), 'goddess'), partOf(p, task(p), 'r5')], ['team', null]);
});

test('a task tied to a position: whoever holds it is the lead, and that stays with the seat', () => {
    let p = setPart(plan(), 't', 'r5', 'lead');
    p = updateTask(p, 't', { position: 'diplomat' });
    assert.deepEqual(task(p).people, { [ANNA]: 'team' }); // the lead so far helps on
    assert.deepEqual(partsOf(p, task(p)), { lead: ['diplomat'], team: ['r5'] });
    assert.equal(setPart(p, 't', 'r5', 'lead'), p);
    assert.equal(setPart(p, 't', 'diplomat', 'team'), p);
    p = seat(p, 'diplomat', CARA);
    assert.equal(p.seats[partsOf(p, task(p)).lead[0]], CARA);
    assert.equal(updateTask(p, 't', { position: null }).groups[0].tasks[0].position, null);
});

test('warnings: a task that needs a lead has none, its position is empty, or someone without a seat has a part', () => {
    let p = updateTask(plan(), 't', { lead: true });
    assert.deepEqual(warnings(p, task(p)), ['no_lead']);
    p = setPart(p, 't', 'diplomat', 'lead');
    assert.deepEqual(warnings(p, task(p)), []);
    p = seat(p, 'diplomat', null);
    assert.deepEqual(warnings(p, task(p)), ['no_lead', 'unseated']);
    p = updateTask(p, 't', { position: 'goddess' });
    assert.deepEqual(warnings(p, task(p)), ['empty_seat', 'no_lead', 'unseated']);
});

test('who takes part in a task is listed in the order of the seats', () => {
    let p = seat(plan(), 'goddess', CARA);
    p = setPart(setPart(setPart(p, 't', 'goddess', 'team'), 't', 'diplomat', 'team'), 't', 'r5', 'lead');
    assert.deepEqual(partsOf(p, task(p)), { lead: ['r5'], team: ['diplomat', 'goddess'] });
});

test('groups and tasks are added, renamed, moved and deleted; an empty name changes nothing', () => {
    let p = addTask(addGroup(plan(), 'H', 'h'), 'g', 'Second', 's');
    assert.equal(addGroup(p, '  '), p);
    assert.equal(addTask(p, 'g', ''), p);
    assert.equal(renameGroup(p, 'g', ' '), p);
    p = renameGroup(p, 'h', 'Heroes');
    p = moveTask(p, 's', -1);
    assert.deepEqual(p.groups[0].tasks.map((k) => k.id), ['s', 't']);
    assert.deepEqual(moveTask(p, 's', -1).groups[0].tasks.map((k) => k.id), ['s', 't']);
    p = moveGroup(p, 'h', -1);
    assert.deepEqual(p.groups.map((g) => g.name), ['Heroes', 'G']);
    p = moveToGroup(p, 's', 'h');
    assert.deepEqual(p.groups.map((g) => g.tasks.map((k) => k.id)), [['s'], ['t']]);
    assert.equal(moveToGroup(p, 's', 'nowhere'), p);
    assert.deepEqual(deleteTask(p, 's').groups[0].tasks, []);
    assert.deepEqual(deleteGroup(p, 'h').groups.map((g) => g.name), ['G']);
});

test('a pasted list adds its groups and tasks; “(Lead)” asks for a lead; what exists is left as it is', () => {
    let n = 0;
    const id = () => `id${n++}`;
    const list = 'Alliance tasks\r\nApplications (Lead)\r\n  Research  \r\n\r\n\r\nServer talk\n"127"\nR5 talks (lead)\n';
    let p = addList(emptyPlan(), list, id);
    assert.deepEqual(p.groups.map((g) => [g.name, g.tasks.map((k) => [k.name, k.lead])]), [
        ['Alliance tasks', [['Applications', true], ['Research', false]]],
        ['Server talk', [['"127"', false], ['R5 talks', true]]],
    ]);
    p = addList(p, 'alliance tasks\nResearch\nCaravan', id);
    assert.deepEqual(p.groups[0].tasks.map((k) => k.name), ['Applications', 'Research', 'Caravan']);
    assert.equal(p.groups.length, 2);
    assert.deepEqual(addList(p, '   \n\n', id), p);
    assert.ok(validPlan(p));
});

test('only a well-formed plan is stored: known seats, each person once, one lead, bounded sizes', () => {
    const good = updateTask(setPart(plan(), 't', 'r5', 'lead'), 't', { lead: true });
    assert.deepEqual(validPlan(good), good);
    const broken = [
        null,
        {},
        { ...good, seats: { king: ANNA } },
        { ...good, seats: { r5: ANNA, goddess: ANNA } },
        { ...good, seats: { r5: 'abc' } },
        { ...good, groups: [{ id: 'g', name: 'G', tasks: [{ id: 't', name: 'x', people: { [ANNA]: 'lead', [BOB]: 'lead' } }] }] },
        { ...good, groups: [{ id: 'g', name: 'G', tasks: [{ id: 't', name: 'x', people: { [ANNA]: 'A' } }] }] },
        { ...good, groups: [{ id: 'g', name: 'G', tasks: [{ id: 't', name: 'x', position: 'diplomat', people: { [ANNA]: 'lead' } }] }] },
        { ...good, groups: [{ id: 'g', name: 'G', tasks: [{ id: 'g', name: 'same id' }] }] },
        { ...good, groups: [{ id: 'G!', name: 'G', tasks: [] }] },
        { ...good, groups: Array.from({ length: LIMITS.groups + 1 }, (_, i) => ({ id: `g${i}`, name: 'x', tasks: [] })) },
    ];
    for (const bad of broken) assert.equal(validPlan(bad), null, JSON.stringify(bad)?.slice(0, 80));
    const extra = validPlan({ ...good, secret: 1, outsiders: { [CARA]: { name: 'not seated' } } });
    assert.deepEqual([extra.secret, extra.outsiders], [undefined, {}]);
});

test('two plans are the same whatever their version and the order of the people', () => {
    const a = setPart(setPart(plan(), 't', 'r5', 'lead'), 't', 'diplomat', 'team');
    const b = setPart(setPart({ ...plan(), version: 7 }, 't', 'diplomat', 'team'), 't', 'r5', 'lead');
    assert.ok(samePlan(a, b));
    assert.ok(!samePlan(a, plan()));
});

test('a preset reads in the reader\'s language, however it was typed; every preset has all three names', () => {
    assert.equal(nameIn({ name: 'Käsefalle' }, 'en'), 'Cheese Trap');
    assert.equal(nameIn({ name: 'Elixir Gerangel - A' }, 'ru'), 'Гонка за эликсиром - Команда А');
    assert.equal(nameIn({ name: 'Elixir Gerangel - B' }, 'en'), 'Elixir Scramble - Team B');
    assert.equal(nameIn({ name: 'Elixir Scramble - Team A' }, 'de'), 'Elixir-Gerangel - Team A');
    assert.equal(presetOf('Gift run'), null);
    assert.equal(nameIn({ name: 'Gift run' }, 'en'), 'Gift run');
    assert.ok(PRESETS.every((preset) => preset.en && preset.de && preset.ru));
    assert.equal(nameIn({ name: 'Kingdom War' }, 'de'), 'Königreichskrieg');
});

test('groups and tasks take translations, which come before the game\'s name; an empty one removes it', () => {
    let p = setTranslation(setTranslation(plan(), 'g', 'de', 'Gruppe'), 't', 'de', ' Aufgabe ');
    assert.equal(nameIn(p.groups[0], 'de'), 'Gruppe');
    assert.equal(nameIn(task(p), 'de'), 'Aufgabe');
    assert.equal(nameIn(task(p), 'ru'), 'Task');
    assert.equal(nameIn({ name: 'Käsefalle', names: { en: 'Trap' } }, 'en'), 'Trap');
    assert.deepEqual(validPlan(p).groups[0].tasks[0].names, { de: 'Aufgabe' });
    assert.equal(samePlan(p, plan()), false);
    p = setTranslation(setTranslation(p, 'g', 'de', ''), 't', 'de', '  ');
    assert.equal('names' in task(p), false);
    assert.equal(samePlan(p, plan()), true);
    // what isn't a language, or isn't a text, is not kept
    const odd = { ...plan(), groups: [{ ...plan().groups[0], names: { fr: 'x', en: 5 } }] };
    assert.equal('names' in validPlan(odd).groups[0], false);
});

test('a pasted list does not add an event or a translated entry a second time', () => {
    let p = addList(emptyPlan(), 'Events\nKäsefalle\nElixir Gerangel - A', () => Math.random().toString(36).slice(2, 10));
    p = addList(p, 'events\nCheese Trap\nElixir-Gerangel - A\nElixir Gerangel - B');
    assert.deepEqual(p.groups.map((g) => g.tasks.map((k) => k.name)), [['Käsefalle', 'Elixir Gerangel - A', 'Elixir Gerangel - B']]);
});
