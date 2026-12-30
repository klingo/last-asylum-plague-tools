/**
 * The world ranks, shown by `public/ranks/` and the squad ranking's player details: `GET /api/ranks/latest` (public) hands out the
 * newest sweep as it is stored (`null` before the first one), `GET /api/ranks/history` every kept day's ranks, oldest first. Both
 * are put together as text: nothing is parsed. The files are written by job.js.
 */
import { PUBLIC } from '../../auth.js';
import { getTexts } from '../../db.js';
import { CACHED, fail, json } from '../../http.js';

export const levelFor = () => PUBLIC;

/** `/api/ranks/<path>`. */
export async function handle(request, env, path) {
    if (request.method !== 'GET') return fail('not_found', 404);
    if (path === '/latest') return json((await getTexts(env.DB, 'world_ranks'))[0]?.json ?? 'null', 200, CACHED);
    if (path === '/history') {
        const days = (await getTexts(env.DB, 'world_rank_days')).map((row) => `{"date":${JSON.stringify(row.id)},"ranks":${row.json}}`);
        return json(`{"days":[${days.join(',')}]}`, 200, CACHED);
    }
    return fail('not_found', 404);
}
