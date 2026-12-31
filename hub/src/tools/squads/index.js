/**
 * The squad ranking, shown by `public/squads/`: `GET /api/squads/data` (public) hands out the players' files (the last `HISTORY_DAYS`
 * days of every player who has one, built from the tables by store.js, which keeps every day for good) and the newest run's `meta`; the
 * page turns them into the ranking (public/squads/table.js). The tables are written by job.js.
 */
import { HISTORY_DAYS, STALE_SQUAD_DAYS } from '../../../public/squads/config.js';
import { PUBLIC } from '../../auth.js';
import { CACHED, fail, json } from '../../http.js';
import { playerFiles } from './store.js';

export const levelFor = () => PUBLIC;

/** `/api/squads/<path>`. The answer is put together as text: the meta is not parsed here. */
export async function handle(request, env, path) {
    if (request.method !== 'GET' || path !== '/data') return fail('not_found', 404);
    // the run's meta, not the working state of a running snapshot (`squads` / `job`)
    const meta = await env.DB.prepare("SELECT json, json_extract(json, '$.date') AS date FROM documents WHERE tool = 'squads' AND id = 'meta'").first();
    const players = meta?.date ? await playerFiles(env.DB, meta.date) : [];
    return json(
        `{"alliance":${JSON.stringify(env.ALLIANCE ?? null)},"staleDays":${STALE_SQUAD_DAYS},"historyDays":${HISTORY_DAYS},` +
            `"meta":${meta?.json ?? 'null'},"players":[${players.join(',')}]}`,
        200,
        CACHED,
    );
}
