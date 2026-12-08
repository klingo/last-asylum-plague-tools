// The leadership plan and its rules (pure, no DOM): the Worker checks what it stores with it and the page edits with it.
//
// A plan is `{ version, seats, groups, outsiders }`:
//   seats      { <seat>: uid | null }: one R5, the four named R4 positions and four further R4s; a person sits once.
//   groups     [{ id, name, tasks: [{ id, name, lead, position, people }] }]: the responsibilities, RACI per task.
//              `lead`: the task must have an accountable person. `position`: a seat the task is tied to: whoever holds it
//              is accountable, and it stays with the seat when people move. `people` { uid: letter }: every other part,
//              which belongs to the person and moves with them. At most one A per task.
//   outsiders  { uid: { name, avatar } }: people seated who aren't in the alliance's member list (added by id).
//   version    counts the saves of a draft, so that a stale one can't overwrite a newer one.
// Every change returns a new plan; the one given isn't touched.

export const POSITIONS = ['diplomat', 'goddess', 'recruiter', 'god_of_war']; // as the chart shows them, left to right
export const FURTHER = ['r4_1', 'r4_2', 'r4_3', 'r4_4'];
export const SEATS = ['r5', ...POSITIONS, ...FURTHER];
export const LETTERS = ['A', 'R', 'C', 'I'];
export const LIMITS = { groups: 20, tasks: 200, name: 80 };

const ID = /^[a-z0-9]{1,16}$/;
const UID = /^\d{1,20}$/;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanName = (value) => (typeof value === 'string' ? value.trim().slice(0, LIMITS.name) : '');

export const newId = () => Math.random().toString(36).slice(2, 10);

const noSeats = () => Object.fromEntries(SEATS.map((seat) => [seat, null]));

export const emptyPlan = () => ({ version: 0, seats: noSeats(), groups: [], outsiders: {} });

/** The plan as it may be stored, or null where it isn't one (what is not part of a plan is dropped). */
export function validPlan(plan) {
    if (!isObject(plan) || !isObject(plan.seats) || !Array.isArray(plan.groups) || plan.groups.length > LIMITS.groups) return null;
    const seats = noSeats();
    const seated = new Set();
    for (const [seat, uid] of Object.entries(plan.seats)) {
        if (!SEATS.includes(seat)) return null;
        if (uid === null) continue;
        if (typeof uid !== 'string' || !UID.test(uid) || seated.has(uid)) return null;
        seated.add(uid);
        seats[seat] = uid;
    }
    const ids = new Set();
    const fresh = (id) => typeof id === 'string' && ID.test(id) && !ids.has(id) && Boolean(ids.add(id));
    let count = 0;
    const groups = [];
    for (const group of plan.groups) {
        if (!isObject(group) || !fresh(group.id) || !cleanName(group.name) || !Array.isArray(group.tasks)) return null;
        const tasks = [];
        for (const task of group.tasks) {
            count += 1;
            if (count > LIMITS.tasks || !isObject(task) || !fresh(task.id) || !cleanName(task.name)) return null;
            const position = task.position ?? null;
            if (position !== null && !SEATS.includes(position)) return null;
            if (!isObject(task.people ?? {})) return null;
            const people = {};
            for (const [uid, letter] of Object.entries(task.people ?? {})) {
                if (!UID.test(uid) || !LETTERS.includes(letter)) return null;
                people[uid] = letter;
            }
            const accountable = Object.values(people).filter((letter) => letter === 'A').length;
            if (accountable > (position ? 0 : 1)) return null;
            tasks.push({ id: task.id, name: cleanName(task.name), lead: Boolean(task.lead), position, people });
        }
        groups.push({ id: group.id, name: cleanName(group.name), tasks });
    }
    const outsiders = {};
    for (const [uid, person] of Object.entries(isObject(plan.outsiders) ? plan.outsiders : {})) {
        if (!UID.test(uid) || !isObject(person)) return null;
        if (!seated.has(uid)) continue; // only those who sit are kept
        const avatar = typeof person.avatar === 'string' ? person.avatar.slice(0, 500) : null;
        outsiders[uid] = { name: cleanName(person.name) || uid, avatar };
    }
    return { version: Number.isInteger(plan.version) && plan.version >= 0 ? plan.version : 0, seats, groups, outsiders };
}

/** Whether two plans say the same (their versions aside). */
export function samePlan(a, b) {
    const text = (plan) => {
        const { seats, groups, outsiders } = validPlan(plan) ?? emptyPlan();
        // the order of the keys in `people` and `outsiders` says nothing
        const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([x], [y]) => x.localeCompare(y)));
        return JSON.stringify([seats, groups.map((g) => ({ ...g, tasks: g.tasks.map((k) => ({ ...k, people: sorted(k.people) })) })), sorted(outsiders)]);
    };
    return text(a) === text(b);
}

// ---- the seats --------------------------------------------------------------------------------------------------

export const seatOf = (plan, uid) => SEATS.find((seat) => plan.seats[seat] === uid) ?? null;

/**
 * The plan with `uid` in `seat` (null empties it). Someone who sits elsewhere swaps places with whoever held the seat;
 * `person` (`{ name, avatar }`) is kept for one who isn't a member.
 */
export function seat(plan, seatId, uid, person = null) {
    const seats = { ...plan.seats };
    if (uid !== null) {
        const from = seatOf(plan, uid);
        if (from) seats[from] = seats[seatId];
    }
    seats[seatId] = uid;
    const outsiders = { ...plan.outsiders, ...(person && uid ? { [uid]: person } : {}) };
    for (const known of Object.keys(outsiders)) if (!Object.values(seats).includes(known)) delete outsiders[known];
    return { ...plan, seats, outsiders };
}

// ---- who does what ----------------------------------------------------------------------------------------------

/** The letter of a seat on a task: A where the task is tied to it, else that of whoever holds the seat. */
export function letterOf(plan, task, seatId) {
    if (task.position === seatId) return 'A';
    const uid = plan.seats[seatId];
    return uid ? (task.people[uid] ?? null) : null;
}

/** The accountable person's uid, or null. */
export function accountable(plan, task) {
    const seatId = SEATS.find((id) => letterOf(plan, task, id) === 'A');
    return seatId ? plan.seats[seatId] : null;
}

/** The seats that have a part in a task, by letter: `{ A: [seat], R: [...], C: [...], I: [...] }`, in the seats' order. */
export function partsOf(plan, task) {
    const parts = Object.fromEntries(LETTERS.map((letter) => [letter, []]));
    for (const seatId of SEATS) {
        const letter = letterOf(plan, task, seatId);
        if (letter && plan.seats[seatId]) parts[letter].push(seatId);
    }
    return parts;
}

/**
 * What is wrong with a task: `no_lead` (it needs an accountable person and has none), `empty_seat` (the position it is
 * tied to is empty), `unseated` (someone with a part in it holds no seat any more).
 */
export function warnings(plan, task) {
    const found = [];
    if (task.position && !plan.seats[task.position]) found.push('empty_seat');
    if (task.lead && !accountable(plan, task)) found.push('no_lead');
    if (Object.keys(task.people).some((uid) => !seatOf(plan, uid))) found.push('unseated');
    return found;
}

export const taskOf = (plan, taskId) => plan.groups.flatMap((group) => group.tasks).find((task) => task.id === taskId);

const mapTask = (plan, taskId, change) => ({
    ...plan,
    groups: plan.groups.map((group) => ({ ...group, tasks: group.tasks.map((task) => (task.id === taskId ? change(task) : task)) })),
});

const withoutA = (people) => Object.fromEntries(Object.entries(people).filter(([, letter]) => letter !== 'A'));

/**
 * The plan with `letter` (null: none) for whoever holds `seatId` on a task. A new A takes the task's only A. The A of a
 * task tied to a position belongs to that position: it can't be changed here, nor given to anyone else.
 */
export function setLetter(plan, taskId, seatId, letter) {
    const uid = plan.seats[seatId];
    const task = taskOf(plan, taskId);
    if (!uid || !task || task.position === seatId || (task.position && letter === 'A')) return plan;
    const people = letter === 'A' ? withoutA(task.people) : { ...task.people };
    if (letter) people[uid] = letter;
    else delete people[uid];
    return mapTask(plan, taskId, () => ({ ...task, people }));
}

// ---- the responsibilities ---------------------------------------------------------------------------------------

export const addGroup = (plan, name, id = newId()) =>
    cleanName(name) ? { ...plan, groups: [...plan.groups, { id, name: cleanName(name), tasks: [] }] } : plan;

export const renameGroup = (plan, groupId, name) =>
    cleanName(name) ? { ...plan, groups: plan.groups.map((g) => (g.id === groupId ? { ...g, name: cleanName(name) } : g)) } : plan;

export const deleteGroup = (plan, groupId) => ({ ...plan, groups: plan.groups.filter((g) => g.id !== groupId) });

export const addTask = (plan, groupId, name, id = newId()) =>
    cleanName(name)
        ? { ...plan, groups: plan.groups.map((g) => (g.id === groupId ? { ...g, tasks: [...g.tasks, { id, name: cleanName(name), lead: false, position: null, people: {} }] } : g)) }
        : plan;

export const deleteTask = (plan, taskId) => ({ ...plan, groups: plan.groups.map((g) => ({ ...g, tasks: g.tasks.filter((k) => k.id !== taskId) })) });

/** Changes a task's `name`, `lead` or `position`. Tying it to a position gives the A to that position alone. */
export function updateTask(plan, taskId, { name, lead, position }) {
    return mapTask(plan, taskId, (task) => {
        const next = { ...task };
        if (name !== undefined && cleanName(name)) next.name = cleanName(name);
        if (lead !== undefined) next.lead = Boolean(lead);
        if (position !== undefined) {
            next.position = position || null;
            if (next.position) next.people = withoutA(next.people);
        }
        return next;
    });
}

/** Moves a task to another group (at its end). */
export function moveToGroup(plan, taskId, groupId) {
    const from = plan.groups.find((g) => g.tasks.some((k) => k.id === taskId));
    if (!from || from.id === groupId || !plan.groups.some((g) => g.id === groupId)) return plan;
    const task = from.tasks.find((k) => k.id === taskId);
    const without = deleteTask(plan, taskId);
    return { ...without, groups: without.groups.map((g) => (g.id === groupId ? { ...g, tasks: [...g.tasks, task] } : g)) };
}

/** The list with the entry of `id` moved by `step` places (-1 up, 1 down), as far as the list goes. */
function shifted(list, id, step) {
    const from = list.findIndex((entry) => entry.id === id);
    const to = from + step;
    if (from < 0 || to < 0 || to >= list.length) return list;
    const next = [...list];
    [next[from], next[to]] = [next[to], next[from]];
    return next;
}

export const moveGroup = (plan, groupId, step) => ({ ...plan, groups: shifted(plan.groups, groupId, step) });

export const moveTask = (plan, taskId, step) => ({ ...plan, groups: plan.groups.map((g) => ({ ...g, tasks: shifted(g.tasks, taskId, step) })) });

/**
 * Adds what a pasted list names: blocks separated by a blank line, the first line of a block the group, the rest its
 * tasks; `(Lead)` after a task means it needs an accountable person. A group that exists already gets the new tasks, a
 * task already in it is left as it is.
 */
export function addList(plan, text, makeId = newId) {
    let next = plan;
    const blocks = String(text ?? '')
        .split(/\n\s*\n/)
        .map((block) => block.split('\n').map((line) => line.trim()).filter(Boolean))
        .filter((lines) => lines.length);
    for (const [title, ...lines] of blocks) {
        const find = () => next.groups.find((g) => g.name.toLowerCase() === cleanName(title).toLowerCase());
        if (!find()) next = addGroup(next, title, makeId());
        for (const line of lines) {
            const lead = /\(\s*lead\s*\)$/i.test(line);
            const name = cleanName(line.replace(/\s*\(\s*lead\s*\)$/i, ''));
            const group = find();
            if (!group || !name || group.tasks.some((k) => k.name.toLowerCase() === name.toLowerCase())) continue;
            const id = makeId();
            next = updateTask(addTask(next, group.id, name, id), id, { lead });
        }
    }
    return next;
}
