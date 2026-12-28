// The alliances of the kingdom with the colours the community planner (FLOK, "Kingdom Plan") gives them, so the map reads the same, and the ones added by
// the user (PSY: a stand-in for an alliance without a tag of its own; БОЙ1, WJP2 and BCK, whose colours the user chose: a tag may be in any script) (pure).
// A tag is compared without regard to case ("SoIM" is SOIM); an alliance that isn't listed gets a stable colour from `FALLBACK` by its tag.

/** The alliances a tile can be given by hand (the map's own order). */
export const ALLIANCES = Object.freeze([
    { tag: 'FLOK', color: '#38a5f4' },
    { tag: 'NSK', color: '#36c995' },
    { tag: 'SOIM', color: '#f5ae50' },
    { tag: 'STBF', color: '#b68af9' },
    { tag: 'VCS', color: '#f08080' },
    { tag: 'BRO', color: '#54d4d4' },
    { tag: 'VXTR', color: '#a3d977' },
    { tag: 'WLV', color: '#e7a6d1' },
    { tag: 'QQQ', color: '#e8cf70' },
    { tag: 'PSY', color: '#9da9ff' },
    { tag: 'БОЙ1', color: '#c5a48c' },
    { tag: 'WJP2', color: '#86bcef' },
    { tag: 'BCK', color: '#63e367' },
]);

/** Colours for an alliance the tracker names that isn't in the list. */
const FALLBACK = Object.freeze(['#c4b5fd', '#fdba74', '#93c5fd', '#bef264', '#fda4af', '#67e8f9', '#cfd3d9', '#a9d0c4', '#e363bd', '#d2e0a3']);

/** A tag as the map writes it: trimmed, upper case (`''` for none). */
export const tagKey = (tag) => String(tag ?? '').trim().toUpperCase();

/** Whether a tag is one of the alliances a tile can be given by hand. */
export const isListed = (tag) => ALLIANCES.some((alliance) => alliance.tag === tagKey(tag));

/** The colour of an alliance's tiles. */
export function colorOf(tag) {
    const key = tagKey(tag);
    const listed = ALLIANCES.find((alliance) => alliance.tag === key);
    if (listed) return listed.color;
    let sum = 0;
    for (const char of key) sum = (sum * 31 + char.charCodeAt(0)) % 997;
    return FALLBACK[sum % FALLBACK.length];
}
