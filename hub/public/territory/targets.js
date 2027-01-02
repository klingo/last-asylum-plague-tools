// The final state of the kingdom's territories: which alliance each city and stronghold is to end with (pure, no DOM: the page and the tests use it).
//
// Read on 2027-01-02 from the community planner's Kingdom Plan (FLOK, "Replanned Routes", All Kingdom, Step 16 = Final): 100 tiles, ten for each of the ten alliances it
// lists; the 68 it leaves to nobody have no entry. The user's decision: the targets are kept here, in the repository, for everybody to read. To update them, read the planner's
// Final map again and replace the lists below (each tile once; a test checks the counts, the ids and that no tile is listed twice).
//
// An alliance is its tracker id, like everywhere on this page: the lists are by tag here only so that they can be read and checked against the planner, `TARGETS` is by id.
import { ALLIANCES, allianceById, tagKey } from './alliances.js';
import { TILES } from './grid.js';

/** The final tiles of each alliance, by the tag it is listed with in `alliances.js`, in the map's reading order. */
const BY_TAG = Object.freeze({
    FLOK: ['187:812', '262:812', '187:737', '187:662', '262:662', '337:662', '187:587', '337:587', '337:500', '412:500'],
    NSK: ['737:812', '812:812', '500:737', '587:737', '662:737', '737:737', '812:737', '587:662', '662:662', '500:587'],
    SOIM: ['737:587', '587:500', '737:500', '662:412', '737:412', '812:412', '662:337', '737:337', '587:262', '812:262'],
    STBF: ['500:412', '337:337', '412:337', '500:337', '262:262', '337:262', '412:262', '500:262', '262:187', '412:187'],
    VCS: ['887:812', '887:737', '737:662', '812:662', '887:662', '587:587', '662:587', '812:587', '812:500', '887:500'],
    BRO: ['662:500', '587:412', '587:337', '662:262', '737:262', '500:187', '587:187', '737:187', '662:112', '812:112'],
    VXTR: ['262:587', '112:500', '262:500', '187:412', '262:412', '337:412', '412:412', '187:337', '262:337', '187:262'],
    WINK: ['262:962', '187:887', '337:887', '412:812', '262:737', '337:737', '412:737', '412:662', '500:662', '412:587'],
    QQQ: ['412:962', '737:962', '412:887', '500:887', '662:887', '812:887', '337:812', '500:812', '587:812', '662:812'],
    PSY: ['112:337', '112:262', '112:187', '187:187', '337:187', '187:112', '262:112', '337:112', '500:112', '412:37'],
});

/** `{ "x:y": alliance id }`: the alliance each of the 100 tiles ends with. */
export const TARGETS = Object.freeze(
    Object.fromEntries(
        Object.entries(BY_TAG).flatMap(([tag, ids]) => {
            const alliance = ALLIANCES.find((one) => one.tag === tag);
            return ids.map((id) => [id, alliance.id]);
        }),
    ),
);

/** The tiles (ids "x:y") the alliance with this id ends with, as a set; empty for an unknown or `null` alliance. */
export const targetsOf = (aid) => {
    if (!kept.has(aid)) kept.set(aid, new Set(Object.entries(TARGETS).filter(([, target]) => aid != null && target === aid).map(([id]) => id)));
    return kept.get(aid);
};
const kept = new Map(); // the sets are built once per alliance: the map asks for them on every tile of every draw

/**
 * The tiles a wrong alliance holds: `owners` is `ownersOf`'s (`{ id: { aid, tag } }`); a tile with a target that somebody else holds is `{ id, aid, tag, target }`
 * (`aid` and `tag` the holder's, `target` the id of the alliance it should end with), in the map's reading order. A tile nobody holds is not a mismatch (it is not taken yet), nor is one without a target.
 * Two holders are the same alliance when their ids are, or, where the holder has no id (a row without one), when its tag is the target's listed tag.
 */
export function mismatches(owners) {
    const rows = [];
    for (const tile of TILES) {
        const target = TARGETS[tile.id];
        const owner = owners[tile.id];
        if (target === undefined || !owner) continue;
        const same = owner.aid != null ? owner.aid === target : tagKey(owner.tag) === allianceById(target)?.tag;
        if (!same) rows.push({ id: tile.id, aid: owner.aid ?? null, tag: owner.tag, target });
    }
    return rows;
}
