/**
 * The maps of the tracker, `/api/map/<path>`: the follow and start of a server's scan (`GET` / `POST /update`, `scans.js`), and what the pages built on the map import from here: the one read of a
 * map (`view.js`: `HOME_VIEW`, `handleView`, `readView`, `viewAfterScan`) and the scans Player Watch's cron makes (`scanForWatch`). Which keys may do what is `keys.js`; the counts of the day's calls `usage.js`.
 */
import { ACTION, PUBLIC } from '../../auth.js';
import { baseOf, homeServerOf } from '../../base.js';
import { fail } from '../../http.js';
import { offered } from '../../../public/caravans/servers.js';
import { parseKid } from './map.js';
import { handleUpdate, scanForWatch } from './scans.js';
import { HOME_VIEW, handleView, readView, viewAfterScan } from './view.js';

export { HOME_VIEW, handleView, readView, scanForWatch, viewAfterScan };

/** Starting a scan by the button is the action password's (and so are the automatic scans, see `handleUpdate`); following one is public. */
export const levelFor = (method, path) => (method === 'POST' && path === '/update' ? ACTION : PUBLIC);

/** `/api/map/<path>`: `/update`, GET (follow) and POST (start). */
export async function handle(request, env, path, now = new Date()) {
    if (path !== '/update' || (request.method !== 'GET' && request.method !== 'POST')) return fail('not_found', 404);
    const kid = parseKid(new URL(request.url).searchParams.get('kid'));
    const home = homeServerOf(await baseOf(env), env);
    if (kid === null || !offered('update', kid, home, now.getTime())) return fail('server_not_offered', 400);
    return handleUpdate(request, env, kid, home, now);
}
