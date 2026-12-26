import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { addList, SEATS, POSITIONS, PARTS, seat } from '../../public/leadership/plan.js';
import { lookup } from '../../public/shell/i18n.js';
import { putDoc } from '../../src/db.js';
import { ACTION, ADMIN, call, isolate, makeEnv } from '../helpers.js';

isolate();

const LEADER = '111111111';
const OFFICER = '222222222';
const GONE = '444444444';

/** The squad snapshot of the database: a leader, an officer and someone who left. */
async function env(extra) {
    const e = makeEnv(extra);
    const file = (uid, name, rank, day) => ({ uid: Number(uid), name, rank, avatar_url: `https://x/${uid}.jpg`, names: [[day, name]], days: [[day, []]] });
    await putDoc(e.DB, 'squad_players', LEADER, file(LEADER, 'Lead', 'R5', '2026-12-08'));
    await putDoc(e.DB, 'squad_players', OFFICER, file(OFFICER, 'Officer', 'R4 · Recruiter', '2026-12-08'));
    await putDoc(e.DB, 'squad_players', GONE, file(GONE, 'Gone', 'R4', '2026-12-01'));
    await putDoc(e.DB, 'squads', 'meta', { date: '2026-12-08' });
    return e;
}

const api = (e, method, path, body, password = ADMIN) => call(e, `/api/leadership${path}`, { method, body, password });

test('a new draft has the alliance’s R5 seated and the people of the squad snapshot', async () => {
    const { body } = await api(await env(), 'GET', '/draft');
    assert.deepEqual([body.draft.version, body.draft.seats.r5, body.draft.groups, body.published], [0, LEADER, [], null]);
    assert.deepEqual(
        body.members.map((m) => [m.name, m.rank, m.left, m.avatar]).sort(),
        [['Gone', 'R4', true, `https://x/${GONE}.jpg`], ['Lead', 'R5', false, `https://x/${LEADER}.jpg`], ['Officer', 'R4 · Recruiter', false, `https://x/${OFFICER}.jpg`]],
    );
});

test('the view route hands out what is published, to the admin only', async () => {
    const e = await env();
    assert.equal((await api(e, 'GET', '/view', undefined, ACTION)).status, 403);
    let { body } = await api(e, 'GET', '/view');
    assert.equal(body.published, null);
    const draft = seat((await api(e, 'GET', '/draft')).body.draft, 'recruiter', OFFICER);
    const saved = await api(e, 'PUT', '/draft', { plan: draft });
    assert.deepEqual([saved.status, saved.body.draft.version, saved.body.draft.seats.recruiter], [200, 1, OFFICER]);
    assert.equal((await api(e, 'GET', '/view')).body.published, null);
    assert.equal((await api(e, 'POST', '/publish')).status, 200);
    ({ body } = await api(e, 'GET', '/view'));
    assert.equal(body.published.seats.recruiter, OFFICER);
});

test('a draft saved from a stale copy is refused, and so is what is no plan', async () => {
    const e = await env();
    const { draft } = (await api(e, 'GET', '/draft')).body;
    assert.equal((await api(e, 'PUT', '/draft', { plan: draft })).status, 200);
    const again = await api(e, 'PUT', '/draft', { plan: draft });
    assert.deepEqual([again.status, again.body.error], [409, 'stale']);
    const bad = await api(e, 'PUT', '/draft', { plan: { seats: { r5: 'x' }, groups: [] } });
    assert.deepEqual([bad.status, bad.body.error], [400, 'invalid']);
    assert.equal((await api(e, 'PUT', '/draft', 'oops')).status, 400);
});

test('discarding goes back to the published plan, or to a new one, and a stale page cannot undo it', async () => {
    const e = await env();
    let { draft } = (await api(e, 'GET', '/draft')).body;
    ({ draft } = (await api(e, 'PUT', '/draft', { plan: addList(draft, 'G\nTask') })).body);
    const back = (await api(e, 'DELETE', '/draft')).body.draft;
    assert.deepEqual([back.groups, back.seats.r5, back.version], [[], LEADER, 2]);
    assert.equal((await api(e, 'PUT', '/draft', { plan: draft })).status, 409);
    await api(e, 'PUT', '/draft', { plan: addList(back, 'Kept\nTask') });
    await api(e, 'POST', '/publish');
    const changed = (await api(e, 'GET', '/draft')).body.draft;
    await api(e, 'PUT', '/draft', { plan: { ...changed, groups: [] } });
    assert.equal((await api(e, 'DELETE', '/draft')).body.draft.groups[0].name, 'Kept');
});

test('a member is found by id without asking the tracker', async () => {
    const e = await env();
    globalThis.fetch = async () => assert.fail('the tracker was asked');
    const { body } = await api(e, 'POST', '/player', { uid: ` ${OFFICER} ` });
    assert.deepEqual(body, { player: { uid: OFFICER, name: 'Officer', avatar: `https://x/${OFFICER}.jpg` }, member: true });
});

test('someone who is not in the list is asked of the tracker once, with one key request', async () => {
    const e = await env();
    const asked = [];
    globalThis.fetch = async (url) => {
        asked.push(new URL(url).pathname);
        return new Response(JSON.stringify({ uid: 999999999, nick: 'Newcomer', avatar_url: 'https://x/new.jpg' }));
    };
    const first = await api(e, 'POST', '/player', { uid: '999999999' });
    assert.deepEqual(first.body, { player: { uid: '999999999', name: 'Newcomer', avatar: 'https://x/new.jpg' }, member: false });
    await api(e, 'POST', '/player', { uid: '999999999' });
    assert.deepEqual(asked, ['/v1/players/999999999']);
});

test('adding by id says what went wrong', async () => {
    const e = await env();
    for (const uid of ['', 'abc', '12', undefined]) assert.equal((await api(e, 'POST', '/player', { uid })).body.error, 'bad_id');
    for (const [status, error] of [[404, 'not_found'], [502, 'lookup_failed'], [429, 'tracker_limit']]) {
        globalThis.fetch = async () => new Response('{}', { status });
        const answer = await api(await env(), 'POST', '/player', { uid: '999999999' });
        assert.equal(answer.body.error, error);
        assert.equal(answer.body.upstream, status === 404 ? undefined : status);
    }
    assert.equal((await api(await env({ PRO_DAILY_BUDGET: 0 }), 'POST', '/player', { uid: '999999999' })).body.error, 'keys_used_up');
});

test('the page has a text for every error and for what it makes of a seat, a part and a warning; its pictures exist', () => {
    const read = (file) => readFileSync(new URL(`../../public/leadership/${file}`, import.meta.url), 'utf8');
    const english = JSON.parse(read('i18n/en.json'));
    const source = readFileSync(new URL('../../src/tools/leadership/index.js', import.meta.url), 'utf8');
    const used = new Set([...read('app.js').matchAll(/\bt\('([\w.]+)'/g)].map((m) => m[1]));
    for (const [, name] of source.matchAll(/fail\('(\w+)'/g)) if (name !== 'not_found') used.add(`error.${name}`);
    for (const name of ['not_found', 'network', 'unauthorized', 'forbidden', 'too_many', 'generic']) used.add(`error.${name}`);
    for (const seatId of ['r5', 'r4', ...POSITIONS]) used.add(`seat.${seatId}`);
    for (const part of [...PARTS, 'none']) used.add(`part.${part}`);
    for (const key of ['hint', 'tap_hint']) used.add(`task.${key}`);
    for (const code of ['no_lead', 'empty_seat', 'unseated']) used.add(`warning.${code}`);
    for (const key of ['same', 'changed', 'never', 'previewing']) used.add(`toolbar.${key}`);
    for (const key of used) assert.notEqual(lookup(english, key), undefined, key);
    assert.equal(SEATS.length, 9);
    for (const picture of ['r5', ...POSITIONS, 'ribbon_r4', 'ribbon_r5']) assert.ok(existsSync(new URL(`../../public/leadership/assets/${picture}.png`, import.meta.url)), picture);
});
