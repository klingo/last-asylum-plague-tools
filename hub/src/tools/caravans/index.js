/**
 * Pumpkin Caravans, Visitors and the Alliance Duel Raid, shown by `public/caravans/`: for a bubble server (`SHORTCUT_SERVERS`), the Pumpkin Caravans (the
 * top tier) nobody has plundered yet and the top tier Golden Trains (alliance caravans) plundered fewer than twice that are still on the way
 * (`GET /api/caravans/list?kid=`), and the players on our own
 * server's map who are from another server (`GET /api/caravans/foreigners?kid=`, the visitors page; our own server is the player's
 * own profile's kingdom, else `SERVER`, handed to the pages by `/api/config`), and, on the game's Saturday only (`no_raid` else), the targets of the
 * Alliance Duel Raid on a raid server's map with our alliance's members there (`GET /api/caravans/raid?kid=`, the view password, raid.js).
 *
 * The map is read, kept and followed by the map tool (`../map/index.js`: `handleView`, the scans of `GET /api/map/update`); this file only says which views these pages are
 * (`LIST_VIEW`, `raidView`, and the home server's `HOME_VIEW`, which the visitors share with the thieves, the territories and Player Watch).
 */
import { PUBLIC, VIEW } from '../../auth.js';
import { baseOf, homeServerOf } from '../../base.js';
import { fail } from '../../http.js';
import { isRaidDay, offered } from '../../../public/caravans/servers.js';
import { HOME_VIEW, handleView } from '../map/index.js';
import { parseKid } from '../map/map.js';
import { findCaravans } from './caravans.js';
import { findRaidTargets } from './raid.js';

/** A bubble server's map: its caravans and trains (the shape of a group is described at `HOME_VIEW`, `../map/index.js`). */
const LIST_VIEW = {
    group: 'list',
    layers: 'caravans',
    builds: { list: findCaravans },
    log: { list: (found) => `${found.caravans.length} caravans and ${found.trains.length} trains of ${found.total} on the map` },
};

/** A raid server's map: what can be raided there and who of us is there, `home` being our own server and `tag` our alliance's. */
const raidView = (home, tag) => ({
    group: 'raid',
    layers: 'cities',
    builds: { raid: (map, nowMs) => findRaidTargets(map, home, tag, nowMs) },
    log: { raid: (found) => `${found.players.length} raid targets and ${found.allies.length} allies of ${found.total} players` },
});

/** The raid's targets and our members there are the view password's; every other look is public. */
export const levelFor = (method, path) => (path === '/raid' ? VIEW : PUBLIC);

/** `/api/caravans/<path>`. */
export async function handle(request, env, path, now = new Date()) {
    const view = { '/list': 'list', '/foreigners': 'foreigners', '/raid': 'raid' }[path];
    if (!view || request.method !== 'GET') return fail('not_found', 404);
    const kid = parseKid(new URL(request.url).searchParams.get('kid'));
    const base = view === 'list' ? null : await baseOf(env);
    const home = view === 'list' ? null : homeServerOf(base, env);
    if (view === 'raid' && !isRaidDay(now.getTime())) return fail('no_raid', 400);
    if (kid === null || !offered(view, kid, home, now.getTime())) return fail('server_not_offered', 400);
    // our alliance is the one of the player's own profile, as on the Thief Hunt
    const group = view === 'list' ? LIST_VIEW : view === 'raid' ? raidView(home, base?.tag ?? '') : HOME_VIEW;
    return handleView(view, group, kid, env, now);
}
