/**
 * Thieves Watch, shown by `public/thieves/`: the thieves on the map of the player's own home server that are not gone yet, soonest to
 * go first (`GET /api/thieves/list`), and the tag of the player's own alliance, from their last refreshed profile. There is no server
 * to pick: the server is the kingdom of the player's own profile (`homeServer` in `../../base.js`).
 *
 * The thieves come from the tracker's key API, kept like the Pumpkin Caravans' views (`handleView` in `../caravans/index.js`: the
 * same cache, budget and rules, only the filtered answer is kept). The alliance tag is the one the Plunder Watch keeps (`baseOf`: refreshed
 * by its daily run and its refresh button), so the page's idea of "our alliance" follows the player's own profile. It is added to every
 * answer outside the cache, as the cache is shared by everybody. The player's base (where they live) is private: only the admin password
 * gets it, the action password (close friends) sees the thieves with the tag and nothing of where the base is.
 */
import { ACTION, ADMIN, levelOfRequest } from '../../auth.js';
import { baseOf, homeServer } from '../../base.js';
import { fail, json } from '../../http.js';
import { handleView } from '../caravans/index.js';
import { findThieves } from './thieves.js';

const VIEW = { layers: 'thieves', build: findThieves, log: (found) => `${found.thieves.length} thieves of ${found.total} on the map` };

export const levelFor = () => ACTION;

/** `/api/thieves/<path>`. */
export async function handle(request, env, path, now = new Date()) {
    if (request.method !== 'GET' || path !== '/list') return fail('not_found', 404);
    const kid = await homeServer(env);
    if (kid === null) return fail('not_configured', 500);
    const response = await handleView('thieves', VIEW, kid, env, now);
    if (!response.ok) return response;
    const base = await baseOf(env);
    const me = base && ((await levelOfRequest(request, env)) >= ADMIN ? base : { tag: base.tag });
    return json({ ...(await response.json()), me });
}
