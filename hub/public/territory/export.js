// The JSON export of the Territory Plan page (pure, no DOM): every city and stronghold of the home server with all that is known of it, for other tools.
// Public like the map: the data is the map's (the tracker's `mechs` rows as `GET /api/territory/map` hands them out) and the hand-made owners; nothing of the
// plan and no player name. Always the current situation, whatever step the page shows and whether or not the protection timers are drawn.
//
// Two formats, a button each: version 1 (below) as it has always been, and version 2, which is version 1 plus the alliances' ids (an alliance's tag changes when it renames itself, its id
// does not: key on the id), see "Version 2" below.
//
// Version 1:
// {
//   format_version: 1,
//   server: 127,
//   map_updated_at: 1798357929, map_updated_at_iso: "2026-12-27T08:12:09Z",   // when the tracker scanned the data (null if unknown)
//   exported_at: 1798358500,    exported_at_iso: "2026-12-27T08:21:40Z",
//   territories: [{                                                           // the 168 cities and strongholds, in the map's reading order (no Royal City)
//     id: "962:412", x: 962, y: 412,
//     type: "City",                                                           // "City" | "Stronghold"
//     level: 1,
//     bonus: { type: "Timber", percent: 5, text: "Timber +5%" },              // a city's; null for a stronghold
//     required_res: null,                                                     // a stronghold's RES by level; null for a city
//     name: "Village", state: "protected",                                    // the tracker's, null where it lists no row for the tile
//     owner: { tag: "SOIM", name: "Alliance Name", source: "tracker" },       // null if nobody; source "tracker" | "manual" (set by hand: no name)
//     protected: true,                                                        // protected_until is after `exported_at`
//     protected_until: 1798553070, protected_until_iso: "2026-12-29T14:24:30Z" // both null without a timer; kept as sent even once it has passed
//   }]
// }
//
// Version 2: `format_version: 2`, every field of version 1, plus
//   owner: { id: 16805095, tag: "SOIM", name: "Alliance Name", source: "tracker" },   // `id` the alliance's id (null only where the tracker's row has none; a hand-made owner's is the listed alliance's)
//   alliances: [{ id: 16805095, tag: "SOIM", name: "Alliance Name", cities: 6, strongholds: 4, royal_city: false }]   // every alliance that holds a territory (or the Royal City) on the map, the most territories first as the page's table has it; `name` null where only a hand-made owner holds it
//   (`alliances` comes right before `territories`; the Royal City is no territory of the list, `royal_city` says whose it is)
//
// Times are Unix seconds with an ISO text beside them. `now` (ms) is one clock for the export time and the `protected` flag: the page gives the tracker's (`serverNow`), the
// one `protected_until` is on. Texts are English whatever the page's language (the buffs' names are `grid.js`'s).
import { tagKey } from './alliances.js';
import { TILES, isTakeable } from './grid.js';
import { ownersOf, tally } from './plan.js';

/** Unix seconds as an ISO text without fractions: `2026-12-27T08:12:09Z`. */
const iso = (seconds) => new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');

/**
 * The alliances of version 2: `[{ id, tag, name, cities, strongholds, royal_city }]`, those that hold a territory on the map as `owners` (`ownersOf`'s) has them, in `tally`'s order, then the
 * Royal City's holder where it holds no territory. `name` is the tracker's, `null` for an alliance that only a hand-made owner holds.
 */
function alliancesOf(map, owners) {
    const names = new Map([...(map?.tiles ?? []), ...(map?.royal ? [map.royal] : [])].filter((row) => row.allianceId && row.allianceName).map((row) => [row.allianceId, row.allianceName]));
    const royalAid = map?.royal?.allianceId ?? null;
    const rows = tally(owners).map(({ aid, tag, city, stronghold }) => ({ aid, tag, cities: city, strongholds: stronghold }));
    if (royalAid && !rows.some((row) => row.aid === royalAid)) rows.push({ aid: royalAid, tag: tagKey(map.royal.tag), cities: 0, strongholds: 0 });
    return rows.map(({ aid, tag, cities, strongholds }) => ({ id: aid, tag, name: names.get(aid) ?? null, cities, strongholds, royal_city: aid !== null && aid === royalAid }));
}

/**
 * The export for `map` (the answer of `GET /api/territory/map`, `null` before it is loaded) and the hand-made owners `{ id: alliance id }`, at `now` (ms), in `version` 1 or 2.
 */
export function buildExport({ map, handOwners, now, version = 1 }) {
    const rows = new Map((map?.tiles ?? []).map((row) => [row.id, row]));
    const owners = ownersOf(map?.tiles ?? [], handOwners);
    const scanned = map?.scanAt == null ? null : Math.round(map.scanAt / 1000);
    const exported = Math.floor(now / 1000);
    const territories = TILES.filter(isTakeable).map((tile) => {
        const row = rows.get(tile.id);
        const owner = owners[tile.id];
        const until = row?.protectedUntil ?? null;
        return {
            id: tile.id,
            x: tile.x,
            y: tile.y,
            type: tile.kind === 'city' ? 'City' : 'Stronghold',
            level: tile.level,
            bonus: tile.buff ? { type: tile.buff.type, percent: tile.buff.bonus, text: `${tile.buff.type} +${tile.buff.bonus}%` } : null,
            required_res: tile.res ?? null,
            name: row?.name ?? null,
            state: row?.state ?? null,
            owner: owner
                ? {
                      ...(version >= 2 ? { id: owner.aid } : {}),
                      tag: owner.tag,
                      name: owner.source === 'api' ? (row?.allianceName ?? null) : null,
                      source: owner.source === 'api' ? 'tracker' : 'manual',
                  }
                : null,
            protected: until !== null && until * 1000 > now,
            protected_until: until,
            protected_until_iso: until === null ? null : iso(until),
        };
    });
    return {
        format_version: version,
        server: map?.kid ?? null,
        map_updated_at: scanned,
        map_updated_at_iso: scanned === null ? null : iso(scanned),
        exported_at: exported,
        exported_at_iso: iso(exported),
        ...(version >= 2 ? { alliances: alliancesOf(map, owners) } : {}),
        territories,
    };
}

/** The file's name: `territories-127-2026-12-27-0821.json` (UTC), `...-0821-v2.json` for version 2. */
export function exportFileName(now, server, version = 1) {
    const stamp = iso(Math.floor(now / 1000));
    return `territories-${server ?? 'unknown'}-${stamp.slice(0, 10)}-${stamp.slice(11, 13)}${stamp.slice(14, 16)}${version >= 2 ? `-v${version}` : ''}.json`;
}
