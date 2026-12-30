// What the Caravan Rides page works out from the Worker's answers (pure, no DOM): the order of the statistics, the plunder attempts of a trip, what defends it and
// how a moment is written. The routes are in src/tools/caravan-rides/index.js.

/**
 * How often a trip was plundered at: `{ attempts, won }`. Every attempt counts, the failed ones too; `won` is the tracker's `times_plundered` (the
 * attempts it lists are the other source), and a trip never has fewer attempts than successful ones.
 */
export function plunderAttempts(ride) {
    const won = ride.timesPlundered ?? ride.plunders.filter((plunder) => plunder.won).length;
    return { attempts: Math.max(ride.plunders.length, won), won };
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
 * The rows of a statistics table in the order asked for: `rides` (most rides first, the newest last ride breaking a tie) or `last` (the newest last ride
 * first, most rides breaking a tie); the name comes last. A new array, the rows untouched.
 */
export function sortStats(rows, by) {
    const [first, second] = by === 'last' ? ['last', 'rides'] : ['rides', 'last'];
    return [...rows].sort((a, b) => b[first] - a[first] || b[second] - a[second] || a.name.localeCompare(b.name));
}

/** A moment given in Unix seconds as the viewer's own date and time: "30 Dec, 14:05". */
export const formatMoment = (seconds, lang) => new Date(seconds * 1000).toLocaleString(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** A day given in Unix seconds as the viewer's own date, with the year: "30 Dec 2026". */
export const formatDay = (seconds, lang) => new Date(seconds * 1000).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' });
