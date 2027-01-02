/**
 * Which keys may scan or read what: a key without a Pro membership (it answered `pro_required` today: `notPro` in the stored slots) is left out for the day, and where Player Watch has a
 * key of its own (`PLAYERWATCH_API_KEY`, `homeKeyReserved`) that key scans the home server and nothing else, while the pool's keys scan every other server and never home.
 */
import { errorCodeOf } from '../../tracker/client.js';
import { latKeysOf, utcDay, watchKeyIndex } from '../../tracker/keys.js';

/** The key's answer says it has no Pro membership (a 403 `pro_required`; any other 403 is not held against the key). */
export const lacksPro = (result) => result?.status === 403 && errorCodeOf(result.body) === 'pro_required';

/** `notPro` (the keys that answered `pro_required` today) with key `index` added. */
export const withNotPro = (notPro, index, now) => ({ day: utcDay(now), keys: [...new Set([...(notPro?.day === utcDay(now) ? notPro.keys : []), index])] });

/** The keys that are left out today (`notPro` of the stored slots, which only counts on the day it was set). */
export const notProToday = (notPro, now) => (notPro?.day === utcDay(now) ? notPro.keys : []);

/** `notPro` without key `index`: the admin says the key has a Pro membership again (it is tried on the next scan, and left out again if it still answers `pro_required`). */
export const withoutNotPro = (notPro, index, now) => ({ day: utcDay(now), keys: notProToday(notPro, now).filter((key) => key !== index) });

/** Whether Player Watch's own key (`PLAYERWATCH_API_KEY`) answered `pro_required` today (`slots`: the stored slots document, if any). */
const watchKeyOut = (env, slots, now) => {
    const own = watchKeyIndex(env);
    return own !== null && slots?.notPro?.day === utcDay(now) && slots.notPro.keys.includes(own);
};

/**
 * Whether the home server has a key of its own that is to be used: Player Watch's (`PLAYERWATCH_API_KEY`) when it isn't one of `LAT_API_KEYS` too (then it stays shared, and
 * so does the home server's scan) and hasn't answered `pro_required` today (then the pool's keys scan home, as they would without it). Such a key scans the home server only,
 * whoever asks (the cron, a home page's poll, the button), and the pool's keys never do.
 */
export const homeKeyReserved = (env, slots, now) => {
    const own = watchKeyIndex(env);
    return own !== null && own >= latKeysOf(env).length && !watchKeyOut(env, slots, now);
};

/**
 * The keys that scan the home server, as `overview` takes them: Player Watch's own key (`PLAYERWATCH_API_KEY`), unless that answered `pro_required` today (none then), the others' keys
 * are left alone; null where it has no key of its own (the pool's usable keys scan then).
 */
export function cronKeys(env, slots, now) {
    const own = watchKeyIndex(env);
    if (own === null) return null;
    return watchKeyOut(env, slots, now) ? [] : [own];
}
