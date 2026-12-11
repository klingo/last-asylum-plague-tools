/**
 * The alliance's new leadership ("SoIM 2.0"), shown by `public/leadership/`: one R5, up to eight R4s and who takes which
 * responsibility (the plan and its rules: public/leadership/plan.js).
 *
 * Two documents, `documents` 'leadership' / 'draft' and 'published'. The admin (action password) works on the draft and
 * publishes it; `GET /view` hands the published one to the exclusive password. The people come from the squad snapshot
 * (`squad_players`, read twice a day), so showing them costs no tracker request; `POST /player` looks one up by id, which
 * asks the tracker (one request of a key) only for someone who isn't in that list.
 *
 * Routes below `/api/leadership`: `GET /view` (exclusive); everything else the action password: `GET /draft`,
 * `PUT /draft` (409 `stale` when the draft was saved elsewhere meanwhile), `POST /publish`, `DELETE /draft` (back to the
 * published one) and `POST /player { uid }`.
 */
import { emptyPlan, seat, validPlan } from '../../../public/leadership/plan.js';
import { ACTION, EXCLUSIVE } from '../../auth.js';
import { getDoc, getTexts, putDoc } from '../../db.js';
import { fail, json } from '../../http.js';
import { askApi } from '../../tracker/index.js';

/** How old a profile another tool read is still used when someone is added by id (ms). */
const MAX_AGE = 60 * 60_000;

/**
 * Everyone the squad snapshot knows: `{ uid, name, avatar, rank, left }`, `left` for one who wasn't on the newest roster.
 */
export async function members(env) {
    const rows = await getTexts(env.DB, 'squad_players', 'squads');
    const meta = rows.find((row) => row.tool === 'squads' && row.id === 'meta');
    const date = meta ? JSON.parse(meta.json).date : null;
    return rows
        .filter((row) => row.tool === 'squad_players')
        .map((row) => {
            const file = JSON.parse(row.json);
            return { uid: String(file.uid), name: file.name, avatar: file.avatar_url ?? null, rank: file.rank ?? null, left: file.days.at(-1)?.[0] !== date };
        });
}

/** What a new plan starts as: empty, with the alliance's R5 seated. */
function newPlan(people) {
    const leader = people.find((person) => !person.left && person.rank?.startsWith('R5'));
    return leader ? seat(emptyPlan(), 'r5', leader.uid) : emptyPlan();
}

const published = (env) => getDoc(env.DB, 'leadership', 'published');

/** The draft as stored; before the first one the published plan, and before that a new one. */
const draftOf = async (env, people) => (await getDoc(env.DB, 'leadership', 'draft')) ?? (await published(env)) ?? newPlan(people);

async function saveDraft(request, env) {
    const body = await request.json().catch(() => null);
    const plan = validPlan(body?.plan);
    if (!plan) return fail('invalid', 400);
    const current = await draftOf(env, await members(env));
    if (plan.version !== current.version) return fail('stale', 409);
    const draft = { ...plan, version: current.version + 1 };
    await putDoc(env.DB, 'leadership', 'draft', draft);
    return json({ draft });
}

async function discardDraft(env) {
    const people = await members(env);
    const before = await draftOf(env, people);
    const back = (await published(env)) ?? newPlan(people);
    // the version moves on, so a page that still holds the discarded draft can't bring it back
    const draft = { ...back, version: before.version + 1 };
    await putDoc(env.DB, 'leadership', 'draft', draft);
    return json({ draft });
}

async function publish(env) {
    const draft = await draftOf(env, await members(env));
    await putDoc(env.DB, 'leadership', 'draft', draft);
    await putDoc(env.DB, 'leadership', 'published', draft);
    return json({ published: draft });
}

/** `{ player: { uid, name, avatar }, member }` for an id: from the member list, else from the tracker. */
async function findPlayer(request, env, now) {
    const body = await request.json().catch(() => null);
    const uid = String(body?.uid ?? '').trim();
    if (!/^\d{6,20}$/.test(uid)) return fail('bad_id', 400);
    const known = (await members(env)).find((person) => person.uid === uid);
    if (known) return json({ player: { uid, name: known.name, avatar: known.avatar }, member: true });
    const [result] = await askApi(env, [`/v1/players/${uid}`], { maxAge: MAX_AGE, now });
    if (!result) return fail('keys_used_up', 502); // no key had a request left: nothing was sent
    if (result.status === 404) return fail('not_found', 404);
    if (!result.ok) return fail(result.status === 429 ? 'tracker_limit' : 'lookup_failed', 502, { upstream: result.status });
    const name = result.body.nick ?? result.body.nick_name ?? uid;
    return json({ player: { uid, name, avatar: result.body.avatar_url ?? null }, member: false });
}

/** The level a route needs. */
export const levelFor = (method, path) => (method === 'GET' && path === '/view' ? EXCLUSIVE : ACTION);

/** `/api/leadership/<path>`. */
export async function handle(request, env, path, now = new Date()) {
    const method = request.method;
    if (method === 'GET' && path === '/view') return json({ published: await published(env), members: await members(env) });
    if (method === 'GET' && path === '/draft') {
        const people = await members(env);
        return json({ draft: await draftOf(env, people), published: await published(env), members: people });
    }
    if (method === 'PUT' && path === '/draft') return saveDraft(request, env);
    if (method === 'DELETE' && path === '/draft') return discardDraft(env);
    if (method === 'POST' && path === '/publish') return publish(env);
    if (method === 'POST' && path === '/player') return findPlayer(request, env, now);
    return fail('not_found', 404);
}
