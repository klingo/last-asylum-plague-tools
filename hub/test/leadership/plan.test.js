import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    LIMITS,
    SEATS,
    accountable,
    addGroup,
    addList,
    addTask,
    deleteGroup,
    deleteTask,
    emptyPlan,
    letterOf,
    moveGroup,
    moveTask,
    moveToGroup,
    partsOf,
    renameGroup,
    samePlan,
    seat,
    seatOf,
    setLetter,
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

test('a task has one accountable person: a new A takes the old one’s', () => {
    let p = setLetter(plan(), 't', 'r5', 'A');
    p = setLetter(p, 't', 'diplomat', 'A');
    assert.deepEqual([letterOf(p, task(p), 'r5'), letterOf(p, task(p), 'diplomat'), accountable(p, task(p))], [null, 'A', BOB]);
    p = setLetter(p, 't', 'r5', 'C');
    p = setLetter(p, 't', 'diplomat', null);
    assert.deepEqual(task(p).people, { [ANNA]: 'C' });
    assert.equal(setLetter(p, 't', 'goddess', 'R'), p); // nobody sits there
});

test('a person’s letters move with them', () => {
    let p = setLetter(plan(), 't', 'r5', 'R');
    p = seat(p, 'goddess', ANNA);
    assert.deepEqual([letterOf(p, task(p), 'goddess'), letterOf(p, task(p), 'r5')], ['R', null]);
});

test('a task tied to a position: whoever holds it is accountable, and the A stays with the seat', () => {
    let p = setLetter(plan(), 't', 'r5', 'A');
    p = updateTask(p, 't', { position: 'diplomat' });
    assert.deepEqual(task(p).people, {}); // the person's A gives way
    assert.equal(accountable(p, task(p)), BOB);
    assert.equal(setLetter(p, 't', 'r5', 'A'), p);
    assert.deepEqual(setLetter(p, 't', 'diplomat', 'R').groups, p.groups);
    p = seat(p, 'diplomat', CARA);
    assert.equal(accountable(p, task(p)), CARA);
    assert.equal(updateTask(p, 't', { position: null }).groups[0].tasks[0].position, null);
});

test('warnings: a task that needs a lead has none, its position is empty, or someone without a seat has a part', () => {
    let p = updateTask(plan(), 't', { lead: true });
    assert.deepEqual(warnings(p, task(p)), ['no_lead']);
    p = setLetter(p, 't', 'diplomat', 'A');
    assert.deepEqual(warnings(p, task(p)), []);
    p = seat(p, 'diplomat', null);
    assert.deepEqual(warnings(p, task(p)), ['no_lead', 'unseated']);
    p = updateTask(p, 't', { position: 'goddess' });
    assert.deepEqual(warnings(p, task(p)), ['empty_seat', 'no_lead']);
});

test('the parts of a task are listed by letter in the order of the seats', () => {
    let p = seat(plan(), 'goddess', CARA);
    p = setLetter(setLetter(setLetter(p, 't', 'diplomat', 'R'), 't', 'goddess', 'R'), 't', 'r5', 'A');
    assert.deepEqual(partsOf(p, task(p)), { A: ['r5'], R: ['diplomat', 'goddess'], C: [], I: [] });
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

test('only a well-formed plan is stored: known seats, each person once, one A, bounded sizes', () => {
    const good = updateTask(setLetter(plan(), 't', 'r5', 'A'), 't', { lead: true });
    assert.deepEqual(validPlan(good), good);
    const broken = [
        null,
        {},
        { ...good, seats: { king: ANNA } },
        { ...good, seats: { r5: ANNA, goddess: ANNA } },
        { ...good, seats: { r5: 'abc' } },
        { ...good, groups: [{ id: 'g', name: 'G', tasks: [{ id: 't', name: 'x', people: { [ANNA]: 'A', [BOB]: 'A' } }] }] },
        { ...good, groups: [{ id: 'g', name: 'G', tasks: [{ id: 't', name: 'x', people: { [ANNA]: 'Z' } }] }] },
        { ...good, groups: [{ id: 'g', name: 'G', tasks: [{ id: 't', name: 'x', position: 'diplomat', people: { [ANNA]: 'A' } }] }] },
        { ...good, groups: [{ id: 'g', name: 'G', tasks: [{ id: 'g', name: 'same id' }] }] },
        { ...good, groups: [{ id: 'G!', name: 'G', tasks: [] }] },
        { ...good, groups: Array.from({ length: LIMITS.groups + 1 }, (_, i) => ({ id: `g${i}`, name: 'x', tasks: [] })) },
    ];
    for (const bad of broken) assert.equal(validPlan(bad), null, JSON.stringify(bad)?.slice(0, 80));
    const extra = validPlan({ ...good, secret: 1, outsiders: { [CARA]: { name: 'not seated' } } });
    assert.deepEqual([extra.secret, extra.outsiders], [undefined, {}]);
});

test('two plans are the same whatever their version and the order of the people', () => {
    const a = setLetter(setLetter(plan(), 't', 'r5', 'R'), 't', 'diplomat', 'C');
    const b = setLetter(setLetter({ ...plan(), version: 7 }, 't', 'diplomat', 'C'), 't', 'r5', 'R');
    assert.ok(samePlan(a, b));
    assert.ok(!samePlan(a, plan()));
});
