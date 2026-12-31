# Tracker API reference

Our own description of the [Last Asylum Tracker](https://lastasylumtracker.com): every route the tools use or found,
with response schemas, what each field means (the undocumented ones too) and anonymized examples. The tracker's own
spec ([`/openapi.json`](https://api.lastasylumtracker.com/openapi.json)) lists the routes but leaves every response schema
empty, so this is the place to look a field up.

**[`openapi.json`](openapi.json) is the one source of truth.** This README only says how to use and keep it; it holds no
field lists, so nothing is written twice. Open the file in WebStorm (Swagger preview) or paste it into
<https://editor.swagger.io> to browse it; to look something up from the shell, grep it (below).

## Two hosts

| Host | What | Key | Quota | CORS |
|---|---|---|---|---|
| `https://api.lastasylumtracker.com` | the documented key API, `/v1/...` (the map routes need a **Pro** key) | `X-API-Key` | 1 request per call, errors included (1000 a day free, 2000 for a patron; a map's job status is free) | yes |
| `https://lastasylumtracker.com` | the website's own routes, `/api/...` | none | none | **no** (only a Worker can read them for a page) |

The key API needs a normal `User-Agent` (a bare client gets a Cloudflare 403 before the key is checked) and may answer with
plain text (a 502 came back as `error code: 502`). The website's routes are undocumented and free to change or close: be
easy on them (cache, never poll), and never call what the spec marks `x-never-called` (the refresh buttons). The website's `/api/map` routes answer 403 to everybody but the website since 2026-12: the map is the key API's `/v1/map` now. What the spec marks `x-starts-work` (the map scan) is called only on a person's click, never by a script or in a loop.

## Routes at a glance

| operationId | Route | What it gives | Used by |
|---|---|---|---|
| `getPlayer` | `GET /v1/players/{uid}` | profile, squads, history, alliance and its roster | hub: squads, plunder |
| `getPlayerByName` | `GET /v1/players/name/{name}` | the same, by name on any server | |
| `getPlayerOnServer` | `GET /v1/players/{server}/{name}` | the same, by server and name | hub: plunder |
| `getPlayerSquads` | `GET /v1/players/{uid}/squads` | only the squads (identical, not fresher) | |
| `getAllianceByTag` | `GET /v1/alliances/{server}/{tag}` | alliance and roster (no squads, no shield) | hub: squads |
| `getAllianceByName` | `GET /v1/alliances/name/{name}` | the same, by full name | |
| `getAlliance` | `GET /v1/alliances/{aid}` | the same, by id | |
| `getAllianceCaravanHistory`, `getAllianceCaravans`, `getCaravan` | `GET /v1/alliances/{alliance_id}/caravans/history` (Pro), `.../caravans`, `GET /v1/caravans/{caravan_id}` | an alliance's caravan trips: coachman, guest (VIP / Guard), passengers by wagon, plunders; the history keeps 30 days | hub: caravan rides (the history) |
| `getQuota` | `GET /v1/quota` | the key's limit and use | |
| `getStatus`, `getGameStatus` | `GET /v1/status`, `GET /api/game-status` | whether the game is reachable | |
| `getMap` | `GET /v1/map/{server}?layers=` (Pro) | a server's map by layer: players (`cities`), resource fields and their gatherers (`resources`), thief camps, caravans, territories (`mechs`), `royal_city`; the default is all | hub: caravans, thieves, territories, Player Watch |
| `postMapUpdate` | `POST /v1/map/{server}/update` (Pro) | starts a scan of the server's map (20 to 40 s); `x-starts-work`, **only on a click** | hub: map (action password) |
| `getMapJob` | `GET /v1/map/jobs/{job_id}` (Pro) | the scan's progress (free, about once a second) | hub: map |
| `getSite...` | `GET /api/players/{uid}`, `/trend`, `/arena`, `/refresh/status`; `/api/alliances/{aid}`, `/trend`, `/history`, `/events`, `/refresh/status` | the website's own, **fresher** player and alliance data, charts, arena heroes, joins and leaves | hub: arena (`/api/players/{uid}`, `/arena`, `/api/search`) |
| `getSiteServer...`, `getSiteServers` | `GET /api/servers`, `/api/servers/catalog...` | server directory, king, growth, top-100 boards | |
| `searchSite`, `getSiteLeaderboard...`, `getSiteStats` | `GET /api/search`, `/api/leaderboard`, `/api/stats` | name search, strongest players and alliances, totals | |
| `postSite...Refresh` | `POST` | **never called** | |

Which route for which data: squads and shield state only on a profile (`getPlayer`), never on the roster; positions, shield
and power are as old as the tracker's own scan of the map (`map_updated_at`), squads as old as each `seen_at`; the website's
`/api/players/{uid}` and `/api/alliances/{aid}` were fresher than the key API's cached answer at the same moment (see their
descriptions); caravans exist only in `getMap`, whose `thieves` and `caravans` lists were never seen with data (their events were off): those two schemas are marked `x-meaning: inferred`.

## Looking things up

```bash
grep -n '"operationId"' openapi.json                 # every route
grep -n 'x-undocumented' openapi.json                # what the tracker's docs and site never explain
grep -n 'x-meaning": "inferred\|x-meaning": "unknown' openapi.json   # what is a guess
grep -n '"x-used-by": \["squad' openapi.json         # what a tool calls
grep -n '"shield_type"' openapi.json                 # one field
```

The markers (`x-undocumented`, `x-meaning`, `x-seen-values`, `x-always-empty`, `x-never-called`, `x-starts-work`, `x-used-by`, `x-cost`,
`x-freshness`) are explained at the top of `openapi.json` (`info.description`). Shared shapes live in
`components/schemas` (`PlayerCore`, `Squad`, `AllianceMember`, `MapCity` ...); several routes `$ref` the same one.

## Keeping it right

```bash
npm test          # the spec is consistent (refs, ids, parameters), every example matches its own schema
npm run probe     # calls every route once and reports drift (needs LAT_API_KEY, about 10 requests of the quota)
npm run probe -- --no-map     # without the map (a Pro key's `/v1/map`, 3 MB, one request)
npm run probe -- --offline    # checks the saved samples/ instead of calling anything
```

`probe.js` reports, and changes nothing:

1. **New routes**, free: the tracker's own `/openapi.json` against ours, and the `/api/...` strings in the website's pages
   and scripts against ours (`x-ignored-routes` in the spec lists what is left out on purpose: login, account, static files).
   It reads pieces of strings, so a new suffix on a known route can slip through, and a route no script mentions can't be found.
2. **Every answer against its schema**: a new field, a missing required field or another type is a problem. The raw answers
   go to the git-ignored `samples/<operationId>.json`.

A new route or field is then added to `openapi.json` **by hand**, in the same change as the code that uses it: its schema,
an anonymized example (`npm test` checks it against the schema), `x-undocumented` / `x-meaning` where they apply, and
`x-used-by`. Run the probe again; it should say "No drift". The key is `LAT_API_KEY` in the environment or in `.dev.vars` here
(git-ignored, the first of a comma-separated list).

Examples are made up on purpose (names, uids, tags, links): this repository is public. Hero ids, troop ids and codes are game data and stay real.

## Files

- `openapi.json`: the spec.
- `probe.js`: the drift check. `src/validate.js` (a value against a schema, pure), `src/routes.js` (new routes, pure), `src/spec.js` (an operation's schema).
- `test/`: `spec.test.js` (the spec itself), `validate.test.js`, `routes.test.js`.
