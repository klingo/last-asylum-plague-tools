/**
 * The daily run of Caravan Rides (cron.js, 02:34 UTC): reads our alliance's caravan trips from the tracker's history route and keeps them for good
 * (`caravan-rides.js`; the tracker itself only keeps 30 days).
 *
 *   1. our alliance's id: the roster the squad job reads (`/v1/alliances/<SERVER>/<ALLIANCE>`, the same path, so it is mostly the cached one and free)
 *   2. `/v1/alliances/<id>/caravans/history?limit=<PAGE_SIZE>`, newest first, page after page through `next_before` (`MAX_PAGES`), each page written
 *      as soon as it is read. Normally `since` the last `LOOKBACK_DAYS` days: a trip's plunders are only complete some time after it, so the last days are
 *      read again each day and replace what was stored. The first run (no `backfilled` mark yet) asks for everything the tracker has, and the mark is
 *      set only once the last page was read, so a run that stopped (a crash, a page limit) tries the whole thing again the next day.
 *
 * A request each (no key left: nothing is sent); the answers are not kept in the tracker cache (`keep: false`). A free Worker has 10 ms of CPU per run and a
 * page of trips is a lot of JSON: the pages are small, and the first run is the one to watch in Observability. Returns what `cron.js` keeps of a run:
 * `{ ok, read, pages }`, with `error` where it stopped (`pro_required`, `tracker_<status>`, `no_alliance`, `upstream_changed`, `more_pages`).
 */
import { getDoc, putDoc } from '../../db.js';
import { errorCodeOf } from '../../tracker/client.js';
import { askApi } from '../../tracker/index.js';
import { keysOf } from '../../tracker/keys.js';
import { readHistory, rideStatements } from './caravan-rides.js';

export const LOOKBACK_DAYS = 3;
export const PAGE_SIZE = 25;
export const MAX_PAGES = 8;
/** How old a cached roster still counts (the squad job reads one at 09:00 and 21:00 UTC). */
const ROSTER_MAX_AGE = 20 * 3_600_000;
/** Statements per `batch()`: a batch is one query of the run's 50 whatever its size, but not an unlimited one. */
const CHUNK = 100;

/** Our alliance's id from its roster (`union_id` at the top of the answer; the members' `aid` is read too), or null. */
export function allianceIdOf(roster) {
    const id = roster?.union_id ?? roster?.members?.find((member) => Number.isInteger(member?.aid))?.aid;
    return Number.isInteger(id) ? id : null;
}

/** Why an answer isn't a good one, as the code the admin page shows: the tracker's own (`pro_required`), else its status. */
const errorOf = (result) => (result === null ? 'tracker_429' : (errorCodeOf(result.body) ?? `tracker_${result.status}`)); // null: no key had a request left

async function keepAll(db, rides) {
    const statements = rides.flatMap((ride) => rideStatements(db, ride));
    for (let i = 0; i < statements.length; i += CHUNK) await db.batch(statements.slice(i, i + CHUNK));
}

export async function fetchRides(env, now = new Date()) {
    if (!keysOf(env).length) return { ok: false, error: 'no_key' };
    const [roster] = await askApi(env, [`/v1/alliances/${Number(env.SERVER)}/${encodeURIComponent(env.ALLIANCE)}`], { maxAge: ROSTER_MAX_AGE, fresh: false, now });
    if (!roster?.ok) return { ok: false, error: errorOf(roster) };
    const alliance = allianceIdOf(roster.body);
    if (alliance === null) return { ok: false, error: 'no_alliance' };

    const done = (await getDoc(env.DB, 'caravan_rides', 'job'))?.backfilled === true;
    const since = done ? Math.floor(now.getTime() / 1000) - LOOKBACK_DAYS * 86_400 : null;
    let before = null;
    let read = 0;
    let pages = 0;
    while (pages < MAX_PAGES) {
        const query = [`limit=${PAGE_SIZE}`, since === null ? null : `since=${since}`, before === null ? null : `before=${before}`].filter(Boolean).join('&');
        const [answer] = await askApi(env, [`/v1/alliances/${alliance}/caravans/history?${query}`], { fresh: false, keep: false, now });
        if (!answer?.ok) return { ok: false, read, pages, error: errorOf(answer) };
        const page = readHistory(answer.body);
        if (!page) return { ok: false, read, pages, error: 'upstream_changed' };
        pages++;
        await keepAll(env.DB, page.rides);
        read += page.rides.length;
        before = page.nextBefore;
        if (before === null || !page.rides.length) {
            if (!done) await putDoc(env.DB, 'caravan_rides', 'job', { backfilled: true, at: now.toISOString() });
            console.log(`caravan rides: ${read} trips read in ${pages} pages`);
            return { ok: true, read, pages };
        }
    }
    console.warn(`caravan rides: stopped after ${pages} pages with more to read`);
    return { ok: false, read, pages, error: 'more_pages' };
}
