# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Last Asylum: Plague - tools

Three local Python helper tools for the mobile game "Last Asylum: Plague" and its webapp, Klingo's Companion (repository
`last-asylum-plague`, checked out next to this one as `../last-asylum-pack-solver`), plus the `hub/` site with every web tool
and the `tracker_api/` reference of the API they use. They are not part of the webapp and are never deployed with it. Each tool
is a self-contained folder with its own requirements (`requirements.txt` and `.venv`; `package.json` for the JavaScript ones),
tests and `.gitignore`; they share no code. The Python tools run on Windows with BlueStacks (Android emulator) through ADB.

- `game_asset_extractor/` takes the game's pictures from BlueStacks and makes the webapp's images from them.
  Its `README.md` explains the workflow; each module's header comment says what it does, read it before changing the module.
- `mahjong_minigame_helper/` reads a tile-matching minigame's board (Phantom Treasure of the Halloween Ball) and advises
  the next tap. Advisory only by default, it taps only with `--auto-click`. Usage is in the header of `main.py`.
- `game_ad_ranking_capture/` reads the Alliance Duel's daily ranking from the game (ADB screenshots + OCR; the names are then snapped to the alliances' rosters from the tracker) into one file per
  calendar week and shows it in a local browser page. Usage is in the header of `main.py`, details in its `README.md`.
- `hub/` is the one site of every web tool, a Cloudflare Worker with static pages and a D1 database: the squad ranking, the world ranks, the
  Pumpkin Caravans and "Alliances & Visitors", the Thieves Watch, the Plunder Watch, the Arena Compare, SoIM 2.0 and the Alliance Duel rankings.
  `hub/README.md` has the pages, what they show, the setup and the layout; see "Hub" below.
- `tracker_api/` is our own OpenAPI reference of the Last Asylum Tracker (the key API and the website's routes): every route,
  every field with what it means (the undocumented ones marked), anonymized examples, and a probe that reports new routes and
  fields. It is not deployed. See "Tracker API reference" below.

## Hub

`hub/` serves `/squads/`, `/ranks/`, `/caravans/` (and `/caravans/visitors`), `/thieves/`, `/plunder/`, `/arena/`, `/leadership/`, `/admin/` and, behind the
view password, the Alliance Duel at `/duel/` (the viewer of `game_ad_ranking_capture/`, exported into the build). `hub/README.md`
has the pages, what they show and what their numbers mean, the setup, the layout and the free plan's limits.

- Tests: `npm test` in `hub/` (`node:test`; D1 is `test/d1.js` on `node:sqlite`). `npm run dev` runs it locally; `npm run dev:mock` runs it with the tracker mocked from `test/fixtures/map-88.json` (`dev/`, database in `.wrangler/mock`). The Worker's
  entry (`src/index.js`) may only export its handlers, or Cloudflare doesn't start it.
- Four levels (`src/auth.js`), each opening those below: public, `VIEW_PASSWORD`, `EXCLUSIVE_PASSWORD`, `ACTION_PASSWORD`.
  A tool's `levelFor(method, path)` says what a request needs; a page says it with `<body data-requires="view">` and marks what only the action password may use with
  `needs-action`. The Duel's tables are static files that the Worker gates (`run_worker_first = true`: keep it).
- A failure is `fail(code, status, detail)` (`src/http.js`): `{ error: code }` that the page translates (`error.<code>` in its i18n, a test checks
  every code has a text). A cause that is the tracker's answer says so in `upstream` (its status, 0 for no answer), and the code tells our own
  limit from the tracker's (`keys_used_up`: no key had a request left, nothing was sent; `tracker_limit`: the tracker answered 429). Every 5xx is
  logged by `src/index.js` as `METHOD path status code (upstream n)`, so Observability says why; a new 5xx code needs no logging of its own.
- Every tracker call goes through `src/tracker/` (one client, one key pool, one cache with a `maxAge` per caller). Never a
  second client or a raw `fetch` of the tracker in a tool; the one exception is the caravans' map and status, which keep
  only their filtered answer.
- Free plan: 50 outgoing requests, 50 database queries and 10 ms CPU per run, and 5 cron triggers across all of the account's
  Workers (not all of them from this repository), so the hub has one and `src/cron.js` picks the job by the time: a new scheduled
  job goes there, not into another trigger. Several rows are written in one `batch()`. The rules of each tool (limits, cooldowns,
  cache guards, what is read-only) are in its section below and in its module headers.
- SoIM 2.0 (`/leadership/`): the plan's rules are `public/leadership/plan.js`, used by Worker and page. Draft and published
  are two documents; only the action password writes. Its people come from the squad snapshot (no tracker call, except an
  added id that isn't in it). Task names are the user's data, typed into the site: don't put them into the repository (it
  is public). The ready-made task names (`PRESETS`) and the position names are the game's (`UnionRankJob.txt`), the badges the game's `pic_lmcy_*` pictures, trimmed.
- A page's texts are in its `i18n/{en,de,ru}.json` (same keys and order, plural forms as the language has them; a test fails
  otherwise, and the pages' HTML holds no text); the language and the top bar are `public/shell/`'s, as are the shared
  helpers and the drawing of the world's map (`shell/map.js`): don't copy them into a tool. `shell.css` also styles each page's `header` (its title, no bar of its own): a page
  sets `--page-width` and sticks its table heads at `var(--hub-top, 0px)`, below the bar. Player names go into a page as text, never as markup.
- Other players' names are private data: the Plunder, Arena and Duel routes need a password (the squad ranking is public on
  purpose, by the user's decision), and a test or example uses made-up names. Secrets live in Cloudflare and the git-ignored
  `hub/.dev.vars`, never in the repository.
- `.github/workflows/deploy.yml` deploys on a push to `main` that touches `hub/` or the Duel. The Worker's secrets and the
  one-time setup are the user's.

### Squad ranking (`src/tools/squads/`, `public/squads/`)

- Pipeline: `job.js` (`tick`: the cron's firings every 2 minutes in the 09:00 and 21:00 UTC hours, each doing the next part of
  the snapshot: roster, profiles in batches, merge into the files; its state is `documents` 'squads' / 'job') > `snapshot.js` (what is kept of
  the tracker's answers) > `public/squads/players.js` (pure: a player file's format, merging a snapshot in, the 90-day trimming;
  `documents` 'squad_players' / uid) > `table.js` (`buildTable`, pure: all the page shows, built from snapshots that
  `players.snapshotsFromPlayers` rebuilds; the page does it, a free Worker's CPU is too small) > `ranking.js` and `app.js`.
  `GET /api/squads/data` (public) hands the players' files out as they are stored.
- The squads are the profile's undocumented `squads` (fields: `tracker_api/openapi.json`; we keep `soldier_load`, the maximum,
  and not the current `soldiers`); they are as old as the tracker's last map sighting of them, `?fresh=1` does not change that.
  The alliance is `ALLIANCE` in `wrangler.toml` (`SoIM`, capital i); a snapshot costs members + 1 requests of the key pool.
  **Nothing is written to the players before every member has been read**: a run that can't be complete (no roster, no key
  with requests left, the hour ending first) leaves the files as they were, so a half-empty snapshot can't pass as a mass drop.
- The rules are in `table.js`'s header and the README; keep them there and in the tests: a squad counts with the latest
  reading the tracker has for it (its `seen_at`, the newest snapshot on a tie), never the highest: gear moves between squads, so
  a might isn't assumed to only go up (the user's finding; a best-of window kept stale highs alive); the strongest 3 of up to 4 squads (`TOP_SQUADS`) are ranked, players are their
  `uid`, a failed profile is `squads: null` (present, adds nothing). A player's
  file holds only the last `HISTORY_DAYS` (90) days; one with no day left is deleted, so a leaver is gone 90 days after
  their last day (the user's decision). The format (`"="` unchanged day, `[slot]` unchanged squad, `null` failed read) is in
  `players.js`'s header: a file must never depend on another. A file also keeps `vip`, `level`, `avatar_url`, `skin_id` and `troop_tier`
  once (highest ever, the avatar and the skin the latest), outside the 90 days. The page shows the avatar (an `https` link only, loaded lazily with no referrer, an empty circle
  as the fallback); the player's details show it large, with VIP, sanctuary level (the game's "Sanctuary Lv.") and troop tier as chips in the head. The heroes are stored on purpose (when a squad is new) for a
  later lineup view: don't thin them out.
- A squad whose reading is more than `OUTDATED_HOURS` older than the player's newest one is marked possibly outdated (amber
  dot in the list, amber "Last seen" on the card). The same flag is `mixed` on each day of a player's history (charts: hollow
  point, dashed lines; day table: amber dot) and `mightUncertain` on a row whose compared days include one (the Change shown
  faint with "~"); totals are never adjusted for it. A row is faded when its newest counted sighting is older than `STALE_SQUAD_DAYS`.
- One player's details are open at a time, and that player is in the address, `?player=<uid>` (`url.js`, pure and tested;
  `history.replaceState`, no history entries): a reload or a shared link reopens them. Opening a row keeps it where it was
  on screen, as the details that close above it shift the page.
- Pictures are the user's to add (hub README, "Pictures"): the icons `public/assets/icons/` (the soldiers' icon follows the
  tier: a squad's own `troop_tier`, stored last in its array, on a card, the player's highest on the chip), the hero names
  `public/assets/heroes.json` (`npm run heroes`, from the game's own `HeroInfo.txt` tables in `game_asset_extractor`'s output:
  never typed in or guessed), the hero pictures `public/assets/heroes/<hero id>.png` (the tracker's numeric hero id, e.g.
  `50010.png`; a hero without one shows a tile with its name). The squad cards show the hero's id, level, stars (`star` / 5),
  quality `q` (frame colour) and awakening: exactly the fields `table.js` publishes in a squad's `heroes`.

### World ranks (`src/tools/ranks/`, `public/ranks/`)

- Pipeline: `job.js` (`tick`: the cron's firings every 2 minutes from 03:00 to 07:59 UTC, each doing the next part of the day's sweep: the server
  list and the home server's boards, then 5 servers a run, then the finish; its state is `documents` 'ranks' / 'job') > `snapshot.js` (what is
  kept of a ranks answer) > `count.js` (pure: the world place, counted against the home server's top 100 without merging the world's players;
  `count` is saved in the job's state between runs). `GET /api/ranks/latest` and `/history` (public) hand out 'world_ranks' / 'latest' and
  the days of 'world_rank_days' as they are stored; `public/shell/ranks.js` (pure) reads them for the ranks page and the squad ranking's details.
- Both tracker calls are the **website's** routes (`getSiteServers`, `getSiteServerRanks`, no key, about 110 KB per server), asked with `maxAge` 0 so
  that no answer goes into the tracker cache. Nothing of the key budget; keep it at about 460 requests a day and never poll. A 404 for a server is
  `empty` (not a failure; unverified that the tracker answers that way), other failures are tried once more, then `failed`.
- **Nothing reaches 'world_ranks' before every server was tried**: a sweep that can't finish (more than `MAX_FAILED_SHARE` of the servers failing, the
  window ending first) leaves yesterday's ranks. A world place is exact only if the score reaches every full board's 100th score (`cutoff`) and no
  server failed; otherwise it is a bound and shown with a `+`. Equal scores share a place. Don't "fix" the bound by guessing the players
  outside a top 100.
- The latest boards of every server are kept whole ('server_ranks' / server number, overwritten daily) for later reuse, with no page of their own yet;
  only the home server's rows keep the avatar link (the page shows it, like the Arena Compare, with the tracker's default head as the fallback).
  The ranks of the home server's players are kept 90 days (`HISTORY_DAYS`, older days are deleted in the finishing batch). The home server is
  `homeServer(env)` (the profile's kingdom), so a transfer follows. Names are other players': the page is public by the user's decision, like the squad ranking.

### Pumpkin Caravans and Visitors (`src/tools/caravans/`, `public/caravans/`)

- Pipeline: `index.js` (`handle`: public; `GET /api/caravans/list?kid=` and `/foreigners?kid=` fetch the server's map, filter it
  and cache the filtered answer for 60 seconds, `/update?kid=` reads the update status, `/api/config` hands out the home server)
  on `caravans.js` (pure: `parseKid`, `findCaravans`, the `CARAVAN_QUALITY` / `CARAVAN_PLUNDERED` it looks for), `foreigners.js`,
  `hives.js`, `bounds.js` and `update.js`; no key. Both views of a map go through `handleView`, so the cache and the `nocache` limit
  are the same. The raw map (about 1 MB) is never stored: only the filtered answer.
- The data is the tracker website's own `GET https://lastasylumtracker.com/api/map?kid=` (not the key API): about 1 MB per server,
  undocumented, no key, **no CORS headers** (so only a Worker can read it for a page) and free to change or close. Its `escorts` are the
  caravans, its `mechs` are not (they look like Mecha City war records); the rows, and what `quality` (1 to 6; 6 = the rarest,
  taken as "UR+") and `plundered` (0 to 2) mean, are in `tracker_api/openapi.json` (inferred from the data, not documented:
  say so where it matters). `?fresh=1` is not sent (it changed nothing that was seen): the data is as old as the tracker's last scan of the
  map (`stats.last_updated_at`, shown on the page). A dedicated API refreshes a server's map data: not used yet, to be looked at.
- Map updates: the tracker's "Update Map" button is `POST /api/map/update?kid=&token=` (`token` = a random text the site makes up per
  browser, not a credential; `GET /api/map/update/status` shows the job and a 30-minute cooldown). **The POST answers 403 "Refresh only
  from the site" to anyone else**: a deliberate block of the maintainer, so this tool never calls it and never fakes headers to get
  past it (only with the maintainer's say-so). The page reads the status (`/api/caravans/update`, `update.js`; only the server's cooldown is
  kept, the IP one is the Worker's) and links to the site's own button; when it has seen a job end it loads the caravans again
  with `nocache=1`. That status line is one shared piece, `public/shell/map-update.js` (+ `map-update.css`, `updateKind` / `mapUrl` in
  `shell/format.js`), used by the caravans, visitors and Thieves Watch pages; each page keeps its own `update.*` texts.
  The user is a Pro member (Patreon: updates every 5 minutes instead of 30), so the link also shows from `PRO_COOLDOWN_SEC` (300 s) after
  the last update (`updateKind`'s `pro` state), not only when the 30-minute cooldown is over.
- Be easy on the tracker's site: the answer of a server is reused for `CACHE_SECONDS` (60) and the page never asks by itself, so
  keep it that way (no polling of the map, nothing that skips the cache). There is **no password** (the user's decision: nothing is private and
  no key is used), so the cache is the only guard: `nocache=1` only asks again when the cached answer is
  `REFRESH_MIN_AGE_MS` (10 s) old, the update status is cached `STATUS_CACHE_SECONDS` (12 s, longer than the page's idle poll gap, so a routine poll is usually answered from the cache rather than the tracker). Don't add a way around these. A server it has no players of answers an empty map: `unknown_server`.
- The page draws a map of the world (0 to 1000 both ways, Y upwards: top left X 0 : Y 1000, bottom right X 1000 : Y 0; the user's
  definition). Its edges are the tracker's `bounds` (`bounds.js`, `{ min: 1, max: 1000 }`, sent on in every answer): the playable squares are `min` to
  `max - 1` (X and Y 1 to 999, checked in the game by the user), `max` and 0 are the border line, drawn darker around the green ground: per caravan a numbered dot, a line to the destination and a ring on it. The dot is `positionAt` (`public/caravans/format.js`): a
  point on the straight line from start to destination by the elapsed time, an assumption (the data has no position), not checked in the game.
  The map is as wide as the table (side by side from 1060 px), and the row the pointer is on lights up its caravan on the map (`setHot` in `app.js`).
  The table shows the same estimate as "Now ≈" (instead of the start, which is in the dot's hover text).
- A caravan is on the way while it arrives after the map's own clock (`server_ms`, not ours); the page counts down from that clock and
  drops what has arrived. Server time is UTC−2 all year (`serverClock` in `public/caravans/format.js`, written `23:15 ST`).
- The server is chosen with bubbles (`SHORTCUT_SERVERS` in `public/caravans/app.js`: 98, 100, 107, 110, 113, 118, 125, the user's list) or a small field
  for any number, and kept in the address as `?server=` (`history.replaceState`), else in `localStorage`.
- Our own server (`homeServer` in `src/base.js`: the `kid` of the Plunder Watch's stored profile `me`, so a server transfer follows the next refresh, else `SERVER` in `wrangler.toml`'s `[vars]`; `GET /api/config` hands it to the pages, which keep it in `state.home`), has a page of its own, `visitors.html` titled "Alliances & Visitors" (no server number in the title; the same `app.js`, `VISITORS` from the `<body>`'s `data-page`; no
  server field, no `?server=`; header links between it and `index.html`; the caravans page has no bubble for 127): not the caravans but the players on its map
  whose home server (the last value of a `cities` row; the rows are read as the tracker's own page script `/static/map.js` reads them, see
  `foreigners.js`) is not 127, as dots (blue = shielded by the row's shield flag, red = not) and table rows (`foreigners.js`,
  `GET /api/caravans/foreigners`). Its map also shows the alliance hives (`hives.js`: at least 15 players of one alliance in a 40 × 40 square that are 40% of it
  (20% for a second base), or more than 30; the numbers were set from five real maps, see the file's header; a dashed box drawn around the
  players with the tag; `hiveRule` comes with the answer so the page's text follows the rule).

### Thieves Watch (`src/tools/thieves/`, `public/thieves/`)

- `GET /api/thieves/list` (action password: it carries the user's base; **no `kid`**: the server is always `homeServer(env)` of `src/base.js`, the kingdom of
  the stored profile) is the caravans' `handleView` over the tracker map's `thieves` list (same cache key scheme `view:thieves:<kid>`, same 60 s, only the filtered answer kept); `thieves.js` is pure (`findThieves`, `levelOfPower`,
  `FAIR_GAME_MS`). A row is `[x, y, camp type, gone at, spawned at, owner, tag, power]` (the OpenAPI names "protection" / "ability" for [4] / [7]
  were guesses: [4] is the spawn time, [7] the power, probed on server 88). The level is looked up by power (`LEVELS`, copied from the tracker's
  `/static/thief_leaders.json`, levels 5 to 100): unknown power = level `null`, shown as `?`.
- The server's rule: a thief of another alliance is fair game only when less than 3 h of it are left. **Our alliance is never hard-coded**
  (`ALLIANCE` in `wrangler.toml` is the squad ranking's, not this page's): it is the `abbr` of the Plunder Watch's stored `me`, i.e. of the user's own
  profile as last refreshed, added to every answer outside the shared cache as `me.tag` (`''` when there is none: nobody is "own"). The page's
  `thiefStatus` (`public/thieves/format.js`) turns it into `own` / `fair` / `reserved`. Keep it that way.
- The page has **no server picker** (the user's decision: only the home server; so the test server 88 can't be looked at any more), shows the same map update
  line (`shell/map-update.js`, `reload` = a quiet search with `nocache=1`) and the shared map (`shell/map.js`); the base is drawn like the Plunder Watch's.
- The level filter ("Highest level to show": `LEVEL_STEPS` 40 to 90 in steps of 10, or all) is the user's choice of choices: keep it short. It lives in
  `localStorage` (`tw_maxlevel`); a saved level that isn't offered any more is no filter; a thief with an unknown level always shows.

### Plunder Watch (`src/tools/plunder/`, `public/plunder/`)

- Pipeline: `index.js` (`handle`: the `/api/plunder/*` routes behind the action password, reading the list too; `refreshAll` for the
  cron at 02:30 UTC and the manual refresh) on `watchlist.js` (pure: `entryFromProfile`, `distance`, `sortTargets`, `validRatio`).
  State: `documents` 'plunder' / 'state' = `{ me, meName, targets: { uid: entry }, refreshedAt, lastAttemptAt }`.
- A refresh costs targets + 1 requests of the key pool; `MAX_TARGETS` (40) keeps it under a Worker's 50 subrequests, a manual
  one waits `REFRESH_COOLDOWN` (5 min). Profiles are fetched first and merged into the state as it is at the end (an addition or
  a removal meanwhile stays): keep it so, never write a stale copy back.
- A target who had no alliance and is in one at a refresh gets `alliance_joined_at` (`entryFromProfile`) and a red card on the
  page: such a player is not to be plundered. One first seen in an alliance isn't marked.
- The travel time shown next to the distance is `distance * SECONDS_PER_UNIT` (`public/plunder/format.js`), a single measurement from the
  user (131.7 = 2 min 50 s) assumed proportional: re-measure and adjust the constant if it turns out not to be.
- The page's map is the shared world map (`public/shell/map.js`) with the targets on it (`public/plunder/map.js`, drawing only; what it draws is chosen by
  `mapTargets` / `dominantResource` in `public/plunder/format.js`, which the tests cover). A dot is coloured by the target's largest share, grey for
  no share or a tie at the top (never a guess), with a red ring for `alliance_joined_at`; targets of another kingdom than the base are left
  off, counted in a note.
- The distance is the straight line on the square map, null across kingdoms (those targets come last). The Grain / Timber /
  Herb share is the user's own note (the tracker has no resource data), whole percentages adding up to 100. Adding a player
  may carry the absolute amounts held; `ratioFromAmounts` turns them into the share and only that is stored. It is set
  once and read-only afterwards, by the user's decision: no route changes it (to correct it, remove and add the player again).
  The resource icons are `public/assets/icons/<grain|herb|timber|vip>.png`, added by the user (a resource gets a colour swatch while its file is missing).

### Arena Compare (`src/tools/arena/`, `public/arena/`)

- Pipeline: `index.js` (`handle`: the `/api/arena/*` routes behind the action password, reading the list too; `refreshAll` for the cron
  at 02:40 UTC; adding a player reads them at once; **there is no manual refresh**) on `state.js` (pure: the state, 30 days of history per
  player, one entry per game day, the limits) and `snapshot.js` (pure: what is kept of an arena answer); the comparison maths is
  `public/arena/compare.js`, which the Worker and the page both import. State: `documents` 'arena' / 'meta' and one 'arena_players' / uid per player.
- **It uses the website's routes, not the key API** (no key): `GET /api/players/{uid}/arena`, `/api/players/{uid}`,
  `/api/search`. The arena route reads the game live on every call, so a run asks once per player; `MAX_PLAYERS` (20) keeps it under a
  Worker's 50 subrequests (two reads per player). Never poll it, never
  loop it for a whole alliance. Fields: `tracker_api/openapi.json`.
- Arena teams are the lineups a player registered for the Triangular Arena, not their squads (the squad ranking stays on the profile's
  `squads`): don't mix them. A failed read keeps the last good day and marks the player; an empty `teams` is a valid day ("no team").
  The arena rests two weeks of every four: whether teams stay readable then is unverified.
- A day is the game day (reset 02:00 UTC); a read on the same day replaces it. Gear is compared by rarity, then level (a piece's id =
  `1 0 <rarity> <slot>`: 2 R, 3 SR, 4 SSR, 5 UR; slots 1 to 4 Sword, Armor, Gauntlets, Boots; the game's EquipmentBase table; the API has no gear stars). Hero names / portraits are the squad ranking's, shared
  (`public/assets/heroes.json` and `public/assets/heroes/`; refresh them by hand after a game update). The skill rows use the game's slots (1 Auto Attack, 2 Ultimate, 3 Active, 4 Passive,
  5 Tenacity; a skill is `hero id * 100 + slot * 10 + level` in its `HeroSkillBase` table): `npm run skills` writes `public/arena/skills.json` (names
  in the page's languages, only for the UR heroes the readable tables number this way) and copies the webapp's skill pictures to `public/arena/assets/skills/`; other
  heroes show the generic slot name. The Raven's piece names are the game's English texts from the answer, never translated.

## Git Safety

- NEVER commit, create branches, push to remote, or open PRs unless explicitly asked. Leave changes in the working tree.
- Never downgrade dependency versions to "fix" a problem. If a version looks wrong, ask first.
- Do not touch the webapp's repository (`../last-asylum-pack-solver`) beyond what a tool writes there on purpose (see below).
  Changes there are committed in that repository, separately.

## Commands

Run from the tool's own folder, with its venv (`.venv/Scripts/python`; set it up with `python -m venv .venv` and
`.venv/Scripts/python -m pip install -r requirements.txt`; use `python -m pip`, a moved venv's `pip.exe` points at the old path).

```bash
.venv/Scripts/python -m pytest -q          # the tool's tests (game_asset_extractor: 222, mahjong_minigame_helper: 64, game_ad_ranking_capture: 174)
.venv/Scripts/python main.py --help        # the CLI (game_asset_extractor and game_ad_ranking_capture: also gui.py / start_gui.bat; mahjong: gui.py)
```

`hub/` (Node 22+, no dependencies): `npm test` (`node:test`, no network and no Cloudflare needed); `npm run dev` runs the Worker and the pages locally,
`npm run heroes` / `npm run skills` regenerate the hero and skill names after a game update (see its README).
`tracker_api/` (the same: `npm test`, 24 tests on the spec and the checks; `npm run probe` calls the live API, about 8 requests of the key, see its README).

Tests use small inline data and need neither the game nor a device. The Mahjong tests on recorded games skip themselves when
the recording (git-ignored `recordings/`) is missing; the mapping-editor test skips when Tk cannot start. CI (`.github/workflows/test.yml`) runs the three Python suites on Windows with no
webapp checkout and a small screen (tests stub the webapp's folder and size the editor window themselves), and the JavaScript tests (`hub/` and `tracker_api/`) on Linux.

## Tracker API reference

- **Look a field up in `tracker_api/openapi.json` before using or changing a tracker call** (grep the `operationId` or the field
  name; the README lists the greps). It holds both hosts (the key API `/v1/...` and the website's `/api/...`), every response
  schema, what each field means, and examples. `x-undocumented` marks what the tracker's own docs and site never explain,
  `x-meaning: inferred` / `unknown` what is a guess (say so where it matters), `x-used-by` which tool file calls a route.
- **A newly found route or field goes into the spec in the same change as the code that uses it**: schema, anonymized
  example (the test checks it against the schema; made-up names, ids and tags, the repository is public), the markers, `x-used-by`.
  Then `npm run probe` in `tracker_api/` must say "No drift" (it costs about 8 requests of the key; never run it in a loop or in CI).
- The field meanings live there and in the code that reads them, not in a tool's CLAUDE.md section: keep a section to the
  tool's own rules and point at the spec.
- `x-never-called` routes (the map update, the refresh buttons) are never called, by hand or by a script, and no header is faked
  to get past a refusal (only with the maintainer's say-so).

## Game Asset Extractor

- Pipeline: `scan` (the game's file list against what was pulled) > `pull` (bundles into `cache/`) > `extract` (PNGs into
  `out/<type>/<group>/<name>.png`, `out/index.json`) > `match` (perceptual hash of every webapp image against the sprites,
  `out/matches.json`) > `gallery` (`out/index.html`). `mapping.py` / `render.py` / `importer.py` make the webapp's images from
  the mapped game pictures.
- `mapping.json` (committed here) says which game picture each webapp image is made from (`source`, crop `focus`, `resize`,
  `overlay`: a second picture on top, e.g. a trophy, `beside`: one or two more pictures next to the first in equal columns, `synced` fingerprint). It is data about the webapp's files: edit it through
  the mapping editor (`gui.py` > Pictures > Edit mapping) or `main.py map` / `import`, not by hand.
  A synced image whose game picture later vanishes or turns into a blank placeholder (under 1 KB, or fully transparent) is `gone`: `sync` keeps its file.
- The webapp's images are written to the webapp's repository: `config.WEBAPP_ASSETS`, `../last-asylum-pack-solver/webapp/public/assets`
  or under `LAST_ASYLUM_WEBAPP`. The commands that touch it (`match`, `update`, `map`, `status`, `sync`, `import`) stop with a
  message when it is missing (`config.require_webapp`), so nothing is written to a wrong place. `sync` / `import` change files
  there: say so in the report, never commit them.
- Texts: the kind "data" (on by default) is extracted as files; `texts.py` reads them (`language_F` CSV, `basedb_F` Lua tables), records
  per extract run which texts were added / changed (`out/texts.json`, same runs and baseline as the pictures), `text_browser.py`
  writes `out/texts/index.html`. `text_mapping.json` (committed) says which game text each localized `{en, de}` of the webapp's
  `data/*.json` is; it is data, edited through the editor (`text_mapping_gui.py`) or `main.py text-map`. An entry is one game text
  (`source`, with a `fill` for a placeholder the game's code fills) or `parts` (game texts and literal text, for what the game puts
  together in code: `Lv.3 Sharp Beak`), written as a template in the editor (`text_mapping.parse_template`). `text-sync --apply` rewrites
  the webapp's data files (every language, English included) and formats them with the webapp's prettier: say so in the report,
  never commit them. `name.de` in the webapp stays the game's own text: it only ever comes from here, never from a guess.
- Tags (the gallery): only the user's own, in `tags.json` (committed, `tags.py`, `{picture id: [tags]}`), edited only through the
  gallery's local server (`gallery.serve`, 127.0.0.1, `POST /tags`; the window's "Open gallery" / `gallery --serve`), not by hand.
  No automatic tagging (game tables, AI): it was tried and dropped, the user wants manual tags only; don't re-propose it.
- `history.json` (committed, `history.py`) is the only copy of which game version added or changed each picture and text (runs merged per resource version,
  and per picture / text the run, only where it differs from the first run); extract writes it at the end of every run and a cache
  that starts empty is rebuilt from it. Commit it after each game update. The "seen" pointer (`meta.baseline`) stays local.
- `cache/`, `out/` (about 1.5 GB together) and `state/` are local, git-ignored game data. Never commit them or the game's files.
- Folder rules of the webapp's images (`render.py`): `items/` and `heroes/` 144x144 PNG, `events/` WebP (a banner of about 2:1 keeps
  the game's size, anything else is cropped to 720x360), `packages/` WebP as it is. Keep these in step with the webapp's own
  asset conventions (its `CLAUDE.md`).
- The gallery page (`gallery.py`) is one Python string with its JavaScript inside; a test runs `node --check` on it, so a
  stray escape sequence is caught.
- `gui.py` and `mapping_gui.py` are tkinter: a new field must fit the window the editor opens at (`CANDIDATES_HEIGHT`, the
  fixed note lines reserve the space a selection fills in).

## Mahjong Minigame Helper

- Pipeline: `capture.py` (frames and taps through ADB) > `vision.py` (finds the tiles) > `kinds.py` (which icon a tile shows) >
  `board.py` (the mental map across frames) > `solver.py` / `solver_fast.py` (search to the end of the game; the fast one is
  compiled with numba, required) > `advice.py` and `overlay.py` (what is shown over the game window).
- Everything that differs between minigames is a profile: `profiles/<name>/profile.json` plus the learned icons
  (`kinds.npz`, git-ignored and rebuilt by `train`; `kinds_default.npz` is the committed starting point). Default profile:
  `halloween_ball`.
- `record` saves settled boards as `recordings/<profile>/<run>/` (git-ignored: the test data and what `train`, `evaluate` and
  `advice` read). `truth.py` derives the ground truth from a recorded game.
- Auto-click sends real taps to the game: do not run `run --auto-click` (or anything that taps) unless asked.

## Game AD Ranking Capture

- Pipeline: `device.py` (ADB frames, taps, swipes) > `screens.py` (which screen, map -> Duel icon -> Rank -> day tab) >
  `scan.py` (one day's list: swipe, `rows.py` reads a page, merge by rank; self-calibrating swipe length) > `capture.py`
  (all days, writes the week file) > `store.py` / `corrections.py` / `aggregate.py` > `viewer_server.py` + `viewer/index.html`.
  `members.py` + `roster.py` read the alliance's member list (Alliance Members screen, folded rank groups opened) into
  `data/members/<year>-W<week>.json` (one file per week; a day uses the latest list valid by then, weeks before the first list
  get none; after a ranking scan `roster.hints` reports names that do not match the list); `aggregate.py` counts a member missing from a day's ranking as 0 points. The screen only takes a drag
  that starts on a card: swipes that start on a header or in a gap are retried from other heights.
  `ocr.py` is RapidOCR (default engine, plus a Cyrillic one only for rows the first could not read; `symbols.py` reads names
  made of square symbols by shape). `gui.py` is the
  window (`start_gui.bat` makes the venv, installs the requirements, starts it); a task thread must not touch Tk.
  `export.py` writes the viewer as a static site (stdlib + the table modules only, the hub's build installs nothing); the hub
  puts it at `/duel/` behind the view password (`export.py --hub` adds the hub's top bar) and
  `.github/workflows/deploy.yml` deploys it on a push to `main`. The page and `viewer_server.py` share the relative
  routes `api/weeks.json`, `api/week/<week>.json` and `api/bottom.json`. The published tables hold other players' names: keep them
  behind the password.
  The viewer is translated (English, German, Russian): every text it shows is in `viewer/i18n/<language>.json`, nothing
  is hard-coded in `index.html` (a test fails otherwise); a change to `en.json` goes into `de.json` and `ru.json` in the same
  change, same keys and order, `{placeholders}` unchanged, plural forms as the language has them (translate them yourself;
  the event's German name Allianz-Duell is the game's, the Russian one is not). A new language is a file plus an entry in `LANGUAGES` in `viewer/i18n.js`.
  The viewer colours the daily points, average and median by the Duel's 9 reward phases (`config.PHASES`, `COLOR_SCALE`;
  position on the scale computed in `aggregate.py`, the page only maps it to a colour).
  The Bottom pages (`bottom.html`, `bottom.py`, route `api/bottom.json` in `viewer_server.py` and `export.py`): the Bottom 10 lists the
  own alliance's weakest members over the newest `BOTTOM_WEEKS` week files, final days only; whoever reaches `TARGET_PHASE`
  (9) every day is never listed, misses are days below `MINIMUM_PHASE` (7), R2 (vacation) is flagged but not excused. The
  Bottom P7, P8 and P9 lists (`?list=p7` / `?list=p8` / `?list=p9`, the table's `full` block) are the kick candidates: every member whose daily
  average was below phase 7 (8, 9) in each of the newest `BOTTOM_WEEKS` *complete* weeks (all six days read and final; a week in
  progress or with a day never read is skipped, the window reaches back past it).
- The only game input is taps and swipes: never start a capture (or anything that taps) unless asked, and never while the
  user may be using the emulator (they play on it too). Navigation checks the screen after every step and gives up on an
  unknown one instead of tapping around; it leaves screens with the on-screen back arrow, never the Android back key.
- `data/<year>-W<week>.json` (committed, written by `store.py`, never by hand) holds one calendar week: a day is `final`
  once a complete scan of it started after its game day ended (02:00 UTC reset, 03:00 CET); until then it is preliminary and read again. A day tab the game does not switch to has no data yet. Saturday can never be read after its reset, so
  `aggregate.closed_days` takes it as final once its game day has ended (02:00 UTC), whatever its stored flag.
  `corrections.json` (committed; sections `corrections` for OCR misreadings, `aliases` for players who renamed) and the
  tracker's rosters (`data/tracker/`, `namematch.py`) are applied *before* names go into the data files: a scan writes
  corrected names, and `capture.apply_files` (`main.py apply`, the window's "Apply corrections", run at the end of a
  scan and of a member scan) rewrites the week files and member lists after `corrections.json` or a roster changed, also
  for final days that are never scanned again. The files must hold no misspelling the corrections know; the table applies
  them once more (a no-op on a corrected file). The
  crops of rows to check are in the git-ignored `review/`. The files hold other players' names: don't paste
  them into places outside this repository.
- Layout numbers (`config.py`) are fractions of the 1080 x 1920 portrait frame; the Duel icon template is
  `templates/duel_icon.png`. A game update that moves the screens means measuring them again from a screenshot.
