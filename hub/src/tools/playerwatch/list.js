/**
 * Player Watch's two documents (`documents` 'playerwatch'), kept apart so that the admin's edits and the cron's runs never overwrite each other:
 *
 *  - 'list', written only by the admin's routes: `{ active, players: { uid: { name, addedAt } } }`. `name` is the name the player had when added (a
 *    label; the player is followed by `uid` from then on, so a rename doesn't lose them);
 *  - 'seen', written only by the cron's tick (`index.js`): `{ kid, scanAt, bounds, lastScanAt, players: { uid: reading }, checked: { uid: ms },
 *    announced, stalledAt, since }`; `reading` is what `detect.js` keeps of the last sighting.
 */
import { getDoc, getTexts } from '../../db.js';

/** Players the list may hold. */
export const MAX_PLAYERS = 50;

export const emptyList = () => ({ active: false, players: {} });
export const emptySeen = () => ({ kid: null, scanAt: null, bounds: null, lastScanAt: 0, players: {}, checked: {}, announced: null, stalledAt: null, since: null });

/** Both documents in one query: `{ list, seen }`, each with its defaults where nothing is stored. */
export async function loadDocs(env) {
    const rows = await getTexts(env.DB, 'playerwatch');
    const read = (id) => JSON.parse(rows.find((row) => row.id === id)?.json ?? 'null');
    return { list: { ...emptyList(), ...read('list') }, seen: { ...emptySeen(), ...read('seen') } };
}

/** Whether Player Watch has something to do: switched on and a player on the list. */
export const isWatching = (list) => Boolean(list.active) && Object.keys(list.players).length > 0;

/** The list alone (one query), for the callers that don't need what was seen. */
export const readList = async (env) => ({ ...emptyList(), ...(await getDoc(env.DB, 'playerwatch', 'list')) });

/** The uids on the list: the home map's `playerwatch` view is built for these. */
export async function watchedUids(env) {
    return Object.keys((await readList(env)).players);
}

/** Whether Player Watch is on with players to watch: then the home server counts as watched for the scans (`overview` in `../caravans/index.js`). */
export async function isStanding(env) {
    return isWatching(await readList(env));
}
