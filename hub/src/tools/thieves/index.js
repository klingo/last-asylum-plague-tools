/**
 * Thief Hunt, shown by `public/thieves/`: the thieves on the map of the player's own home server that are not gone yet, soonest to
 * go first (`GET /api/thieves/list`), and the tag of the player's own alliance, from their last refreshed profile. There is no server
 * to pick: the server is the kingdom of the player's own profile (`homeServer` in `../../base.js`).
 *
 * The thieves come from the tracker's key API, kept like the Pumpkin Caravans' views (`handleView` in `../caravans/index.js`: the
 * same cache, budget and rules, only the filtered answer is kept). They are read together with the visitors of the same map (`HOME_VIEW`, one
 * request), so Thief Hunt and Alliances & Visitors always show the same scan. The alliance tag is the one the Plunder Watch keeps (`baseOf`: refreshed
 * by its daily run and its refresh button), so the page's idea of "our alliance" follows the player's own profile. It is added to every
 * answer outside the cache, as the cache is shared by everybody. The player's base (where they live) is private: only the admin password
 * gets it, the view password (the alliance) and the action password see the thieves with the tag and nothing of where the base is. The view password only reads
 * the kept map: the automatic scans and the button are the action password's (`../caravans/index.js`).
 *
 * The view password also gets no place and owner of a thief that turned fair game less than `REVEAL_DELAY_MS` ago or is still
 * reserved (`withholdRecent` in `thieves.js`); its answer says so with `revealAfterMs`, which no higher password's has. The kept
 * view is the whole one: what a request may see is decided here, for each answer.
 */
import { ACTION, ADMIN, VIEW, levelOfRequest } from '../../auth.js';
import { baseOf, homeServer } from '../../base.js';
import { fail, json } from '../../http.js';
import { HOME_VIEW, handleView } from '../caravans/index.js';
import { FAIR_GAME_MS, NO_ALLIANCE_RESERVED_MS, REVEAL_DELAY_MS, withFairAt, withIds, withholdRecent } from './thieves.js';

export const levelFor = () => VIEW;

/** `/api/thieves/<path>`. */
export async function handle(request, env, path, now = new Date()) {
    if (request.method !== 'GET' || path !== '/list') return fail('not_found', 404);
    const kid = await homeServer(env);
    if (kid === null) return fail('not_configured', 500);
    const response = await handleView('thieves', HOME_VIEW, kid, env, now);
    if (!response.ok) return response;
    const base = await baseOf(env);
    const level = await levelOfRequest(request, env);
    const me = base && (level >= ADMIN ? base : { tag: base.tag });
    const found = await response.json();
    const thieves = withFairAt(withIds(found.thieves));
    // the rule's figures are for the page's text; they are added here, not kept with the view, so a kept one never has old ones
    const answer = { ...found, fairGameMs: FAIR_GAME_MS, noAllianceReservedMs: NO_ALLIANCE_RESERVED_MS, me };
    if (level >= ACTION) return json({ ...answer, thieves });
    return json({ ...answer, thieves: withholdRecent(thieves, found.serverMs), revealAfterMs: REVEAL_DELAY_MS });
}
