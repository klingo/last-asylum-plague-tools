// What the Caravan Rides page works out from the Worker's answers (pure, no DOM): the order of the statistics, the plunder attempts of a trip and how it
// ended, what defends it (and how strongly, against the other trips of the list) and how a moment is written. The routes are in src/tools/caravan-rides/index.js.

/**
 * How often a trip was plundered at: `{ attempts, won }`. Every attempt counts, the failed ones too; `won` is the tracker's `times_plundered` (the
 * attempts it lists are the other source), and a trip never has fewer attempts than successful ones.
 */
export function plunderAttempts(ride) {
    const won = ride.timesPlundered ?? ride.plunders.filter((plunder) => plunder.won).length;
    return { attempts: Math.max(ride.plunders.length, won), won };
}

/** How a trip ended: `none` (nobody tried), `defended` (it was attacked and every attempt failed) or `plundered` (at least one attempt worked). */
export function outcome(ride) {
    const { attempts, won } = plunderAttempts(ride);
    if (!attempts) return 'none';
    return won ? 'plundered' : 'defended';
}

/**
 * What defends a trip: the guard squads' power one by one (`{ squads }`) where the trip has any, else the coachman's own power (`{ coachman }`: with a VIP
 * as the guest nobody guards it, the coachman does), else null where that isn't known either.
 */
export function defence(ride) {
    if (ride.squads.length) return { squads: ride.squads };
    return Number.isFinite(ride.coachman?.power) ? { coachman: ride.coachman.power } : null;
}

/**
 * The one number a trip's defence is compared by: `{ power, guard }`, the guard squads' total (the tracker's `guard_power`, else the squads added up) with
 * `guard: true`, or the coachman's own power with `guard: false`; null where neither is known.
 */
export function defencePower(ride) {
    const found = defence(ride);
    if (!found) return null;
    if (!found.squads) return { power: found.coachman, guard: false };
    return { power: Number.isFinite(ride.guardPower) ? ride.guardPower : found.squads.reduce((sum, power) => sum + power, 0), guard: true };
}

/** The strongest defence among the trips (the bars' full length), 0 where none is known. */
export const defenceScale = (rides) => Math.max(0, ...rides.map((ride) => defencePower(ride)?.power ?? 0));

/** `value` as a share of `scale`, 0 to 1 (0 where there is no scale). */
export const share = (value, scale) => (scale > 0 && Number.isFinite(value) ? Math.min(1, Math.max(0, value / scale)) : 0);

/** The direction a column starts in when it is chosen: the names A to Z, the numbers and dates from the most. */
export const naturalDirection = (by) => (by === 'name' ? 'asc' : 'desc');

/** The sort after a click on the column `by`: the chosen one is reversed, another starts in its natural direction. */
export const nextSort = (current, by) => ({ by, dir: current?.by === by ? (current.dir === 'asc' ? 'desc' : 'asc') : naturalDirection(by) });

/**
 * The rows of a statistics table in the order asked for: by `rides`, `last` (the newest last ride), `vip` or `guard` (their counts) the most first, the others of
 * `rides` and `last` breaking a tie, or by `name`, A to Z, the most rides breaking a tie; the name comes last. `dir` `'asc'` / `'desc'` turns the chosen column
 * round (its natural one where omitted), the tie-breakers stay as they are. `lang` orders the names. A new array, the rows untouched.
 */
export function sortStats(rows, by, dir = naturalDirection(by), lang) {
    const sign = dir === naturalDirection(by) ? 1 : -1;
    const count = (row, key) => row[key] ?? 0;
    const keys = by === 'name' ? ['rides', 'last'] : ['rides', 'last', 'vip', 'guard'].includes(by) ? [by, ...['rides', 'last'].filter((key) => key !== by)] : ['rides', 'last'];
    return [...rows].sort((a, b) => {
        if (by === 'name') {
            const byName = sign * a.name.localeCompare(b.name, lang);
            if (byName) return byName;
        }
        for (const [i, key] of keys.entries()) {
            const difference = count(b, key) - count(a, key);
            if (difference) return by !== 'name' && i === 0 ? sign * difference : difference;
        }
        return a.name.localeCompare(b.name, lang);
    });
}

/** A moment given in Unix seconds as the viewer's own date and time: "30 Dec, 14:05". */
export const formatMoment = (seconds, lang) => new Date(seconds * 1000).toLocaleString(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** A day given in Unix seconds as the viewer's own date, with the year: "30 Dec 2026". */
export const formatDay = (seconds, lang) => new Date(seconds * 1000).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' });

const DAY_MS = 86_400_000;
const startOfDay = (ms) => {
    const date = new Date(ms);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

/**
 * How long ago a moment given in Unix seconds was, by the viewer's calendar days, in the language's own words: "today", "yesterday", "3 days ago", then
 * weeks (from two weeks), months (from nine weeks) and years. A moment in the future counts as today.
 */
export function relativeDay(seconds, nowMs, lang) {
    const days = Math.max(0, Math.round((startOfDay(nowMs) - startOfDay(seconds * 1000)) / DAY_MS));
    const [count, unit] = days < 14 ? [days, 'day'] : days < 63 ? [Math.floor(days / 7), 'week'] : days < 365 ? [Math.floor(days / 30), 'month'] : [Math.floor(days / 365), 'year'];
    return new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'short' }).format(-count, unit);
}
