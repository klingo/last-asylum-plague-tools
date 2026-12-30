// The squad ranking's data as `npm run dev:mock` seeds it (dev/mock-worker.js is the Worker that uses it): made-up players with their files as
// the job would have written them (`formatPlayer`, the format of public/squads/players.js), `DAYS` days up to today, so the page has a
// ranking, places that moved, charts and every special case at once. Deterministic: the same players every time, only the dates move.

import { formatPlayer } from '../public/squads/players.js';

const DAYS = 30;
const HOUR = 3600;
const HERO_IDS = [10005, 10006, 10007, 10008, 20005, 20006, 20009, 30001, 30003, 30004, 30005, 30006, 30007, 40001, 40002, 40010, 50001, 50002, 50003, 50004, 50005, 50006, 50007, 50008];
const NAMES = [
    'Aldric', 'Brynja', 'Cassian', 'Dorothea', 'Edmund', 'Fenna', 'Gideon', 'Hallie', 'Ivor', 'Jessamy', 'Kestrel', 'Lysander', 'Morwen', 'Nikolai',
    'Orla', 'Percival', 'Quilla', 'Rowan', 'Sabine', 'Tobias', 'Ulrike', 'Vesper', 'Wendell', 'Xanthe', 'Yorick', 'Zelda', 'Ambrose', 'Beatrix',
    'Caspian', 'Delphine', 'Ephraim', 'Flora', 'Gawain', 'Helena', 'Ignatius', 'Juniper', 'Kasimir', 'Linnea', 'Mortimer', 'Nerys',
];
const SKINS = [1001, 1003, 1014, 1016, null];

/** A small deterministic random generator (mulberry32): `next()` is in [0, 1). */
function generator(seed) {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let value = Math.imul(state ^ (state >>> 15), 1 | state);
        value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

const dayOf = (today, back) => new Date(today.getTime() - back * 86_400_000).toISOString().slice(0, 10);

function hero(next, id) {
    return { id, lv: 120 + Math.floor(next() * 31), star: 20 + Math.floor(next() * 31), q: 5, awaken: Math.floor(next() * 4) * 10, honor: Math.floor(next() * 4), ue: -1, tier: 10 };
}

/** One squad of five heroes; `power` is what it is worth on `readAt` (Unix seconds). */
function squad(next, slot, power, readAt, tier) {
    const ids = [...HERO_IDS].sort(() => next() - 0.5).slice(0, 5);
    return { slot, power, soldier_load: 2000 + Math.floor(next() * 600), troop_tier: tier, seen_at: readAt, heroes: ids.map((id) => hero(next, id)) };
}

/**
 * The players of the mock alliance as `[{ uid, text }]` (their files), and `meta` (the newest run's). Among the 40 are a member who joined 5 days
 * ago, one who left 10 days ago (a former member), one renamed on day 12, one whose profile could not be read today, one the tracker knows no
 * squad of, one whose squads were last seen 20 days ago (shown faint) and one whose squads were read a few days apart (mixed days).
 */
export function mockSquads(today = new Date(), { server = 88, alliance = 'SoIM' } = {}) {
    const next = generator(2027);
    const todaySeconds = Math.floor(today.getTime() / 1000);
    const players = NAMES.map((name, index) => {
        const uid = 70_001 + index;
        const tier = [10, 10, 9, 9, 8, 7][index % 6];
        const base = 90_000_000 - index * 1_700_000; // the total of the best three squads, strongest first, at the start of the window
        const growth = 0.9 + next() * 0.4; // how much of it the player gains over the window, in percent per day
        const joined = index === 33 ? 5 : DAYS; // days ago the player's first day was
        const left = index === 34 ? 10 : 0; // days ago the player's last day was
        const days = [];
        let squads = [];
        let readAt = todaySeconds - 6 * HOUR;
        for (let back = Math.min(joined, DAYS) - 1; back >= left; back -= 1) {
            const date = dayOf(today, back);
            // the tracker learns a squad when it sees it on the map: about every third day, one squad has grown
            if (squads.length === 0 || (next() < 0.35 && !(index === 36 && back < 20))) {
                const factor = 1 + (growth / 100) * (DAYS - back);
                readAt = todaySeconds - back * 86_400 - Math.floor(next() * 12) * HOUR;
                squads = [0.4, 0.33, 0.27, 0.2].map((share, slotIndex) => squad(next, slotIndex + 1, Math.round((base * share * factor) / 1000) * 1000, readAt, tier));
            }
            if (index === 35) squads = []; // the tracker knows no squad of this one
            days.push({ date, squads: index === 37 && back === 0 ? null : squads }); // today's profile of this one could not be read
        }
        if (index === 38) {
            // read on different days: two squads from long before the others (the gear may have moved in between)
            const last = days.at(-1);
            last.squads = last.squads.map((one, slotIndex) => (slotIndex < 2 ? one : { ...one, seen_at: one.seen_at - 3 * 86_400 }));
        }
        const names = index === 39 ? [[days[0].date, `${name}_old`], [dayOf(today, 12), name]] : [[days[0].date, name]];
        return {
            uid,
            rank: ['R5', 'R4', 'R4', 'R3', 'R3', 'R3', 'R2', 'R2', 'R1'][index % 9],
            vip: 6 + Math.floor(next() * 10),
            level: 22 + Math.floor(next() * 12),
            avatar_url: index % 3 === 0 ? null : 'https://lastasylumtracker.com/static/avatars/head_90001.png', // a third without one, which shows the empty circle
            skin_id: SKINS[index % SKINS.length],
            troop_tier: tier,
            names,
            days,
        };
    });
    const meta = { date: dayOf(today, 0), fetched_at: `${today.toISOString().slice(0, 19)}Z`, server, alliance, failed: [{ uid: 70_038, name: NAMES[37], status: 504 }] };
    return { players: players.map((player) => ({ uid: player.uid, text: formatPlayer(player) })), meta };
}
