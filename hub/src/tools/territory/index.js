/**
 * The Territory Plan, shown by `public/territory/`: who holds each city and stronghold of the home server's Frozen Era map, and what our alliance
 * plans to take next and to give up, in steps (the rules: `public/territory/plan.js`).
 *
 * Two parts. The map: `GET /api/territory/map` is the home view of the shared map read (`HOME_VIEW` in `../map/index.js`, the layers `mechs` and `royal_city`,
 * kept and refreshed like the Thief Hunt's and the Visitors', so it costs no request of its own; the scans are Player Watch's cron's, and the button of
 * `shell/map-update.js` starts one early; the page follows them with `GET /api/map/update?auto=0`, which never starts one). The state: one document, `documents` 'territory' / 'state' = `{ version, owners, steps }`, with `owners` the holders
 * the admin set by hand for the tiles the tracker's map doesn't list (`{ "x:y": alliance id }`: the tracker's alliance id, not the tag, which changes when an alliance renames itself) (while the tracker's `mechs` list is empty that is all of them) and
 * `steps` the plan, 1 to 10 steps of `{ take, release }`, one on top of the other (a document saved before the steps, `{ take, release }`, reads as step 1). The map and the hand-made `owners` are public (the page shows the map and its table to everybody); the plan's `steps` are for the view password and up (everybody else gets `steps: []`); only the admin password writes it: `PUT /state` with the whole document
 * and the `version` it was read at (409 `stale` when it was saved elsewhere meanwhile, as the leadership draft does).
 *
 * The changes: `GET /api/territory/changes` is `{ changes, truncated }`, the newest 2000 ownership changes (`changes.js`: found by comparing two reads of the map, dated by the two scans they fall between, all kept for good; public like the map): the Recent changes card shows the newest 50, the map history slider replays all of them.
 *
 * Routes below `/api/territory`: `GET /map`, `GET /changes`, `GET /state` (`{ state, alliance }`, our alliance being `ALLIANCE` of wrangler.toml) and `PUT /state { state }`.
 */
import { ADMIN, PUBLIC, VIEW, levelOfRequest } from '../../auth.js';
import { homeServer } from '../../base.js';
import { getDoc, putDoc } from '../../db.js';
import { CACHED, fail, json } from '../../http.js';
import { HOME_VIEW, handleView } from '../map/index.js';
import { readChanges } from './changes.js';
import { emptyState, validState } from '../../../public/territory/plan.js';

export const levelFor = (method) => (method === 'PUT' ? ADMIN : PUBLIC);

/** The stored document; before the first save, or if the stored one is broken, an empty one. */
const stored = async (env) => validState(await getDoc(env.DB, 'territory', 'state')) ?? emptyState();

async function save(request, env) {
    const body = await request.json().catch(() => null);
    const state = validState(body?.state);
    if (!state) return fail('invalid', 400);
    const current = await stored(env);
    if (state.version !== current.version) return fail('stale', 409);
    const saved = { ...state, version: current.version + 1 };
    await putDoc(env.DB, 'territory', 'state', saved);
    return json({ state: saved });
}

/** `/api/territory/<path>`. */
export async function handle(request, env, path, now = new Date()) {
    if (request.method === 'GET' && path === '/map') {
        const kid = await homeServer(env);
        return kid === null ? fail('not_configured', 500) : handleView('territory', HOME_VIEW, kid, env, now);
    }
    if (request.method === 'GET' && path === '/changes') return json(await readChanges(env), 200, CACHED);
    if (request.method === 'GET' && path === '/state') {
        const doc = await stored(env);
        const state = (await levelOfRequest(request, env)) >= VIEW ? doc : { ...doc, steps: [] }; // the plan is for the view password and up, the owners the map shows are everybody's
        return json({ state, alliance: env.ALLIANCE });
    }
    if (request.method === 'PUT' && path === '/state') return save(request, env);
    return fail('not_found', 404);
}
