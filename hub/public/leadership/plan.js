// The leadership plan and its rules (pure, no DOM): the Worker checks what it stores with it and the page edits with it.
//
// A plan is `{ version, seats, groups, outsiders }`:
//   seats      { <seat>: uid | null }: one R5, the four named R4 positions and four further R4s; a person sits once.
//   groups     [{ id, name, names?, tasks: [{ id, name, names?, lead, position, people }] }]: the responsibilities. A task
//              has one lead, the person to ask, and a team that helps. `name` is as typed, `names` { en?, de?, ru? } the
//              translations given for it (`nameIn`). `lead`: the task must have a lead. `position`: a seat the task is tied
//              to: whoever holds it is the lead, and that stays with the seat when people move. `people` { uid: 'lead' |
//              'team' }: every other part, which belongs to the person and moves with them.
//   outsiders  { uid: { name, avatar } }: people seated who aren't in the alliance's member list (added by id).
//   version    counts the saves of a draft, so that a stale one can't overwrite a newer one.
// Every change returns a new plan; the one given isn't touched.

import { LANGUAGES } from '../shell/i18n.js';

export const POSITIONS = ['diplomat', 'goddess', 'recruiter', 'god_of_war']; // as the chart shows them, left to right
export const FURTHER = ['r4_1', 'r4_2', 'r4_3', 'r4_4'];
export const SEATS = ['r5', ...POSITIONS, ...FURTHER];
export const PARTS = ['lead', 'team'];
export const LIMITS = { groups: 20, tasks: 200, name: 80 };

const LANGS = LANGUAGES.map(([code]) => code);

/**
 * Ready-made tasks (the alliance's affairs and events) by the game's own names: what is called like one, in any language,
 * reads in the reader's.
 */
export const PRESETS = [
    { en: 'Applications', de: 'Bewerbungen', ru: 'Заявки' },
    { en: 'Alliance Research', de: 'Allianz-Forschung', ru: 'Исследование альянса' },
    { en: 'Alliance Caravan', de: 'Allianz-Karawane', ru: 'Караван альянса' },
    { en: 'Cheese Trap', de: 'Käsefalle', ru: 'Сырная ловушка' },
    { en: 'Elixir Scramble - Team A', de: 'Elixir-Gerangel - Team A', ru: 'Гонка за эликсиром - Команда А' },
    { en: 'Elixir Scramble - Team B', de: 'Elixir-Gerangel - Team B', ru: 'Гонка за эликсиром - Команда Б' },
    { en: 'Canyon Conquest', de: 'Schluchteroberung', ru: 'Завоевание каньона' },
    { en: 'Undead Siege', de: 'Untoten-Belagerung', ru: 'Осада нежити' },
    { en: 'Alliance Duel', de: 'Allianz-Duell', ru: 'Дуэль альянсов' },
    { en: 'Kingdom War', de: 'Königreichskrieg', ru: 'Война королевств' },
];

/** A name as it is compared: capitals, spaces, dashes and the "Team" of a final "Team A" don't tell names apart. */
const plain = (name) => String(name).toLowerCase().replace(/(team|команда)\s+(?=[abаб]$)/, '').replace(/[\s\-–—]+/g, '');

export const presetOf = (name) => PRESETS.find((preset) => LANGS.some((lang) => plain(preset[lang]) === plain(name))) ?? null;

/** What a task or group is called in `lang`: the translation given, else the game's for a preset, else as typed. */
export const nameIn = (entry, lang) => entry.names?.[lang] || presetOf(entry.name)?.[lang] || entry.name;

/** Whether an entry goes by `name` in some language. */
const calls = (entry, name) => [entry.name, ...LANGS.map((lang) => nameIn(entry, lang))].some((one) => plain(one) === plain(name));

const ID = /^[a-z0-9]{1,16}$/;
const UID = /^\d{1,20}$/;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanName = (value) => (typeof value === 'string' ? value.trim().slice(0, LIMITS.name) : '');

export const newId = () => Math.random().toString(36).slice(2, 10);

/** `{ names }` with the translations an entry has, or nothing where it has none. */
function translations(entry) {
    const names = Object.fromEntries(LANGS.map((lang) => [lang, cleanName(entry.names?.[lang])]).filter(([, name]) => name));
    return Object.keys(names).length ? { names } : {};
}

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
            for (const [uid, part] of Object.entries(task.people ?? {})) {
                if (!UID.test(uid) || !PARTS.includes(part)) return null;
                people[uid] = part;
            }
            if (Object.values(people).filter((part) => part === 'lead').length > (position ? 0 : 1)) return null;
            tasks.push({ id: task.id, name: cleanName(task.name), ...translations(task), lead: Boolean(task.lead), position, people });
        }
        groups.push({ id: group.id, name: cleanName(group.name), ...translations(group), tasks });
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

/** The part of a seat on a task: the lead where the task is tied to it, else that of whoever holds the seat. */
export function partOf(plan, task, seatId) {
    if (task.position === seatId) return 'lead';
    const uid = plan.seats[seatId];
    return uid ? (task.people[uid] ?? null) : null;
}

/** Who takes part in a task: `{ lead: [seat], team: [seat] }`, the seats someone holds, in the seats' order. */
export function partsOf(plan, task) {
    const parts = Object.fromEntries(PARTS.map((part) => [part, []]));
    for (const seatId of SEATS) {
        const part = partOf(plan, task, seatId);
        if (part && plan.seats[seatId]) parts[part].push(seatId);
    }
    return parts;
}

/**
 * What is wrong with a task: `no_lead` (it needs a lead and has none), `empty_seat` (the position it is tied to is
 * empty), `unseated` (someone with a part in it holds no seat any more).
 */
export function warnings(plan, task) {
    const found = [];
    if (task.position && !plan.seats[task.position]) found.push('empty_seat');
    if (task.lead && !partsOf(plan, task).lead.length) found.push('no_lead');
    if (Object.keys(task.people).some((uid) => !seatOf(plan, uid))) found.push('unseated');
    return found;
}

export const taskOf = (plan, taskId) => plan.groups.flatMap((group) => group.tasks).find((task) => task.id === taskId);

const mapTask = (plan, taskId, change) => ({
    ...plan,
    groups: plan.groups.map((group) => ({ ...group, tasks: group.tasks.map((task) => (task.id === taskId ? change(task) : task)) })),
});

/** The people of a task with its lead moved into the team. */
const noLead = (people) => Object.fromEntries(Object.keys(people).map((uid) => [uid, 'team']));

/**
 * The plan with `part` (null: none) for whoever holds `seatId` on a task. A new lead moves the old one into the team.
 * The lead of a task tied to a position is that position: it can't be changed here, nor given to anyone else.
 */
export function setPart(plan, taskId, seatId, part) {
    const uid = plan.seats[seatId];
    const task = taskOf(plan, taskId);
    if (!uid || !task || task.position === seatId || (task.position && part === 'lead')) return plan;
    const people = part === 'lead' ? noLead(task.people) : { ...task.people };
    if (part) people[uid] = part;
    else delete people[uid];
    return mapTask(plan, taskId, () => ({ ...task, people }));
}

/**
 * A tap on a seat of a task: someone without a part becomes the lead, or joins the team where the task has one; a member
 * of the team becomes the lead; the lead is taken off. A task tied to a position has its lead, so a tap adds or removes.
 */
export function tapPart(plan, taskId, seatId) {
    const task = taskOf(plan, taskId);
    if (!task) return plan;
    const part = partOf(plan, task, seatId);
    const led = task.position || Object.values(task.people).includes('lead');
    const next = part === null ? (led ? 'team' : 'lead') : part === 'team' && !task.position ? 'lead' : null;
    return setPart(plan, taskId, seatId, next);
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

/** Changes a task's `name`, `lead` or `position`. Tied to a position, that leads: a lead so far joins the team. */
export function updateTask(plan, taskId, { name, lead, position }) {
    return mapTask(plan, taskId, (task) => {
        const next = { ...task };
        if (name !== undefined && cleanName(name)) next.name = cleanName(name);
        if (lead !== undefined) next.lead = Boolean(lead);
        if (position !== undefined) {
            next.position = position || null;
            if (next.position) next.people = noLead(next.people);
        }
        return next;
    });
}

/** The plan with the translation of a group's or task's name in `lang`; an empty text removes it. */
export function setTranslation(plan, id, lang, text) {
    const set = (entry) => {
        if (entry.id !== id) return entry;
        const { names, ...rest } = entry;
        return { ...rest, ...translations({ names: { ...names, [lang]: text } }) };
    };
    return { ...plan, groups: plan.groups.map((group) => ({ ...set(group), tasks: group.tasks.map(set) })) };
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
 * tasks; `(Lead)` after a task means it needs a lead. A group that exists already gets the new tasks, a
 * task already in it is left as it is.
 */
export function addList(plan, text, makeId = newId) {
    let next = plan;
    const blocks = String(text ?? '')
        .split(/\n\s*\n/)
        .map((block) => block.split('\n').map((line) => line.trim()).filter(Boolean))
        .filter((lines) => lines.length);
    for (const [title, ...lines] of blocks) {
        const find = () => next.groups.find((g) => calls(g, cleanName(title)));
        if (!find()) next = addGroup(next, title, makeId());
        for (const line of lines) {
            const lead = /\(\s*lead\s*\)$/i.test(line);
            const name = cleanName(line.replace(/\s*\(\s*lead\s*\)$/i, ''));
            const group = find();
            if (!group || !name || group.tasks.some((k) => calls(k, name))) continue;
            const id = makeId();
            next = updateTask(addTask(next, group.id, name, id), id, { lead });
        }
    }
    return next;
}
