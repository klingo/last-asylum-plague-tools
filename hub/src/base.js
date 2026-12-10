/**
 * The player's own base and home server, as the Plunder Watch keeps them (`documents` 'plunder' / 'state', `me`: the player's own
 * profile as its daily run and its refresh button last read it). Where the site needs "our own" server or alliance it asks here, so
 * a move to another server or alliance follows the next refresh of the profile; `SERVER` in wrangler.toml is only where the profile
 * is first looked up by name and the home server until it has been read.
 */
import { getDoc } from './db.js';
import { parseKid } from './tools/caravans/caravans.js';

/** The player's base as the pages need it (a place, a kingdom and the alliance tag), or null while the Plunder Watch has none. */
export async function baseOf(env) {
    const me = (await getDoc(env.DB, 'plunder', 'state'))?.me;
    if (!me || !Number.isFinite(me.x) || !Number.isFinite(me.y)) return null;
    return { nick: me.nick ?? null, tag: me.abbr ?? '', kid: me.kid ?? null, x: me.x, y: me.y };
}

/** The home server: the kingdom of the player's own profile, else `SERVER` (a server number from 1 to 9999), else null. */
export async function homeServer(env) {
    return parseKid((await baseOf(env))?.kid) ?? parseKid(env.SERVER);
}
