// The "SoIM 2.0" page: the leadership chart (one R5, the four named R4s, four further R4s) and who takes which
// responsibility: a lead and a team per task. Only the admin password gets here: it edits the draft in a table (cards on a phone; a tap on a
// seat, a cell or a task; seats can also be dragged), which "Publish" makes the published one. The list of cards for readers of the published
// plan (`state.admin` false) is what the page showed to the exclusive password before that level went away; nobody reaches it now. The rules are plan.js, the routes src/tools/leadership/index.js. Names go in as text, never as markup.
// Tasks and groups read in the reader's language where they are named like a preset or the admin has given a translation.
import { api, authAnswer, h, siteConfig } from '../shell/dom.js';
import { avatarSrc } from '../shell/format.js';
import { LANGUAGES, loadTexts } from '../shell/i18n.js';
import {
    FURTHER,
    PARTS,
    POSITIONS,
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
    taskOf,
    updateTask,
    warnings,
} from './plan.js';

// admin: has the action password; draft / published: the two plans; preview: the admin looks at what others see;
// members: Map(uid > person) of the squad snapshot; dialog: what draws the open dialog again after a change
const state = { admin: false, draft: null, published: null, preview: false, members: new Map(), dialog: null };
let t = (key) => key; // set in start(), once the texts are loaded
let lang = 'en';

const called = (entry) => nameIn(entry, lang); // a task's or group's name here

const el = (id) => document.getElementById(id);
const editing = () => state.admin && !state.preview;
const shown = () => (editing() ? state.draft : state.published) ?? emptyPlan();

// ---- people -----------------------------------------------------------------------------------------------------

const personOf = (plan, uid) => state.members.get(uid) ?? plan.outsiders[uid] ?? { name: uid, avatar: null };
const nameOf = (plan, uid) => personOf(plan, uid).name;

function face(person, className = 'face') {
    const picture = h('img', { className, src: avatarSrc(person.avatar), alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
    picture.addEventListener('error', () => picture.replaceWith(h('span', { className })));
    return picture;
}

/** A seat's name: the position, "R5", or "R4" for the further ones. */
const seatName = (seatId) => t(`seat.${FURTHER.includes(seatId) ? 'r4' : seatId}`);

/** A seat's name with its holder, as the dialogs name it. */
const seatTitle = (plan, seatId) => (plan.seats[seatId] ? `${seatName(seatId)} · ${nameOf(plan, plan.seats[seatId])}` : seatName(seatId));

// ---- saving -----------------------------------------------------------------------------------------------------

const errorText = (body) => (body?.error ? t(`error.${body.error}`) : t('error.generic'));

function notice(text) {
    el('message').textContent = text;
    el('message').hidden = !text;
}

let queue = Promise.resolve(); // one save after the other: each takes the version the one before it got

async function save() {
    const { status, body } = await api('PUT', '/api/leadership/draft', { plan: state.draft });
    if (status === 200) {
        state.draft = { ...state.draft, version: body.draft.version };
        notice('');
        return;
    }
    notice(errorText(body));
    if (status === 409) await load(); // changed on another device: show that one
}

/** Takes the draft's next state in, draws it and saves it. A text field keeps the open dialog as it is (`redraw` false). */
function change(next, redraw = true) {
    if (next === state.draft) return;
    state.draft = next;
    render(redraw);
    queue = queue.then(save);
}

async function publish() {
    await queue;
    const { status, body } = await api('POST', '/api/leadership/publish');
    if (status !== 200) return notice(errorText(body));
    state.published = body.published;
    state.draft = body.published;
    render();
}

async function discard() {
    await queue;
    const { status, body } = await api('DELETE', '/api/leadership/draft');
    if (status !== 200) return notice(errorText(body));
    state.draft = body.draft;
    render();
}

// ---- dialogs ----------------------------------------------------------------------------------------------------

/** Opens the dialog; `draw` returns its content, and is called again after every change while it is open. */
function openDialog(draw) {
    state.dialog = draw;
    drawDialog();
    el('dialog').showModal();
}

function drawDialog() {
    if (!state.dialog) return;
    const content = state.dialog();
    if (!content) return closeDialog(); // what it was about is gone
    const close = h('button', { type: 'button', className: 'close', 'aria-label': t('dialog.close') }, '✕');
    close.addEventListener('click', closeDialog);
    el('dialog').replaceChildren(close, ...content);
}

function closeDialog() {
    state.dialog = null;
    el('dialog').close();
}

const button = (text, action, className = '') => {
    const node = h('button', { type: 'button', className }, text);
    node.addEventListener('click', action);
    return node;
};

/** A button that asks again: the first click changes its text for a few seconds, the second one acts. */
function sureButton(text, sure, action) {
    let timer = null;
    const node = button(text, () => {
        if (timer) {
            clearTimeout(timer);
            return action();
        }
        node.textContent = sure;
        node.classList.add('sure');
        timer = setTimeout(() => {
            timer = null;
            node.textContent = text;
            node.classList.remove('sure');
        }, 4000);
    });
    return node;
}

const select = (options, value, onChange) => {
    const node = h('select', {});
    for (const [optionValue, text, disabled] of options) node.add(Object.assign(new Option(text, optionValue), { disabled: Boolean(disabled) }));
    node.value = value;
    node.addEventListener('change', () => onChange(node.value));
    return node;
};

/** A dialog with one text field: Enter or the button hands its text to `done`. */
function askText(title, value, done, { rows = 0, hint = '', placeholder = '', extra = [] } = {}) {
    const field = rows ? h('textarea', { rows, placeholder }) : h('input', { type: 'text', maxLength: 80, placeholder });
    field.value = value;
    const form = h('form', {}, field, h('div', { className: 'actions' }, h('button', { type: 'submit' }, t('dialog.ok'))));
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        closeDialog();
        done(field.value);
    });
    openDialog(() => [h('h3', {}, title), hint ? h('p', { className: 'muted' }, hint) : null, form, ...extra].filter(Boolean));
    field.focus();
}

/** A new task of a group: typed, or one of the presets not in it yet. */
function askTask(group) {
    const add = (name) => change(addTask(state.draft, group.id, name));
    const taken = new Set(group.tasks.map((task) => presetOf(task.name)));
    const presets = PRESETS.filter((preset) => !taken.has(preset)).map((preset) =>
        button(preset[lang], () => {
            closeDialog();
            add(preset[lang]);
        }, 'chip plain'),
    );
    askText(t('task.add'), '', add, { placeholder: t('task.name'), extra: presets.length ? [h('h4', {}, t('task.presets')), h('div', { className: 'chips' }, ...presets)] : [] });
}

/**
 * The name of a group or task and, optionally, its translations. `rename(name)` gives the plan renamed. A field shows as
 * its placeholder what is read in that language while it is empty.
 */
function nameFields(label, entry, rename) {
    const name = h('input', { type: 'text', maxLength: 80, value: entry.name });
    const fields = LANGUAGES.map(([code, language]) => {
        const field = h('input', { type: 'text', maxLength: 80, value: entry.names?.[code] ?? '', lang: code });
        field.addEventListener('change', () => change(setTranslation(state.draft, entry.id, code, field.value), false));
        return { code, field, row: h('label', {}, language, field) };
    });
    const hints = () => fields.forEach(({ code, field }) => (field.placeholder = presetOf(name.value)?.[code] ?? name.value));
    name.addEventListener('change', () => change(rename(name.value), false));
    name.addEventListener('input', hints);
    hints();
    return [h('label', {}, label, name), h('h4', {}, t('names.title')), h('p', { className: 'muted' }, t('names.hint')), ...fields.map(({ row }) => row)];
}

/** Who sits in a seat: a member (the R4s first), someone added by id, or nobody. */
function pickPerson(seatId) {
    const search = h('input', { type: 'search', placeholder: t('picker.search') });
    const id = h('input', { type: 'text', inputMode: 'numeric', placeholder: t('picker.id') });
    const message = h('p', { className: 'notice', hidden: true });
    const list = h('div', { className: 'people' });
    const choose = (uid, person = null) => {
        closeDialog();
        change(seat(state.draft, seatId, uid, person));
    };
    const rank = (person) => (person.rank?.startsWith('R5') ? 5 : person.rank?.startsWith('R4') ? 4 : 0);
    const fill = () => {
        const wanted = search.value.trim().toLowerCase();
        const people = [...state.members.values()]
            .filter((person) => !person.left && person.name.toLowerCase().includes(wanted))
            .sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name));
        list.replaceChildren(
            ...people.map((person) => {
                const sits = seatOf(state.draft, person.uid);
                const row = button('', () => choose(person.uid), 'person');
                row.append(face(person, 'small'), h('span', { className: 'who' }, person.name), h('span', { className: 'muted' }, sits ? seatName(sits) : (person.rank?.split(' ')[0] ?? '')));
                return row;
            }),
        );
    };
    const byId = h('form', { className: 'by-id' }, id, h('button', { type: 'submit' }, t('picker.add_id')));
    byId.addEventListener('submit', async (event) => {
        event.preventDefault();
        const { status, body } = await api('POST', '/api/leadership/player', { uid: id.value.trim() });
        if (status !== 200) {
            message.textContent = errorText(body);
            message.hidden = false;
            return;
        }
        const { uid, name, avatar } = body.player;
        choose(uid, body.member ? null : { name, avatar });
    });
    search.addEventListener('input', fill);
    fill();
    openDialog(() => [
        h('h3', {}, seatName(seatId)),
        state.draft.seats[seatId] ? button(t('picker.clear', { name: nameOf(state.draft, state.draft.seats[seatId]) }), () => choose(null)) : null,
        byId,
        message,
        search,
        list,
    ].filter(Boolean));
}

/** For someone not placed yet: which seat they take. */
function pickSeat(uid) {
    openDialog(() => [
        h('h3', {}, nameOf(state.draft, uid)),
        h(
            'div',
            { className: 'people' },
            ...SEATS.map((seatId) =>
                button(seatTitle(state.draft, seatId), () => {
                    closeDialog();
                    change(seat(state.draft, seatId, uid));
                }, 'person'),
            ),
        ),
    ]);
}

/** A seat's columns and rows: the named positions and the R5 always, a further seat only while someone holds it. */
const usedSeats = (plan) => SEATS.filter((seatId) => plan.seats[seatId] || seatId === 'r5' || POSITIONS.includes(seatId));

/** A task's settings, and the part of every seat (the way to set them on a phone). */
function editTask(taskId) {
    openDialog(() => {
        const plan = state.draft;
        const group = plan.groups.find((one) => one.tasks.some((task) => task.id === taskId));
        const task = taskOf(plan, taskId);
        if (!task) return null;
        const lead = h('input', { type: 'checkbox', checked: task.lead });
        lead.addEventListener('change', () => change(updateTask(state.draft, taskId, { lead: lead.checked })));
        const positions = [['', t('task.no_position')], ...SEATS.map((seatId, i) => [seatId, FURTHER.includes(seatId) ? `${seatName(seatId)} ${i - POSITIONS.length}` : seatName(seatId)])];
        return [
            h('h3', {}, t('task.edit')),
            ...nameFields(t('task.name'), task, (name) => updateTask(state.draft, taskId, { name })),
            h('label', {}, t('task.group'), select(plan.groups.map((one) => [one.id, called(one)]), group.id, (id) => change(moveToGroup(state.draft, taskId, id)))),
            h('label', { className: 'check' }, lead, t('task.needs_lead')),
            h('label', {}, t('task.position'), select(positions, task.position ?? '', (seatId) => change(updateTask(state.draft, taskId, { position: seatId || null })))),
            h('h4', {}, t('task.who')),
            h(
                'div',
                { className: 'assign' },
                ...usedSeats(plan)
                    .filter((seatId) => plan.seats[seatId])
                    .flatMap((seatId) => {
                        const options = [['', t('part.none')], ...PARTS.map((part) => [part, t(`part.${part}`), part === 'lead' && task.position && task.position !== seatId])];
                        const pick = select(options, partOf(plan, task, seatId) ?? '', (part) => change(setPart(state.draft, taskId, seatId, part || null)));
                        pick.disabled = task.position === seatId;
                        return [h('span', {}, seatTitle(plan, seatId)), pick];
                    }),
            ),
            h(
                'div',
                { className: 'actions' },
                button(t('dialog.up'), () => change(moveTask(state.draft, taskId, -1))),
                button(t('dialog.down'), () => change(moveTask(state.draft, taskId, 1))),
                sureButton(t('dialog.delete'), t('dialog.delete_sure'), () => change(deleteTask(state.draft, taskId))),
            ),
        ];
    });
}

function editGroup(groupId) {
    openDialog(() => {
        const group = state.draft.groups.find((one) => one.id === groupId);
        if (!group) return null;
        return [
            h('h3', {}, t('group.edit')),
            ...nameFields(t('group.name'), group, (name) => renameGroup(state.draft, groupId, name)),
            h(
                'div',
                { className: 'actions' },
                button(t('dialog.up'), () => change(moveGroup(state.draft, groupId, -1))),
                button(t('dialog.down'), () => change(moveGroup(state.draft, groupId, 1))),
                sureButton(t('dialog.delete'), t('group.delete_sure', { n: group.tasks.length }), () => change(deleteGroup(state.draft, groupId))),
            ),
        ];
    });
}

// ---- the chart --------------------------------------------------------------------------------------------------

/** Lets a seat or a person not placed yet be dragged onto a seat. */
function draggable(node, uid) {
    node.draggable = true;
    node.addEventListener('dragstart', (event) => event.dataTransfer.setData('text/uid', uid));
}

function droppable(node, seatId) {
    node.addEventListener('dragover', (event) => {
        event.preventDefault();
        node.classList.add('over');
    });
    node.addEventListener('dragleave', () => node.classList.remove('over'));
    node.addEventListener('drop', (event) => {
        event.preventDefault();
        node.classList.remove('over');
        const uid = event.dataTransfer.getData('text/uid');
        if (uid) change(seat(state.draft, seatId, uid));
    });
}

function seatNode(plan, seatId) {
    const uid = plan.seats[seatId];
    const person = uid ? personOf(plan, uid) : null;
    const kind = seatId === 'r5' ? 'r5' : POSITIONS.includes(seatId) ? 'named' : 'further';
    const picture = person ? face(person) : h('span', { className: 'face empty' }, editing() ? '+' : '');
    const name = h('span', { className: 'seat-name', title: person?.name ?? '' }, person?.name ?? t('seat.empty'));
    const badge = kind === 'further' ? picture : h('span', { className: 'badge' }, h('img', { src: `assets/${seatId}.png`, alt: '' }), picture);
    const content = [
        badge,
        kind === 'further' ? null : h('span', { className: 'seat-title' }, seatName(seatId)),
        kind === 'named' ? name : h('span', { className: 'ribboned' }, h('img', { src: `assets/ribbon_${kind === 'r5' ? 'r5' : 'r4'}.png`, alt: kind === 'r5' ? 'R5' : 'R4' }), name),
        person?.left ? h('span', { className: 'left' }, t('seat.left')) : null,
    ].filter(Boolean);
    const className = `seat ${kind} ${seatId}`;
    if (!editing()) return h('div', { className }, ...content);
    const node = button('', () => pickPerson(seatId), className);
    node.title = seatTitle(plan, seatId);
    node.append(...content);
    if (uid) draggable(node, uid);
    droppable(node, seatId);
    return node;
}

function renderChart(plan) {
    const further = FURTHER.filter((seatId) => editing() || plan.seats[seatId]);
    el('chart').replaceChildren(
        h('div', { className: 'chart-row top' }, seatNode(plan, 'r5')),
        h('div', { className: 'chart-row' }, ...POSITIONS.map((seatId) => seatNode(plan, seatId))),
        ...(further.length ? [h('h3', { className: 'row-label' }, t('seat.further')), h('div', { className: 'chart-row' }, ...further.map((seatId) => seatNode(plan, seatId)))] : []),
    );
}

/** The alliance's R5 and R4s who don't sit anywhere yet (for the admin). */
function renderBench(plan) {
    const waiting = [...state.members.values()]
        .filter((person) => !person.left && /^R[45]/.test(person.rank ?? '') && !seatOf(plan, person.uid))
        .sort((a, b) => b.rank.slice(0, 2).localeCompare(a.rank.slice(0, 2)) || a.name.localeCompare(b.name)); // the R5 first
    el('bench').replaceChildren(
        ...(editing() && waiting.length
            ? [
                  h('h2', {}, t('bench.title')),
                  h(
                      'div',
                      { className: 'chips' },
                      ...waiting.map((person) => {
                          const chip = button('', () => pickSeat(person.uid), 'chip');
                          chip.append(face(person, 'small'), person.name, h('span', { className: 'muted' }, person.rank.slice(0, 2)));
                          draggable(chip, person.uid);
                          return chip;
                      }),
                  ),
              ]
            : []),
    );
}

// ---- the responsibilities ---------------------------------------------------------------------------------------

const MARKS = { lead: '★', team: '✓' };
const mark = (part) => h('span', { className: `mark ${part}`, title: t(`part.${part}`) }, MARKS[part]);

/** The position a task is tied to, and for the admin what is wrong with it. */
const flags = (plan, task) => [
    task.position ? h('span', { className: 'flag position' }, seatName(task.position)) : null,
    ...(editing() ? warnings(plan, task).map((code) => h('span', { className: 'flag warning' }, t(`warning.${code}`))) : []),
];

/** The name of a task with its flags; the admin opens its settings with it. */
function taskName(plan, task) {
    const name = editing() ? button(called(task), () => editTask(task.id), 'link') : h('span', {}, called(task));
    return h('div', { className: 'task-name' }, name, ...flags(plan, task));
}

function groupHead(group) {
    if (!editing()) return h('span', {}, called(group));
    return h(
        'div',
        { className: 'group-head' },
        button(called(group), () => editGroup(group.id), 'link'),
        button(t('task.add'), () => askTask(group), 'small-button'),
    );
}

/** The table the admin edits on a wide screen: the tasks down the side, the seats across. */
function matrix(plan) {
    const seats = usedSeats(plan);
    const head = h(
        'tr',
        {},
        h('th', { className: 'task' }, t('task.title')),
        ...seats.map((seatId) => {
            const uid = plan.seats[seatId];
            return h('th', { title: seatTitle(plan, seatId) }, uid ? face(personOf(plan, uid), 'small') : h('span', { className: 'small empty' }), h('span', { className: 'column-seat' }, seatName(seatId)), h('span', { className: 'column-name' }, uid ? nameOf(plan, uid) : '—'));
        }),
    );
    const rows = plan.groups.flatMap((group) => [
        h('tr', { className: 'group' }, h('td', { colSpan: seats.length + 1 }, groupHead(group))),
        ...group.tasks.map((task) =>
            h(
                'tr',
                {},
                h('td', { className: 'task' }, taskName(plan, task)),
                ...seats.map((seatId) => {
                    const part = partOf(plan, task, seatId);
                    // nobody to tap, or the lead the task's position gives
                    if (!plan.seats[seatId] || task.position === seatId) return h('td', { className: 'cell' }, part ? mark(part) : null);
                    const cell = button('', () => change(tapPart(state.draft, task.id, seatId)), 'cell-button');
                    cell.title = `${called(task)} · ${seatTitle(plan, seatId)}`;
                    cell.append(part ? mark(part) : h('span', { className: 'add' }, '+'));
                    return h('td', { className: 'cell' }, cell);
                }),
            ),
        ),
    ]);
    return h('div', { className: 'matrix' }, h('table', {}, h('thead', {}, head), h('tbody', {}, ...rows)));
}

/** Who to ask about a task, then who helps. */
function team(plan, task) {
    const parts = partsOf(plan, task);
    const people = PARTS.flatMap((part) =>
        parts[part].map((seatId) => {
            const person = personOf(plan, plan.seats[seatId]);
            return h('span', { className: `chip ${part}`, title: t(`part.${part}`) }, face(person, 'small'), part === 'lead' ? mark(part) : null, person.name);
        }),
    );
    return people.length ? h('div', { className: 'chips' }, ...people) : h('p', { className: 'muted nobody' }, t('task.nobody'));
}

/** A card per task: what members see, and the admin on a phone. */
function cards(plan, className) {
    return h(
        'div',
        { className },
        ...plan.groups.flatMap((group) => [
            h('h3', {}, groupHead(group)),
            h('div', { className: 'task-grid' }, ...group.tasks.map((task) => h('article', { className: 'task-card' }, taskName(plan, task), team(plan, task)))),
        ]),
    );
}

function renderTasks(plan) {
    const hint = h('p', { className: 'muted' }, t(editing() ? 'task.tap_hint' : 'task.hint'));
    el('tasks').replaceChildren(
        h('h2', {}, t('task.heading')),
        ...(!plan.groups.length
            ? [h('p', { className: 'muted' }, t('task.none'))]
            : editing()
              ? [hint, matrix(plan), cards(plan, 'task-cards for-phone')]
              : [hint, cards(plan, 'task-cards')]),
    );
}

// ---- the page ---------------------------------------------------------------------------------------------------

function renderToolbar() {
    if (!state.admin) return;
    const changed = !state.published || !samePlan(state.draft, state.published);
    const status = state.preview ? 'toolbar.previewing' : !state.published ? 'toolbar.never' : changed ? 'toolbar.changed' : 'toolbar.same';
    const publishButton = button(t('toolbar.publish'), publish, 'primary');
    publishButton.disabled = !changed;
    const preview = button(t(state.preview ? 'toolbar.back' : 'toolbar.preview'), () => {
        state.preview = !state.preview;
        render();
    });
    preview.disabled = !state.published;
    el('toolbar').replaceChildren(
        h('span', { className: changed && !state.preview ? 'status changed' : 'status' }, t(status)),
        ...(state.preview
            ? [preview]
            : [
                  publishButton,
                  changed && state.published ? sureButton(t('toolbar.discard'), t('toolbar.discard_sure'), discard) : null,
                  preview,
                  button(t('group.add'), () => askText(t('group.add'), '', (name) => change(addGroup(state.draft, name)), { placeholder: t('group.name') })),
                  button(t('list.add'), () => askText(t('list.add'), '', (text) => change(addList(state.draft, text)), { rows: 12, hint: t('list.hint'), placeholder: t('list.example') })),
              ].filter(Boolean)),
    );
}

function render(redraw = true) {
    renderToolbar();
    if (!state.admin && !state.published) {
        el('chart').replaceChildren(h('p', { className: 'muted' }, t('nothing')));
        return;
    }
    const plan = shown();
    renderChart(plan);
    renderBench(plan);
    renderTasks(plan);
    if (redraw) drawDialog();
}

async function load() {
    const { status, body } = await api('GET', state.admin ? '/api/leadership/draft' : '/api/leadership/view');
    if (status !== 200) {
        if (status !== 401 && status !== 403) notice(errorText(body));
        return;
    }
    state.members = new Map(body.members.map((person) => [person.uid, person]));
    state.published = body.published;
    state.draft = body.draft ?? null;
    render();
}

async function start() {
    const [texts, site, auth] = await Promise.all([loadTexts(), siteConfig(), authAnswer()]);
    t = texts.t;
    lang = texts.lang;
    document.documentElement.lang = texts.lang;
    document.title = t('title', site);
    el('title').textContent = t('title', site);
    state.admin = auth.body.level === 'admin';
    el('dialog').addEventListener('close', () => (state.dialog = null));
    el('dialog').addEventListener('click', (event) => {
        if (event.target === el('dialog')) closeDialog(); // a click beside it
    });
    if (auth.body.level === 'admin') await load();
}

start();
