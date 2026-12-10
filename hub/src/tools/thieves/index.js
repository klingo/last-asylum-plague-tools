/**
 * Thieves Watch, shown by `public/thieves/`: the thieves on the map of the player's own home server that are not gone yet, soonest to
 * go first (`GET /api/thieves/list`), and the player's own base with the alliance tag of their last refreshed profile. There is no server
 * to pick: the server is the kingdom of the player's own profile (`homeServer` in `../../base.js`).
 *
 * The thieves come from the tracker website's map, kept like the Pumpkin Caravans' view (`handleView` in `../caravans/index.js`: the
 * same cache, the same rules, only the filtered answer is kept). The base is the one the Plunder Watch keeps (`baseOf`: refreshed by its
 * daily run and its refresh button), so the page's idea of "our alliance" follows the player's own profile: whoever moves to another
 * alliance sees that one's thieves as their own after the next refresh. It is added to every answer outside the cache, as the cache is
 * shared by everybody.
 *
 * The base is private (it is where the player lives), so every route needs the action password, like the Plunder Watch.
 */
import { ACTION } from '../../auth.js';
import { baseOf, homeServer } from '../../base.js';
import { fail, json } from '../../http.js';
import { handleView } from '../caravans/index.js';
import { findThieves } from './thieves.js';

const VIEW = { build: findThieves, log: (found) => `${found.thieves.length} thieves of ${found.total} on the map` };

export const levelFor = () => ACTION;

/** `/api/thieves/<path>`. */
export async function handle(request, env, path, now = new Date()) {
    if (request.method !== 'GET' || path !== '/list') return fail('not_found', 404);
    const kid = await homeServer(env);
    if (kid === null) return fail('not_configured', 500);
    const response = await handleView('thieves', VIEW, kid, request, env, now);
    if (!response.ok) return response;
    return json({ ...(await response.json()), me: await baseOf(env) });
}
