// The alliances of the kingdom with the colours the community planner (FLOK, "Kingdom Plan") gives them, so the map reads the same, and the ones added by
// the user (БОЙ1, WJP2 and BCK, whose colours the user chose: a tag may be in any script) (pure).
// An alliance is its tracker id (`alliance.id` of the map's rows): its tag changes when it renames itself (WLV became WINK), its id never does, so the plan, the colours and
// the stored owners go by id. The tag listed here is the one to show where the map doesn't say (a tile set by hand), the tracker's own tag wins where there is one.
// A tag is compared without regard to case ("SoIM" is SOIM); an alliance that isn't listed gets a stable colour from `FALLBACK` by its id (by its tag where it has none).

/** The alliances a tile can be given by hand (the map's own order). */
export const ALLIANCES = Object.freeze([
    { id: 16806461, tag: 'FLOK', color: '#38a5f4' },
    { id: 16805816, tag: 'NSK', color: '#36c995' },
    { id: 16805095, tag: 'SOIM', color: '#f5ae50' },
    { id: 16806733, tag: 'STBF', color: '#b68af9' },
    { id: 16807618, tag: 'VCS', color: '#f08080' },
    { id: 16807309, tag: 'BRO', color: '#54d4d4' },
    { id: 16804414, tag: 'VXTR', color: '#a3d977' },
    { id: 16806738, tag: 'WINK', color: '#e7a6d1' },
    { id: 16805979, tag: 'QQQ', color: '#e8cf70' },
    { id: 16806793, tag: 'PSY', color: '#9da9ff' },
    { id: 16806352, tag: 'БОЙ1', color: '#c5a48c' },
    { id: 16807948, tag: 'WJP2', color: '#86bcef' },
    { id: 16805129, tag: 'BCK', color: '#63e367' },
]);

/** Colours for an alliance the tracker names that isn't in the list. */
const FALLBACK = Object.freeze(['#c4b5fd', '#fdba74', '#93c5fd', '#bef264', '#fda4af', '#67e8f9', '#cfd3d9', '#a9d0c4', '#e363bd', '#d2e0a3']);

/** A tag as the map writes it: trimmed, upper case (`''` for none). */
export const tagKey = (tag) => String(tag ?? '').trim().toUpperCase();

/** The listed alliance with this id, `undefined` where there is none. */
export const allianceById = (id) => ALLIANCES.find((alliance) => alliance.id === id);

/** The listed alliance with this tag (any case), `undefined` where there is none. */
export const allianceByTag = (tag) => ALLIANCES.find((alliance) => alliance.tag === tagKey(tag));

/** Whether a tag is one of the alliances a tile can be given by hand. */
export const isListed = (tag) => allianceByTag(tag) !== undefined;

/**
 * The colour of an alliance's tiles: by its id where the alliance is listed, else by its tag (a row without an id), else a stable one from `FALLBACK`
 * (by the id, so that a rename keeps it; by the tag where there is no id).
 */
export function colorOf(aid, tag) {
    const listed = allianceById(aid) ?? (aid == null ? allianceByTag(tag) : undefined);
    if (listed) return listed.color;
    let sum = 0;
    for (const char of aid == null ? tagKey(tag) : String(aid)) sum = (sum * 31 + char.charCodeAt(0)) % 997;
    return FALLBACK[sum % FALLBACK.length];
}
