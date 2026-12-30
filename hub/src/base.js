/**
 * The player's own base and home server, as the Plunder Watch keeps them (`documents` 'plunder' / 'state', `me`: the player's own
 * profile as its daily run and its refresh button last read it). Where the site needs "our own" server or alliance it asks here, so
 * a move to another server or alliance follows the next refresh of the profile; `SERVER` in wrangler.toml is only where the profile
 * is first looked up by name and the home server until it has been read.
 */
import { getDocField } from './db.js';
import { parseKid } from './tools/map/map.js';

/**
 * The player's base as the pages need it (a place, a kingdom and the alliance tag), or null while the Plunder Watch has none. Only `me` leaves
 * the database: the state also holds every target (about 25 KB), and this is asked on every poll of a map page.
 */
export async function baseOf(env) {
    const me = await getDocField(env.DB, 'plunder', 'state', '$.me');
    if (!me || !Number.isFinite(me.x) || !Number.isFinite(me.y)) return null;
    return { nick: me.nick ?? null, tag: me.abbr ?? '', kid: me.kid ?? null, x: me.x, y: me.y };
}

/** The home server of a base from `baseOf` (null where there is none): the kingdom of the player's own profile, else `SERVER` (a server number from 1 to 9999), else null. */
export const homeServerOf = (base, env) => parseKid(base?.kid) ?? parseKid(env.SERVER);

/** The home server: `homeServerOf` for a caller that has no base at hand (that costs one read). */
export async function homeServer(env) {
    return homeServerOf(await baseOf(env), env);
}
