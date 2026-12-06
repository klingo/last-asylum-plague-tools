# Pumpkin Caravan Finder

A page where you enter a server number and see the **Pumpkin Caravans that nobody has plundered yet** (the name used here for the top tier of caravans, quality 6 in the data) and that are
still on their way, soonest to arrive first: the owner and alliance, where the caravan started, where it is going, and
when it arrives (as server time and in your own time zone, with a live countdown).

It is one Cloudflare Worker with the page next to it (`public/`), like `plunder_watch/`, but without a key, a KV
namespace or a cron: the Worker only fetches the tracker's map of the server when you ask and keeps what the page shows.

## What the page shows

- **The server**: bubbles for 98, 100, 107, 110, 113, 118 and 125 (the selected one is filled) and a small field for any other
  number (1 to 9999) with a "Find" button. The selected server is in the address as `?server=118`, so a bookmark or a shared link
  opens it; without the parameter the last server used (kept in the browser) is searched again when you open the page.
  The bubbles are `SHORTCUT_SERVERS` in `public/app.js`.
- **Two pages**, linked in the header (the current one is highlighted): the caravans (`index.html`, any server) and the **"#127 Visitor Finder"** (`visitors.html`; the same script, told apart by the `<body>`'s `data-page`; its title is red). **Our own server is `SERVER` in `wrangler.toml`** (`[vars]`, 127 now) and nowhere
  else: the pages read it from `GET /api/config`. Typing 127 on the caravans page just gives that server's caravans. The menu keeps its place on both pages (the title has a fixed width). The visitors page has no server to pick (and
  keeps no `?server=` or last server): instead of the Pumpkin Caravans its map shows the **players who are from another server**. They are dots on the map, **blue when the player is shielded and red when not**, and
  rows in the table (player with alliance, home server, position, power; the number is blue or red as well), strongest first, and
  pointing at a row lights up its dot, as with the caravans. The tracker's map lists every player of the server in `cities`; how a row is read (the home server, the shield flag) is taken
  from the tracker's own page script, not from a documented API (see the header of `src/foreigners.js`). The last value is the
  server the player belongs to, nearly always the map's own, so the few others are visitors.
  The position is where the tracker last saw the player (see the scan age). The update status and the link work as for every
  server.
- **Alliance hives** (on that same map): where an alliance lives together the map shows a dashed yellow box with the alliance tag above
  it. A hive is **at least 15 players of an alliance within a 40 × 40 square that make up 40% or more of the alliance on the map**, or
  **more than 30** of them whatever the share; a second base of the same alliance counts with 20%. The numbers come from real maps
  (five servers, 150 alliances; `src/hives.js` explains them), not from the game: the players of a base fill a box of about 30 × 35, and
  alliances range from 8 to 100 players, so a fixed count misses the small bases (a rule of "more than 30" alone found 59 hives in those
  maps, this one finds about 80, and drops one weak case). The box is drawn **around the players of the base**, not as a fixed square
  (from 15 × 15 up to the size of the square); hovering names the alliance and the number. All players of the alliance on the map
  count, whichever server they are from.
- **A summary**: how many caravans match, that they are not plundered yet, how many caravans are on the map in all,
  and how old the tracker's last scan of the map is ("Map scan 11 min ago"). The positions and times are only as fresh as
  that scan.
- **A map** (headed "#125 Map" for server 125) to the right of the table when the window is wide enough (from about 1060 px), else below it: a square of the game world, X 0 to 1000 from left to right and Y 0 to 1000 from bottom to
  top (so the top left corner is X 0 : Y 1000 and the bottom right X 1000 : Y 0), with grid lines every 200. The edges come from the tracker's `bounds` (`{ min: 1, max: 1000 }`, in every answer as `bounds`): the playable squares are `min` to `max - 1`, X and Y 1 to 999 (checked in the game), and the thin outer line (0 and 1000) is the border, drawn darker, where nothing can stand. The playable ground is dark green with a dark brown square in the middle (X 448 to 552, Y 448 to 552) that has an even darker one in its centre (X 490 to 510, Y 490 to 510), under a dark layer on the
  square from 200 to 800 and a second one on the square from 400 to 600 (both axes), which add up: the inner square is darker. Each caravan is a
  **dot** with its number from the table (hover: owner and route), a **line** from it to its destination and a **ring** on the
  destination. The map is as wide as the table and is redrawn with the countdowns every 15 seconds, so the dots move on.
  **Pointing at a row of the table lights up its caravan** on the map (bigger and brighter, the others fade).
- **The map update**: a line "Map update: ready / next one possible in 12 min 30 s / ready for Pro members, for everybody in 12 min 30 s /
  running, 41% / waiting (2 of 3)" read
  from the tracker (about every 30 seconds while idle, every 3 while a job runs or for two minutes after you click the link
  below, not while the tab is hidden; the Worker also caches a server's status for a few seconds, so this stays easy on the
  tracker's site even with the page open in several tabs), and, while an update is
  possible, a link **"Update on the site"** that opens the tracker's map in a new tab, where you press its own "Update Map"
  button (it takes about 30 seconds). A **Pro member** (Patreon) may update every 5 minutes instead of 30, so the link also comes
  back 5 minutes after the last update (`PRO_COOLDOWN_SEC` in `public/format.js`, counted from `cooldown_total_sec` less the time
  left; for everybody else the site's button is still disabled until the 30 minutes are over: that is the site's decision, the
  link only opens its page). This page **never starts the update itself**; it notices when one that it saw has
  ended and loads the caravans again at once, skipping the one-minute reuse.
- **A table**, soonest first: **#** (the number on the map), **Arrives** (`in 3 min 26 s`, below it the arrival as server time `16:04 ST` and in your own
  time zone), **Owner** with `[alliance]`, **Now ≈** (where the caravan probably is right now, e.g. `X 39 : Y 192`; the same estimate as its dot on the
  map, see below, and redrawn with the countdowns; the start is in the hover text of the dot) and **To** (the destination, in bold).
- A caravan that has arrived leaves the list by itself (the countdowns are redrawn every 15 seconds from the server's
  clock the answer came with; nothing is asked again). Press "Find caravans" again for a new look.
- The page is in English, German and Russian (the browser's language first). Server time is UTC−2 all year: the game's day
  resets at its 00:00, our 02:00 UTC (`23:15 ST` is 01:15 UTC the next day).

## The data

`GET https://lastasylumtracker.com/api/map?kid=<server>` is the tracker website's own map data. **It is not the
documented API** (`api.lastasylumtracker.com`, which needs a key and counts requests): it needs no key, is undocumented
and may change or be closed at any time. It is about 1 MB of JSON per server: every player, the alliances and, in
`escorts`, the caravans on their way, one row of 14 values each:

```
[id, ?, quality, plundered, owner id, owner name, alliance tag, from x, from y, to x, to y, left at, arrives at, updated at]
```

What the values mean is **read from the data, not documented** (`src/caravans.js`): `quality` runs from 1 to 6 and 6 is the
rarest (27 of 367 caravans on one look; taken here as "UR+"), `plundered` is 0, 1 or 2 and never more (the game's "plundered
1/2" is 1), and the three times are milliseconds. If the tracker changes the format the Worker answers
`upstream_changed` and the page says it needs an update. A server the tracker has no players of answers an empty map, which
the Worker reports as an unknown server.

The tracker's own **Update Map** button calls `POST /api/map/update?kid=&token=` (the `token` is a random text the site makes up
per browser, not a credential) and polls `GET /api/map/update/status`. **The POST is refused to anyone but the website**
(`403 "Refresh only from the site"`, tried once for server 99; nothing was started), so this tool does not call it and does not
try to get around it: it only reads the status (open to everyone) and links to the site's button. A server's update has a
**30 minute cooldown** for everybody (Pro members: 5 minutes), plus one per caller IP that isn't shown here (the IP the
tracker sees is the Worker's, not yours). If the maintainer ever allows it, a button of our own would be a small addition.

The map is **not** asked to refresh: `?fresh=1` was tried and changes nothing that was seen (the same scan time and the
same caravans with and without it). The data is as old as the tracker's last scan of the map (a few minutes to over ten);
the `escorts` list is trimmed as caravans arrive. The tracker has a dedicated API to refresh a server's map data; it is not
used yet.

To be easy on the tracker's site, a server's answer is reused for **60 seconds** (Cloudflare's cache, `CACHE_SECONDS`): the
site is asked at most once a minute per server, whatever the page does, and the page never asks by itself.

## Setup (once, by hand, from this folder)

```bash
npx wrangler login
npx wrangler deploy                         # prints https://last-asylum-caravan-finder.<you>.workers.dev
```

Open the printed address. To put the page on the landing page, write its address into `CARAVAN_URL` in `landing/landing.js`; the
card stays hidden while it is empty.

**There is no password.** Nothing here is private (the data is the tracker's public map and no key is used), but the address is
public (the landing page links to it) and every look makes the Worker ask the tracker's site. So every answer goes through
Cloudflare's cache: a server's caravans are reused for 60 seconds, the status of its map update for 3 seconds, and `nocache=1`
(what the page sends right after it has seen a map update end) only asks the tracker again when the cached answer is at least
10 seconds old (`REFRESH_MIN_AGE_MS`). That keeps anyone from making the Worker ask the tracker's site about one server more often
than that (per Cloudflare location); it does not stop someone from looking at many servers. If it is ever abused, Cloudflare's
rate limiting rules (dashboard: Security) can be added in front, or the access token of the earlier version of this tool put back
(it is in the git history). The `ACCESS_TOKEN` secret of that version is no longer used: `npx wrangler secret delete ACCESS_TOKEN`.

## Try it locally

```bash
npm run dev                                # http://127.0.0.1:8787, needs no secret
npm test                                   # unit tests, no network
```

## The API

| Route                      | What it does                                                                                       |
| -------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET /api/config`          | `{ homeServer }`: `SERVER` of `wrangler.toml`, our own server (the visitors page is about it); `not_configured` (500) where it is not a server number |
| `GET /api/update?kid=127`  | `{ kid, paused, outage, job, queuePosition, queueLength, cooldownSec }`: the status of the server's map update |
| `GET /api/foreigners?kid=127` | `{ kid, known, serverMs, scanAt, total, players }`: the players on the map whose home server is not the map's, strongest first (`id`, `nick`, `tag`, `home`, `power`, `x`, `y`, `shielded`), and `hives` (`aid`, `tag`, `name`, `players`, and the box around them: its middle `x`, `y` and its size `w`, `h`) with the
  rule they follow (`hiveRule`) |
| `GET /api/caravans?kid=127`| `{ kid, known, quality, plundered, serverMs, scanAt, total, caravans }`, the caravans soonest first |

Errors are `{ error }`: `bad_kid` (400, not a number from 1 to 9999), `unknown_server` (404), `upstream_failed` (502, the
tracker didn't answer or sent something that isn't JSON), `upstream_changed` (502, the data has no `escorts` / `cities`
lists).

## Where the rules are

- `src/caravans.js`: the quality and plunder count looked for (`CARAVAN_QUALITY` = 6, `CARAVAN_PLUNDERED` = 0), the row
  format, `findCaravans` (the filter: still on the way by the map's own clock, soonest first) and `parseKid`.
- `src/hives.js`: `findHives`, the alliance hives of a map (the best 40 × 40 square of an alliance, found by a sweep, and the box around its players).
- `src/foreigners.js`: `findForeigners`, the players of a map whose home server is not the map's (the row format is in its header);
  `src/index.js` answers both views of a map (`handleView`) with the same cache, `nocache` limit and errors.
- `public/format.js`: `positionAt`, where a caravan is now. The data has no position, only the two ends and the times, so
  the dot is put on the straight line between them as far as the time passed says (a steady march on a straight line is an
  **assumption**, not checked against the game); before it left / after it arrived it is at the start / the destination.
- `src/update.js`: `normalizeUpdate`, the status of a map update as the page needs it. `public/format.js`: `updateKind` (the
  states, sorted as the tracker's page does) and `mapUrl`.
- `src/api.js`: the map request (a client name of its own, a 25 second limit). `src/index.js`: the routes and the cache
  (with the limits that stand in for a password: `REFRESH_MIN_AGE_MS` in `src/caravans.js`, `STATUS_CACHE_SECONDS` in `src/update.js`).
- `public/`: the page; every text is in `i18n/{en,de,ru}.json` (same keys and order, plural forms as the language has them;
  `index.html` holds no text: tests fail otherwise). Player names go in as text, never as markup.
