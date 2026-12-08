/**
 * The squad ranking, shown by `public/squads/`: `GET /api/squads/data` (public) hands out every player's file as it is
 * stored and the newest run's `meta`; the page turns them into the ranking (public/squads/table.js), which is more work
 * than a free Worker's CPU time allows. The files are written by job.js.
 */
import { HISTORY_DAYS, STALE_SQUAD_DAYS } from '../../../public/squads/config.js';
import { PUBLIC } from '../../auth.js';
import { getTexts } from '../../db.js';
import { fail, json } from '../../http.js';

export const levelFor = () => PUBLIC;

/** `/api/squads/<path>`. The answer is put together as text: no file is parsed here. */
export async function handle(request, env, path) {
    if (request.method !== 'GET' || path !== '/data') return fail('not_found', 404);
    const rows = await getTexts(env.DB, 'squad_players', 'squads');
    const meta = rows.find((row) => row.tool === 'squads' && row.id === 'meta')?.json ?? 'null';
    const players = rows.filter((row) => row.tool === 'squad_players').map((row) => row.json);
    return json(
        `{"alliance":${JSON.stringify(env.ALLIANCE ?? null)},"staleDays":${STALE_SQUAD_DAYS},"historyDays":${HISTORY_DAYS},` +
            `"meta":${meta},"players":[${players.join(',')}]}`,
    );
}
