# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Last Asylum: Plague - tools

Four local Python helper tools for the mobile game "Last Asylum: Plague" and its webapp, Klingo's Companion (repository
`last-asylum-plague`, checked out next to this one as `../last-asylum-pack-solver`), plus the `hub/` site with every web tool
and the `tracker_api/` reference of the API they use. They are not part of the webapp and are never deployed with it. Each tool
is a self-contained folder with its own requirements (`requirements.txt` and `.venv`; `package.json` for the JavaScript ones),
tests and `.gitignore`; they share no code. The Python tools run on Windows with BlueStacks (Android emulator) through ADB.

- `game_asset_extractor/` takes the game's pictures from BlueStacks and makes the webapp's images from them.
  Its `README.md` explains the workflow; each module's header comment says what it does, read it before changing the module.
- `mahjong_minigame_helper/` reads a tile-matching minigame's board (Phantom Treasure of the Halloween Ball) and advises
  the next tap. Advisory only by default, it taps only with `--auto-click`. Usage is in the header of `main.py`.
- `block_stacker_helper/` reads the stacking minigame's board (Joy Multiplied: hex tiles, three block groups per turn, ten of a
  colour clear) and advises which group goes on which tile. Advisory only by default, it drags only with `--auto-drag`. Usage is
  in the header of `main.py`; `start_gui.bat` opens its launcher window (`gui.py`).
- `game_ad_ranking_capture/` reads the Alliance Duel's daily ranking from the game (ADB screenshots + OCR; the names are then snapped to the alliances' rosters from the tracker) into one file per
  calendar week and shows it in a local browser page. Usage is in the header of `main.py`, details in its `README.md`.
- `hub/` is the one site of every web tool, a Cloudflare Worker with static pages and a D1 database: the squad ranking, the
  Pumpkin Caravans and "Alliances & Visitors", the Caravan Rides, the Thief Hunt, the Plunder Watch, the Arena Compare, SoIM 2.0 and the Alliance Duel rankings.
  `hub/README.md` has the pages, what they show, the setup and the layout; see "Hub" below.
- `tracker_api/` is our own OpenAPI reference of the Last Asylum Tracker (the key API and the website's routes): every route,
  every field with what it means (the undocumented ones marked), anonymized examples, and a probe that reports new routes and
  fields. It is not deployed. See "Tracker API reference" below.

## Hub

`hub/` serves `/squads/`, `/caravan-rides/` (view password, masthead group "Alliance"), `/caravans/` (and `/caravans/visitors`), `/raid/`, `/thieves/`, `/playerwatch/` (Player Watch, masthead group "Map"), `/plunder/`, `/arena/`, `/leadership/`, `/furnace/` (the Blazing Furnace, under the masthead group "Frozen Era": a public page with no API), `/territory/` (the Territory Plan, same group), `/admin/` and, behind the
view password, the Alliance Duel at `/duel/` (the viewer of `game_ad_ranking_capture/`, exported into the build). `hub/README.md`
has the pages, what they show and what their numbers mean, the setup, the layout and the free plan's limits.

- Tests: `npm test` in `hub/` (`node:test`; D1 is `test/d1.js` on `node:sqlite`). `npm run dev` runs it locally; `npm run dev:mock` runs it with the tracker mocked from `test/fixtures/map-88.json` (`dev/`, database in `.wrangler/mock`). The Worker's
  entry (`src/index.js`) may only export its handlers, or Cloudflare doesn't start it.
- Four levels (`src/auth.js`), each opening those below: public, `VIEW_PASSWORD` (the alliance: the Duel, the Alliance Duel Raid and the Thief Hunt without the base and without the place and owner of a thief until 15 minutes after it turns fair game, which only shows the kept map), `ACTION_PASSWORD` (close friends: also the
  automatic map refresh of the Thief Hunt, the button that starts a map scan at once and the automatic map scans: only a poll of `/api/map/update` with it marks a server as watched and may start a scan; without it the answer says `auto: false` and the page shows only the link to the tracker's site) and `ADMIN_PASSWORD` (the owner: everything else, i.e. the Plunder Watch, Arena Compare,
  SoIM 2.0, the admin page and the base on the Thieves map). **Nothing that holds the owner's own data may be below `ADMIN`**, and a public request
  must never make the key do more than the cache and the day's map budget allow. A tool's `levelFor(method, path)` says what a request needs; a handler
  that shows more to a higher level asks `levelOfRequest`; a page says it with `<body data-requires="view">` and marks what only a level and the ones above it
  may use with `needs-action` / `needs-admin`. The Duel's tables are static files that the Worker gates (`run_worker_first = true`: keep it).
- A failure is `fail(code, status, detail)` (`src/http.js`): `{ error: code }` that the page translates (`error.<code>` in its i18n, a test checks
  every code has a text). A cause that is the tracker's answer says so in `upstream` (its status, 0 for no answer), and the code tells our own
  limit from the tracker's (`keys_used_up`: no key had a request left, nothing was sent; `tracker_limit`: the tracker answered 429). Every 5xx is
  logged by `src/index.js` as `METHOD path status code (upstream n)`, so Observability says why; a new 5xx code needs no logging of its own.
- The key pool's `save()` writes one row per changed key into `key_usage` (the day's count in rows of `LOG_BUCKET_MS`, 5 minutes: the pool starts from a key's newest row, and the admin page's chart of the day is drawn from the same rows: `public/admin/usage-chart.js`, pure) **in one
  `batch()`**, never as a query of its own (50 a run); only today's rows are kept (`pruneLog`, the 02:40 clean-up). The soft cap on that chart is the key's budget (`PRO_DAILY_BUDGET` for the keys of `MAP_KEYS`, else `FREE_DAILY_BUDGET`) in "calls left" terms.
- Every tracker call goes through `src/tracker/` (one client, one key pool, one cache with a `maxAge` per caller; `askApi` for the lookups,
  `sendApi` for a single request such as the map scan; `keep: false` where the raw answer is too big to cache, a map). Never a second client or a
  raw `fetch` of the tracker in a tool.
- Free plan: 50 outgoing requests, 50 database queries and 10 ms CPU per run, and 5 cron triggers across all of the account's
  Workers (not all of them from this repository), so the hub has one and `src/cron.js` picks the job by the time: a new scheduled
  job goes there, not into another trigger, **and onto the admin page**: a daily job into `SCHEDULE`, a recurring one (Player Watch's map scan, every minute, with the key it uses) into `RECURRING`, with its row's texts (`job.<name>.name` / `text`, en, de, ru) and its state in `recurringJobs` (`tools/admin/index.js`); a test fails without the texts. Several rows are written in one `batch()`. The rules of each tool (limits, cooldowns,
  cache guards, what is read-only) are in its section below and in its module headers.
- SoIM 2.0 (`/leadership/`): the plan's rules are `public/leadership/plan.js`, used by Worker and page. Draft and published
  are two documents; only the admin password reads and writes them (the whole page is the admin's). Its people come from the squad snapshot (no tracker call, except an
  added id that isn't in it). Task names are the user's data, typed into the site: don't put them into the repository (it
  is public). The ready-made task names (`PRESETS`) and the position names are the game's (`UnionRankJob.txt`), the badges the game's `pic_lmcy_*` pictures, trimmed.
- A page's texts are in its `i18n/{en,de,ru,es}.json` (same keys and order, plural forms as the language has them; a test fails
  otherwise, and the pages' HTML holds no text). Spanish (`es`, neutral, informal "tú") is rolled out page by page: `hub/test/languages.js` lists the folders that have it (now the masthead, the Territory Plan and the Blazing Furnace) and says that the game's names in the data files (heroes, skills) have no Spanish yet; a page without `es.json` loads in English (the masthead stays Spanish). Add a page to that list when it gets its file, and remove the entry when the language is complete; the language and the top bar are `public/shell/`'s (its texts are also the base of every page's: `loadTexts` merges them under the page's own), as are the shared
  helpers and the drawing of the world's map (`shell/map.js`): don't copy them into a tool. `shell.css` also styles each page's `header` (its title, no bar of its own): a page
  sets `--page-width` and sticks its table heads at `var(--hub-top, 0px)`, below the bar. Player names go into a page as text, never as markup.
- Other players' names are private data: the Plunder, Arena, Duel and raid routes need a password (the squad ranking is public on
  purpose, by the user's decision), and a test or example uses made-up names. Secrets live in Cloudflare and the git-ignored
  `hub/.dev.vars`, never in the repository.
- `.github/workflows/deploy.yml` deploys on a push to `main` that touches `hub/` or the Duel. The Worker's secrets and the
  one-time setup are the user's.

### Squad ranking (`src/tools/squads/`, `public/squads/`)

- Pipeline: `job.js` (`tick`: the cron's firings every 2 minutes in the 09:00 and 21:00 UTC hours, each doing the next part of
  the snapshot: roster, profiles in batches, merge into the tables; its state is `documents` 'squads' / 'job') > `snapshot.js` (what is kept of
  the tracker's answers) > `store.js` (the squad tables of migration 0006, `squad_members` / `squad_names` / `squad_days` / `squad_readings`: `saveDay` writes what a day changes, `playerFiles` builds the
  files of the last `HISTORY_DAYS` days) > `public/squads/players.js` (pure: a player file's format) > `table.js` (`buildTable`, pure: all the page shows, built from snapshots that
  `players.snapshotsFromPlayers` rebuilds from the files; the page does it) > `ranking.js` and `app.js`.
  `GET /api/squads/data` (public) hands out the players' files of the window, built from the tables.
- The squads are the profile's undocumented `squads` (fields: `tracker_api/openapi.json`; we keep `soldier_load`, the maximum,
  and not the current `soldiers`); they are as old as the tracker's last map sighting of them, `?fresh=1` does not change that.
  The alliance is `ALLIANCE` in `wrangler.toml` (`SoIM`, capital i); a snapshot costs members + 1 requests of the key pool.
  **Nothing is written to the players before every member has been read**: a run that can't be complete (no roster, no key
  with requests left, the hour ending first) leaves the files as they were, so a half-empty snapshot can't pass as a mass drop.
- The rules are in `table.js`'s header and the README; keep them there and in the tests: a squad counts with the latest
  reading the tracker has for it (its `seen_at`, the newest snapshot on a tie), never the highest: gear moves between squads, so
  a might isn't assumed to only go up (the user's finding; a best-of window kept stale highs alive); the strongest 3 of up to 4 squads (`TOP_SQUADS`) are ranked, players are their
  `uid`, a failed profile is `squads: null` (present, adds nothing). **The history is kept for good in real tables** (the user's decision
  since the Paid plan, 2026-12-31; before it one JSON document per player trimmed to 90 days, which migration 0006 converted and 0007 deleted): a squad's state is a row of `squad_readings` only when it changes
  (`from_date`, `gone` where the squad vanished; a slot's squad on a day is its newest row up to that day), a day a player was on the roster is a `squad_days` row (`failed`: the profile could not be read), names are `squad_names`
  rows, and `squad_members` keeps once the newest day and `vip`, `level`, `troop_tier` (highest ever), `rank`, `avatar_url`, `skin_id` (latest). **The 90 days (`HISTORY_DAYS`) are only what the page is
  given**: `playerFiles` reads the rows from `windowStart(meta.date)` on (plus, per slot, the newest reading before it, which is the state the window starts with) and writes them in the file format, so the page is as it was; a leaver is in the
  files for 90 days after their last day and then left out of them, never deleted (Leadership shows the same window, the Caravan Rides' avatars everybody ever). Nothing is trimmed or deleted by the job. Keep the page's file
  format (`"="` unchanged day, `[slot]` unchanged squad, `null` failed read, in `players.js`'s header: a file must never depend on another) and the stored rows apart: a new reader asks the tables. A file also carries `vip`, `level`, `avatar_url`, `skin_id` and `troop_tier`
  once (highest ever, the avatar and the skin the latest), outside the 90 days. The page shows the avatar (an `https` link only, loaded lazily with no referrer, an empty circle
  as the fallback); the player's details show it large, with VIP, sanctuary level (the game's "Sanctuary Lv.") and troop tier as chips in the head. The heroes are stored on purpose (when a squad is new) for a
  later lineup view: don't thin them out.
- A squad whose reading is more than `OUTDATED_HOURS` older than the player's newest one, **or that shares a hero with a newer
  reading of another squad of the player** (`isSuperseded`: a hero is in one squad at a time, so the older reading is out of
  date; it catches gear moved between readings minutes apart, 2027-01-01), is marked possibly outdated (amber
  dot in the list, amber "Last seen" on the card). **The ranking doesn't count such a day** (the user's decision: gear moved to
  another squad sits on both, which inflated the totals and moved places): the player keeps the squads and total of their last
  day when none was (`heldDate`, no time limit), and has no total / place when there was none; the row's
  `outdated` (the amber dot before the sum) marks both. The player's details stay live: `days` (charts, day table) and the squad
  cards show the readings as they were, `mixed` marks the days the ranking held back (charts: hollow point, dashed lines; day
  table: amber dot). A row is faded when its newest counted sighting is older than `STALE_SQUAD_DAYS`.
- **A jump waits for the squad's next sighting, up or down** (`count` in `table.js`, `JUMP_CONFIRM` 3M, `CONFIRM_SHARE` 0.95, `PEAK_DAYS` 7
  in `config.js`; the user's rule, 2027-01-01: gear is worth 3M to about 12M and no squad gains or loses 3M between two readings by
  itself, so such a change is gear moved between squads that the tracker saw on one side only; of 37 drops that big 31 were back by the next
  sighting): the ranking counts the squad with its previous might (`rankPower`) until a newer `seen_at` shows the jump still there (a
  rise within 95 % of it, a drop no further than 105 %); a reading that came back counts as read. A rise is measured against the squad's
  peak of the last 7 days, so a squad that was down and is back where it was is a restore and counts at once (DebbySaphira, 2026-12-26);
  a drop is measured against what the squad counts with. A first reading and a reading without `seen_at` count directly. Held sums
  store counted values, so a held day is never an inflated one. The row's `pending` (slot numbers) gives the same amber dot as
  `outdated`, the card's `pending` the dot on "Last seen", and the details' `days` stay live with `mixed`. It is figured from the stored
  readings on every load, so it applies to the past days too (places, Δ). Not a percentage: the user said gear sizes, not percentages, tell a change that can't be real.
- In the table's sticky group row (left of "Top 3 squads"; above the table on a phone), single-choice sort buttons (Σ Top 3 by default, Rank, Sanctuary level, Soldier tier, VIP; `sortRows` in `table.js`, `sortBy` in `app.js`): the chosen value
  becomes the fourth column and the list's order, `#` and `Δ` stay the place by Σ Top 3, and the choice is **not remembered** (the user's decision). The Rank button's picture is
  `assets/icons/rank.png`, the user's to add (the letter R until then).
- One player's details are open at a time, and that player is in the address, `?player=<uid>` (`url.js`, pure and tested;
  `history.replaceState`, no history entries): a reload or a shared link reopens them. Opening a row keeps it where it was
  on screen, as the details that close above it shift the page.
- Pictures are the user's to add (hub README, "Pictures"): the icons `public/assets/icons/` (the soldiers' icon follows the
  tier: a squad's own `troop_tier`, stored last in its array, on a card, the player's highest on the chip), the hero names
  `public/assets/heroes.json` (`npm run heroes`, from the game's own `HeroInfo.txt` tables in `game_asset_extractor`'s output:
  never typed in or guessed), the hero pictures `public/assets/heroes/<hero id>.png` (the tracker's numeric hero id, e.g.
  `50010.png`; a hero without one shows a tile with its name). The squad cards show the hero's id, level, stars (`star` / 5),
  quality `q` (frame colour) and awakening: exactly the fields `table.js` publishes in a squad's `heroes`.

### Caravan Rides (`src/tools/caravan-rides/`, `public/caravan-rides/`)

- Pipeline: `job.js` (`fetchRides`, the daily cron at 02:34 UTC, one of `SCHEDULE` and on the admin page as `caravanRides`) reads the key API's `GET /v1/alliances/<id>/caravans/history` (Pro; fields in `tracker_api/openapi.json`, `AllianceCaravan`) for our alliance (the id from the roster the squad job reads) > `caravan-rides.js` (pure: `readRide`, `readHistory`, `rideStatements`) > D1 tables `caravan_rides` and `caravan_riders` (migration 0003, real tables, not `documents`, so the statistics are a `GROUP BY` and the Worker parses nothing) > `index.js` (`GET /api/caravan-rides/recent` and `/stats`, **view password**) > `public/caravan-rides/` (`format.js` pure: the sorting, the wagons' places on the big picture).
- **Every player is their uid** (`player_id`), never a name: the riders table is keyed `(ride_id, role, uid)`, a name is what they were called on that trip and the statistics show the newest. Roles: `coachman`, `vip`, `guard` (the guest) and `passenger` (with a `wagon`). `caravan_riders` copies the trip's `departed_at` so the statistics read it alone.
- The tracker keeps 30 days; the hub keeps every trip for good. The daily run reads the last `LOOKBACK_DAYS` (3) with `since` (a trip's plunders are only complete some time after it; a re-read trip replaces its row and riders), the first one everything and sets `documents` 'caravan_rides' / 'job' `{ backfilled }` only after the last page, so an interrupted backfill is tried again. Pages are `PAGE_SIZE` (25) trips, each written as it is read (10 ms CPU per run is thin for the JSON: watch Observability on the first run).
- **Seen in a real answer** (2026-12-30, one trip): `guard_squad_power` is a list of numbers (summed into `guard_power`, the squads kept one by one), the loot an object of the game's item keys to amounts (kept in the row's JSON, never shown), a wagon holds up to six passengers, and a failed plunder is listed (`won: false`) but not counted in `times_plundered`. The roster's `union_id` is at the top of its answer (not under `alliance`). A trip without an id, a departure or a coachman is skipped, a page of which none can be read is `upstream_changed`. The coachman's and the guest's avatars come from the squad snapshot's player files (`avatar_url`, `json_extract` in `index.js`): none for somebody who isn't in it.
- The page shows the newest 14 trips, two weeks (`RECENT`; each row says how the trip ended with an outcome label (`outcome` in `format.js`: perfect where nobody tried, defended, plundered; an expanded trip's plunder result is seen from the trip: red plundered, green defended), the defence as the guard squads' total with a bar against the strongest of the list, golden trips with a gold edge; the VIPs and Guards table has a column each for the VIP and the Guard rides; Passengers, then Defence drop out as the window narrows, a phone gets two lines a trip; all of it in `public/caravan-rides/` (`app.js`, `style.css`, `format.js`), the Worker unchanged; one open at a time: panels for the crew, the defence (the three guard squads, or the coachman's own power where the trip has no squads, as with a VIP) and every plunder attempt, failed ones included, above a card per wagon with its up to six passengers) and three statistics over everything recorded, with no date filter (the user's decision): coachmen, VIPs and Guards, passengers, by rides, last ride or name (a second click on a heading reverses it).

### Pumpkin Caravans and Visitors (`src/tools/caravans/`, `public/caravans/`)

- Pipeline: `index.js` (`handle`: `GET /api/caravans/list?kid=`, `/foreigners?kid=` and `/raid?kid=` read the server's map from the tracker's **key API**, filter it
  and keep only the filtered answer; `/api/config` hands out the home server) on `caravans.js`
  (pure: `findCaravans`, `CARAVAN_QUALITY` / `CARAVAN_PLUNDERED`, `TRAIN_KIND` / `TRAIN_PLUNDERED_LIMIT`), `foreigners.js`, `hives.js` and `raid.js`. **The map tool** (`src/tools/map/`, `/api/map/update`) holds what every map page shares:
  `index.js` (`handleView`, the scans: `GET` / `POST /update?kid=`, below, `scanForWatch`, `cronKeys`, `HOME_VIEW`), `map.js` (the envelope, the clock, the lenient row readers, `viewDueAt`, `parseKid`), `bounds.js`,
  `update.js` (the scan's state), `auto.js` (pure: when the Worker scans by itself) and `usage.js` (the day's map budget). The views of a map all go
  through `handleView` (the thieves too), so the cache, the lease and the budget are the same. **Our own server's map is read once for everything its pages show**
  (`HOME_VIEW`: **no `layers` parameter, the tracker answers every layer** since the Paid plan (2026-12-31): `cities`, `resources`, `thieves`, `caravans`, `mechs`, `royal_city`; parsed once, kept as `view:foreigners:<kid>`, `view:thieves:<kid>` and `view:territory:<kid>` with the same time, so Visitors, Thief Hunt and the Territory Plan are always one scan
  and one request; a Thieves request can now be the one that pays the ~3 MB parse: watch Observability for CPU exceeded on `/api/thieves/list`, and if it happens let only the request that sees a scan `done` read it); a bubble server is read for `caravans` (`LIST_VIEW`).
- **The data is the key API's `GET /v1/map/<server>?layers=`** (a **Pro** key; the website's own `/api/map` answers 403 since 2026-12), in the shape of
  `tracker_api/openapi.json` (`getMap`): named fields, times in Unix seconds, `scanned_at` and `age_sec` (their sum is the tracker's own "now", `serverMs`).
  Each look is **one request of the key** whatever the layers (we ask for `caravans` for a caravan server and for everything, with no `layers`, for the home server: one read for all its pages, with the home key where there is one; 2.3 MB on server 127), and a map is
  several MB (the visitors view parses about 3 MB of `cities`: the free plan's 10 ms CPU is thin there; watch Observability). **The `caravans` and `thieves`
  lists were EMPTY on every server when this was written (their events were off), so the shape of their rows (`owner`, `found_by`, `from`, `to`) is read
  leniently and not checked against real data**: say so where it matters, replace the fixture's rows with a real answer when an event runs, and run
  `npm run probe`. Rows that cannot be read at all are `upstream_changed`, never "no caravans".
- **Who may cause what** (the pages are public, the key is not): only the **offered servers** are ever looked at (`SHORTCUT_SERVERS` for the caravans, our own
  server for the visitors, the thieves and scans, `RAID_SERVERS` for the raid and its scans on the game's Saturday; `public/caravans/servers.js`, shared by the Worker and the page): any other is `server_not_offered`
  before a cache or the tracker is touched, and the page asks nothing for it (no free server field, none through `?server=`). A view is kept
  until a newer map can exist **by the map's own clock** (`viewDueAt`: its `scanAt` + `KINGDOM_GAP_MS`, 10 min, the least time between two scans of a kingdom, by anybody; a caravan is on the road for ~14, and a longer reuse once hid five of them), so a map read when it was 4:55 old is read again 30 s later, not 5 min; never sooner than `REREAD_MIN_MS` (30 s) after a read, and a map already older than 5 min is read again every `OVERDUE_REREAD_MS` (60 s) while somebody looks; it ends early when a scan of the server was seen to finish (`doneAt`); a kept view's clock runs on (`serverMs`); **the tracker seems to reuse its map answers for ~30 s** (not in its docs, seen once: `cache-control: max-age=30`; the docs only say to read the finished job's `map_url`, which `scanMapPath` does when it is an address of the key API's own map, and the Worker logs it as `scan job <id> of server <kid> is done, map_url: ...` so its shape can be read from Observability), so a read right after a scan can still be the old map: a scan seen `done` (`scanSeenAt`) is waited for in the map's `scanAt` (`scanMissing`: asked again, not faster than every 30 s, for 10 minutes; meanwhile `stale: 'pending'` and the pages ask again after 35 s);
  of several looks at once one reads the map (`claimLease`, let go when the view is kept, but held 30 s after a failed read so that the tracker is not asked over and over), the others get
  the kept view marked `stale` (`busy`) or `map_busy`; looks and scans together have a daily budget of their own (`MAP_DAILY_BUDGET`, 1000, `usage.js`,
  `documents` 'map' / 'usage', shown on the admin page): used up, the kept view is shown (`stale: 'budget'`) or `map_budget_used`. A failed read also
  shows the kept view (`stale: 'failed'`), except an unknown server. Don't add a way around any of these (no `nocache`, no polling of the map).
- **Scans** (`src/tools/map/`: `update.js`, `auto.js`, `handleUpdate`). The tracker's rules, as the maintainer gave them: **a kingdom can be scanned every 10 minutes at most, by anybody** (the maintainer said 5, but the tracker's `fresh` answers, `next_update_after_sec`, showed 10)
  (`KINGDOM_GAP_MS`; a `fresh: true` answer carries `next_update_after_sec` and the Worker takes its word), and **a Pro key starts one scan per 10 minutes across all servers**
  (`KEY_GAP_MS`; a 429 `update_cooldown`). **The Worker scans by itself, but only for servers somebody has a page open on**: every page polls `GET /api/map/update?kid=`
  (30 s while idle, 2 s while a scan goes, not while the tab is hidden), the poll marks the server watched for 90 s (`documents` 'map' / 'watch', `WATCH_MS`) and the same
  request starts the next scan when `pickScan` says one is due: a key's slot is free (`documents` 'map' / 'slots', per key: `{ nextAt }`), the kingdom's 10 minutes are over, no scan of it
  goes, the budget has room. **The Pumpkin Caravans page (a caravan server) is manual first**: its first scan must be started by hand (the button, action password); that arms the server (`documents` 'map' / 'armed', `ARM_MS` 30 min), and the page then polls with `auto=1`, which keeps it watched and armed. A page that has just opened a server, or changed to it, is manual again (`createMapUpdate`'s `manualStart`: the client sends no `auto=1` until its own button press, `reset` on a server change), and the answer says `manual: true`; the home pages are automatic from the first visit. No cron of its own and nothing is scanned while nobody watches (**the one standing watcher is Player Watch**: switched on by the admin with a non-empty list, it makes the home server count as watched, see its section), and **a public request starts no more than that: don't add a way around it**. The home server goes first (Thieves, Visitors,
  Plunder Watch), but of two due servers the one whose map is older goes first, so a caravan server is not starved. **More Pro keys shorten the interval by themselves**:
  `usableKeys` (every key of `LAT_API_KEYS`, or the indexes of the optional `MAP_KEYS`, less a key that answered 403 `pro_required` today: left out until the UTC day ends, unless the admin page's "Try it again now" next to the key, `POST /api/admin/keys/pro`, takes it back after a renewed membership) share the 10 minutes (`intervalMs`: never under the kingdom's 5).
  `POST /api/map/update?kid=` (action password) is the same start a little early, with the same checks, and is answered with the countdown where a slot isn't free; it is `POST /v1/map/<server>/update`
  sent with the key whose slot is first (`sendApi(..., { only })`); two at once send one (lease `scan`). A refused or failed start leaves the server alone for a minute (`FAILED_RETRY_MS`; an outage for its
  5 minutes); joining somebody's scan, a `fresh` answer and a failed scan don't use a key's slot; a 429 that is only a cooldown must not put the key out of the pool (`sendApi`).
  `GET /update` also follows the job **for anybody** (`GET /v1/map/jobs/<id>`, free, not more than once per `poll_after_ms`, `counted: false`), moves the stored state on (`tracker_cache`
  `view:update:<kid>`: `job`, `nextAt`, `doneAt`, `scanSeenAt`, `scanStartedAt`, `problem`) and answers it with what the countdown needs (`publicState`: `nextAutoSec`, `behindHome`, `manual`, `doneAt`);
  a job nobody follows is given up after 3 minutes (`lost`; that also sets `doneAt`). The pages load the map again when `doneAt` moves. The box is one shared piece:
  `public/shell/map-update.js` (the polling, the button `needs-action`), `map-countdown.js` (the ring: pure `countdownOf`, `waitSec`) and `map-update.css`, `updateKind` in `shell/format.js`, used by the
  caravans, visitors and Thief Hunt pages; their `update.*`, `stale.*`, `age.*`, `summary.scan` / `summary.read*` and the tracker's `error.*` texts are in `shell/i18n` (`loadTexts` puts a page's own texts over the shell's, so a page overrides one only where its wording differs, e.g. a different `error.not_found`); a text two map pages share goes there, not into both pages. The helpers that use them (`ageText`, `durationText`, `errorText`, `viewAgeBox`, `scanGapLeft`) are `shell/map-age.js`. **The admin's box also has a link to the tracker's own map page** (`mapUrl`, `needs-admin`: the tracker's own map update is for its Pro members only; a box with nothing but that link is hidden for everybody else; it was for every level, also
  while a scan goes, until the site's update became Pro only): the site's own "Update Map" button has a cooldown apart from the API key's, so both are offered to the admin; a scan started there is not ours and isn't followed (the next read shows it).
- The page draws a map of the world (0 to 1000 both ways, Y upwards: top left X 0 : Y 1000, bottom right X 1000 : Y 0; the user's
  definition). Its edges are the tracker's `bounds` (`bounds.js`, `{ min: 1, max: 1000 }`, sent on in every answer): the playable squares are `min` to
  `max - 1` (X and Y 1 to 999, checked in the game by the user), `max` and 0 are the border line, drawn darker around the ground (its colour follows the game's era: `ERA` in `public/shell/map.js`): per caravan a numbered dot, a line to the destination and a ring on it. The dot is `positionAt` (`public/caravans/format.js`): a
  point on the straight line from start to destination by the elapsed time, an assumption (the data has no position), not checked in the game.
  The map is as wide as the table (side by side from 1060 px), and the row the pointer is on lights up its caravan on the map (`setHot` in `app.js`).
  A row's `kind` (the user's word, not yet seen in data) is `1` for a regular caravan and `2` for a **Golden Train** (alliance caravan): the finder lists the regular ones as
  `caravans` (top quality, never plundered) and the trains apart as `trains` (also top quality, `quality_name` `UR+` = quality 6, but plundered fewer than twice, `plundered` is sent), a train is never one of the caravans.
  The page shows the trains in a table of their own (numbers G1, G2 ..., with how often plundered) and on the map with `assets/icons/map/train_gold.png` in gold, mirrored like the cart where it travels to the right.
  The table shows the same estimate as "Now ≈" (instead of the start, which is in the dot's hover text).
- A caravan is on the way while it arrives after the map's own clock (`serverMs`, not ours); the page counts down from that clock and
  drops what has arrived. Server time is UTC−2 all year (`serverClock` in `public/caravans/format.js`, written `23:15 ST`).
- The server is chosen with the bubbles (`SHORTCUT_SERVERS`: 98, 100, 107, 110, 113, 118, 125, the user's list) and kept in the address as `?server=`
  (`history.replaceState`), else in `localStorage` (only a server that is still offered).
- Our own server (`homeServer` in `src/base.js`: the `kid` of the Plunder Watch's stored profile `me`, so a server transfer follows the next refresh, else `SERVER` in `wrangler.toml`'s `[vars]`; `GET /api/config` hands it to the pages, which keep it in `state.home`), has a page of its own, `visitors.html` titled "Alliances & Visitors" (no server number in the title; the same `app.js`, `VISITORS` from the `<body>`'s `data-page`; no
  server picker, no `?server=`; header links between it and `index.html`; the caravans page has no bubble for it): not the caravans but the players on its map
  whose `home_server` (above 0) is not the map's own, as dots (blue = `shielded`, red = not) and table rows (`foreigners.js`,
  `GET /api/caravans/foreigners`). Its map also shows the alliance hives (`hives.js`: at least 15 players of one alliance in a 40 × 40 square that are 40% of it
  (20% for a second base), or more than 30; the numbers were set from five real maps, see the file's header; a dashed box drawn around the
  players with the tag; `hiveRule` comes with the answer so the page's text follows the rule).
- **Alliance Duel Raid** (`public/raid/index.html` on the caravans' script, `RAID`; `raid.js`, `GET /api/caravans/raid`) is the visitors page for a bubble server of `RAID_SERVERS` (99, 106, 111): level 30, unshielded, at
  least 100M power, home server known and not our own; red if of the map's server, yellow if not, plus that map's hives. Our alliance's members there (`allies`: the tag of the stored `me` and home server our own or unknown, any level, power or shield) are blue dots on the map, listed in a table of their own. The page and `/raid` need the **view password**. Only on the game's Saturday (`isRaidDay`):
  any other day the page says there is no raid and the Worker answers `no_raid` (and offers no scan of the server). It is manual first, like the caravans page
  (`manualStart`).

### Thief Hunt (`src/tools/thieves/`, `public/thieves/`)

- `GET /api/thieves/list` (**action password**; **no `kid`**: the server is always `homeServer(env)` of `src/base.js`, the kingdom of the stored profile) is the
  caravans' `handleView` over the key API's `thieves` layer (same cache key scheme `view:thieves:<kid>`, same `viewDueAt`, budget and lease, only the filtered answer
  kept); `thieves.js` is pure (`findThieves`, `levelOfPower`, `FAIR_GAME_MS`). A row has `x`, `y`, `level`, `power`, `leaves_at`, `protected_until` and `found_by` (see the
  caravans' note: never seen with data, read leniently). The level is the API's; where a row has none it is looked up by power (`LEVELS`, copied from the
  tracker's old `/static/thief_leaders.json`, levels 5 to 100): unknown power = level `null`, shown as `?`.
- **The base is the owner's private data**: the answer carries `me.tag` (the alliance tag) for the action password and `me` with the place of the base
  (`nick`, `kid`, `x`, `y`) only for the admin password (`levelOfRequest`); the page draws the base only when `me.x` is there. Keep it that way.
- The server's rule: a thief is reserved for its own alliance until less than 3 h of it are left, then fair game. **Our alliance's thieves follow the same rule**
  (the user's word: reserved for the first hour, then fair game); they are only drawn blue. **Our alliance is never hard-coded**
  (`ALLIANCE` in `wrangler.toml` is the squad ranking's, not this page's): it is the `abbr` of the Plunder Watch's stored `me`, i.e. of the user's own
  profile as last refreshed, added to every answer outside the shared cache as `me.tag` (`''` when there is none: nobody is "own"). The page's
  `thiefStatus` (`public/thieves/format.js`) gives `kind` `fair` / `reserved` from the time alone, plus `own`. Keep it that way.
- The page shows two tables (fair game, reserved; the status is their icon, `assets/icons/attack.png` / `waiting.png`) and a map with a fair thief as its picture
  and a reserved one as a dot. The bell (`tw_alert`) beeps and notifies when a thief turns fair game (`newlyFair`, `checkAlert` in `app.js`): what is there at the first
  look never alerts, the `seen` set covers every thief that is there, also the ones the level filter hides or the user dismissed, so widening the filter or undoing a
  dismissal doesn't alert. A dismissed thief (✕, `tw_dismissed`, `{ id: goneAt }`) is hidden in this browser only, by the user's decision: nothing is stored on the Worker.
- The page has **no server picker** (the user's decision: only the home server; so the test server 88 can't be looked at any more), shows the same map scan
  line (`shell/map-update.js`, `reload` = a quiet search) and the shared map (`shell/map.js`); the base is drawn like the Plunder Watch's.
- The level filter is a range, `Level [5] – [100]` (the user's choice of look: plain numbers, `LEVEL_STEPS` 5 to 100 in steps of 5, no
  "All" / "Any"): 5 as the lowest and 100 as the highest mean no bound. It lives in `localStorage` (`tw_minlevel`, `tw_maxlevel`); a thief with an
  unknown level always shows.
- The herbs a thief gives depend on its level alone: `HERBS` in `public/thieves/format.js`, the user's figures.

### Player Watch (`src/tools/playerwatch/`, `public/playerwatch/`)

- A list of players (set by the admin, by name or uid; only the uid is kept after the first lookup, so a rename is followed) that the Worker watches
  and reports to Discord / Telegram: shield dropped (or open when first seen), moved (shielded or not), renamed, alliance changed (also to or from none),
  plus list changes (nothing technical: a stalled map is only logged), and **gatherings** (below). The page shows the same on a map (red unshielded, blue shielded). The view password sees it, the admin edits
  (`levelFor`: `GET /state` view, `POST /telegram` public with its own secret, the rest admin). Channels are Cloudflare secrets only (`DISCORD_WEBHOOK_URL`,
  `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET`, each optional, comma-separated): never in D1 or the repository, and the page only shows counts.
- **Gatherings** (the map's `resources` layer, read with the rest of the home map: `gatherOf` / `newGathers` in `detect.js`, field meanings in `tracker_api/openapi.json` `MapResource`): a resource field whose `gatherer.player_id` is a watched uid is
  a gathering `{ uid, kind, type, resourceId, level, x, y, amount, perHour, startedAt, endsAt }`, kept per player in the 'seen' document (`gathers`) and handed to the page. **The kind is the game's, by `resource_id`** (`kindOfResource`): the tracker's `food` is the Farm
  (grain), `wood` the Lumberyard (timber) and `iron` the Herb Garden (herb); diamond mines have their own ids (a table in `detect.js`) and none was ever in an answer, so a diamond's `type` is a guess (an unknown kind shows ⛏️ and the tracker's word). **The end is an estimate:
  `gather_started_at + amount / gather_per_hour`**: `amount` does not shrink while somebody gathers (it equals `capacity` on 87 of 90 gathered fields), so "the amount left" is the whole field's; on all 141 gatherings seen the end lay after the scan.
  **Told once per gathering, at its start** (a new `uid:x:y:startedAt`; a player added or a Worker without kept gatherings tells what is going on then; the end is not told), **in a message of its own** (`gatherLine` in `messages.js`: 🌿 herbs, 🌾 grain, 🪵 timber, 💎 diamonds, with the time left), sent after the
  shield / move lines; not taken by any channel it stays pending like those. A map without a `resources` list (`gathers: null`) compares nothing and forgets nothing. The page lists a player's gatherings as lines **within their row** and draws the fields on the map
  (the game's `assets/icons/<kind>.png`; `diamond.png` is the user's to add, a coloured dot until then) with the time left and a dashed line to the player's city; a gathering whose estimate is past is only in the row ("estimated to be over").
- **The cron runs every minute** (`* * * * *`): a daily job takes its own (even) minute, every other minute is `playerwatch.tick`, so the two never share a run's limits. A tick waits up to 50 s for the scan it started (20 to 40 s) and reads the map in the same run.
- **Position and shield exist only as of the tracker's last map scan** (`?fresh=1` doesn't change them), so the cron (Player Watch's `tick`) starts the home server's scans
  itself (`scanForWatch` in `map/scans.js`: the page polls' slots, kingdom gap, map budget and leases; a reading about every 10 minutes, the kingdom's own gap, whatever the number of keys,
  about 288 of `MAP_DAILY_BUDGET` a day) with **its own key** where one is set (the secret `PLAYERWATCH_API_KEY`: appended to the pool by `keysOf`, taken only by name
  (`take(index)`), so the other tools never use it; the same key as one of `LAT_API_KEYS` is allowed, then it stays shared; its scans, map reads and profile lookups use
  that key alone, and a pool without one lets them use the general keys; a separate own key is **reserved for the home server**: it scans home for every poll and button of a home page as well, and the
  general keys scan every other server and never home, so a caravan page doesn't start a home scan or wait behind one, unless the own key answered `pro_required` today: `homeKeyReserved` in `map/keys.js`; while the cron scans, the home pages scan nothing and only follow it, `cronScans`) and reads the `playerwatch` build of `HOME_VIEW` (`findWatched`, the watched uids come from `context`), so any look at the
  home map feeds it. This is the one exception to "nothing is scanned while nobody watches": the cron scans **whether Player Watch is switched on or not** (its switch, `active`, is only for the notifications: switched off, the tick still scans, reads the map and follows the listed players, gatherings included, and posts nothing but list changes; what happened meanwhile is recorded as seen, so switching on tells nothing old; an empty list reads no map), unless the admin page's switch for the scans (`PUT /api/admin/scans`, `map/cron-switch.js`, the document 'map' / 'cron' `{ off }`, with a second click as the safety prompt) is off; then the home pages (Thief Hunt, Alliances & Visitors) scan the home server themselves, with the general keys too where the own key has no Pro.
- Two documents so an edit and a tick never overwrite each other: `playerwatch/list` (admin routes only: `active`, `players`) and `playerwatch/seen` (the tick only: last readings,
  `announced`, stall state). News no channel took stays pending (the old reading is kept). A player the home map doesn't list is read from the profile at most once an hour.
- Watch Observability for CPU exceeded on the cron (the ~3 MB map parse about every 10 minutes on 10 ms).

### Plunder Watch (`src/tools/plunder/`, `public/plunder/`)

- Pipeline: `index.js` (`handle`: the `/api/plunder/*` routes behind the admin password, reading the list too; `refreshAll` for the
  cron at 02:30 UTC and the manual refresh) on `watchlist.js` (pure: `entryFromProfile`, `distance`, `sortTargets`, `validRatio`).
  State: `documents` 'plunder' / 'state' = `{ me, meName, targets: { uid: entry }, refreshedAt, lastAttemptAt }`.
- A refresh costs targets + 1 requests of the key pool. A Worker run sends 50 at most, so with a full list (`MAX_TARGETS`, 50) the own
  base is read in a second run (`refreshBase`: `POST /refresh/base` from the page, the cron's 02:32 firing); a manual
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

### Territory Plan (`src/tools/territory/`, `public/territory/`)

- A page of the "Frozen Era" group for the home server's 13 by 13 territory grid (cities and strongholds around the Royal City): the map is drawn like the community
  planner's (FLOK, same SVG measures and alliance colours; the game's structure was taken from it and, by the user's decision (2027-01-02), the final state of its plan (`public/territory/targets.js`: which alliance each of 100 tiles ends with, read from its Final step), nothing else of its plans), and the admin plans which tiles **our alliance
  (`ALLIANCE`) takes next and which it abandons**, in **steps**: the state is `{ version, owners, steps: [{ take, release, date? }] }` (`date`: an optional "YYYY-MM-DD" the step is planned for, a note only) (1 to 10 steps; a document without `steps` reads as step 1), step n
  rests on the owners with steps 1 to n-1 done (`chain` / `foundation`), "Implemented" (`implement`) applies step 1 to the hand-made owners and moves the others down, changing a step
  keeps the later steps (what the change no longer allows is invalid there, red with its reason), only the last step can be removed. The rules (`public/territory/plan.js`, pure, shared by the page and tests), per step: at most 6 cities + 4 strongholds held at once,
  at most 3 cities + 2 strongholds taken in the step (it is one day's batch), a take must touch (diagonals count) a held tile or an earlier take; a tile marked for
  abandoning counts as a neighbour only while below the held limit of its kind, at the limit the abandon happens first. **Protection:** a take on a territory whose `protected_until` is after the end of the step's planned day is refused (`protected`; the day is the game day, ending at 02:00 UTC of the next date, `dayEnd`; a step without a date isn't checked, nor a tile an earlier step gave up). Not enforced: staying connected after an abandon, level unlock days, RES.
  No buff sums or day slider, by the user's decision. Each tile's hourly income (Fire Crystals; Charcoal from strongholds) is stored in `grid.js` (`tile.income`, `CITY_CRYSTALS`, `STRONGHOLD_INCOME`); it is shown only as the Charcoal and Fire Crystals per hour columns of the "Territories per alliance" table, for everybody (`tally`, which also sorts by them after the total: Fire Crystals, then Charcoal), nowhere else yet, by the user's decision.
- **Owners** = the tracker's `mechs` layer (`findTerritories`; read with the home map in `HOME_VIEW`, no extra request; the `royal_city` layer of the same read gives the Royal City's holder, `royal`: its colour, tag and alliance name on the map and the framed tile, never a tile of the plan) where it lists a tile, else the admin's hand-made owner
  (any tile to any alliance: "Owners" mode). `mechs` was EMPTY on server 127 on 2026-12-25 and carries all 168 territories since 2026-12-27 (real rows: `tracker_api/openapi.json`, `MapMech`); the hand-made
  owners stay for tiles the list doesn't hold. **Protection:** a row's `protected_until` (Unix seconds, compared with the map's own clock) is kept per tile (`protectedUntil`); the map draws a
  translucent shield bubble on a protected tile and the time left ("2d 6h", "5h", "<1h", rounded down) above the name or, on a tile nobody holds, above the icon (the take's badge then sits bottom right).
  Not on a tile an earlier step takes or gives up. Only shown, no rule uses it (a protected tile can't be attacked until it ends).
- **Access:** the map, its table of territories per alliance and the hand-made owners are **public** (`GET /map`, `GET /state` without `steps`); the plan (the Plan card, `steps` in `GET /state`, so also the takes and releases on the map) needs the view password; admin edits (`PUT /state`, version-checked: 409 `stale`). State: the plan tables (`territory_plan`, `territory_plan_steps`, `territory_plan_marks` with the order of each list, `territory_owners`; `store.js` reads and writes them as the document
  (`{ version, owners, steps }`, `owners` = `{ "x:y": alliance id }` of the hand-made owners).
- **Show protection timers** (checkbox under the map, on by default): draws the protection bubbles and the time left on the map and in the info box. An off is kept in this browser (`localStorage` `tp_protection` = `0`); on is the default and stores nothing. The JSON export always has the protection data.
- **Alliances are their tracker id, not their tag**: the tracker's `alliance.id` (`allianceId` of a tile and of `royal`) is the key of the change detection (an alliance that renames itself, WLV to WINK, is no change: only the tag in the snapshot moves), of the colours (`ALLIANCES` in `public/territory/alliances.js` lists `{ id, tag, color }`; the listed tag is only shown for a tile set by hand where the map doesn't name the alliance; an unlisted alliance's fallback colour comes from its id), of the table of territories per alliance (a renamed alliance stays one row), of our own alliance in the plan (`ALLIANCE` of wrangler.toml stays a tag, resolved to our id through `ALLIANCES`, else through the map) and of the hand-made owners (`{ "x:y": alliance id }`). A new alliance for the Owners palette needs its id in `ALLIANCES` (the ids are in the tracker's map: `alliance.id`). The Recent changes list shows an alliance by the tag the map has for its id now, so a later rename relabels the old entries by itself.
- **Export JSON** (a button styled as a link in the top right corner of the map card, for everybody like the map): downloads the current situation, never a plan step, as `territories-<server>-<date>-<hhmm>.json`: the 168 cities and strongholds with x, y, type (City / Stronghold), level, bonus (`Herb +5%`), RES (strongholds), the tracker's name and state, the owner (the alliance's `id`, tag, alliance name, `source`: `tracker` or `manual` for a hand-made one, which has no name), `protected` and `protected_until` (Unix seconds and ISO text, always, whether or not the timers are shown), plus `map_updated_at` (when the tracker scanned) and `exported_at`, both Unix seconds with an ISO text, a `format_version` (2) and an `alliances` list (`id`, `tag`, `name`, `cities`, `strongholds`, `royal_city` for each alliance that holds a territory or the Royal City). Key on the id: a tag changes when an alliance renames itself. No player names. The format is documented in the header of `public/territory/export.js`.
- **Off the final plan** (the mismatch card, between the Unlocks card and the Recent changes, for everybody like the map; `renderMismatches` in `app.js`, `mismatches` in `targets.js`): the territories that a wrong alliance holds on the live map (the tracker's owners and the hand-made ones, never a plan step or a history day) against `TARGETS` (`{ "x:y": alliance id }`, ten tiles for each of ten alliances, kept in the repository and public by the user's decision). **Only a wrong holder counts**: a tile nobody holds yet and a tile the final plan leaves to nobody are no mismatch. A row is a Recent changes row (a click frames the tile). The yellow stars stay **our alliance's tiles only and for the view password or more** (`starred()`: `targetsOf(ourAid())`); the other alliances' targets show nowhere but in this card.
- **Time until cities become contestable** (the "Unlocks" card, `unlocks.js`; between the Plan and the Recent changes, for everybody): the kingdom-wide moments the higher city levels (Lv.3 to Lv.6) and the Royal City unlock, one row each with a timer that runs down to the second, and the moment in the viewer's local time. A row disappears when its moment is reached, the whole card when none is left. The moments are in `public/territory/unlocks.js`, **stored in game time** (UTC-2: game 00:00 = 02:00 UTC = 03:00 CET); add the next one there when the game announces it.
- **Map history** (a bar under the map, for everybody like the map; `public/territory/replay.js`, pure): a slider with **one step per game day**: the map as it stood at each daily reset (02:00 UTC = 03:00 CET, shown in the viewer's local time) from the first reset after the oldest recorded change on, and **Now** (the live map) at its end, with previous / next / Now buttons and the selected moment as its headline (on a past day a short note explains the outline; the bar keeps its height). It is **ownership only** (no protection timers, no plan marks, no hand-made owners): the page undoes the recorded changes (`GET /api/territory/changes`) from the tracker's owners now, newest first (a take gives the tile back to its `from`, an abandon to the alliance that gave it up; an alliance wears the tag the map gives it now), so a day is as rough as the changes' dates (the scan that showed them). The tiles that changed hands in the day before the shown step are outlined in white (net: a tile taken and lost again within the day is not), Now has no outline. The table of territories per alliance follows the step; a click on a tile only frames it (read-only, the notice says so for the admin). No changes recorded: no bar. Where the route cuts off older changes (`truncated`, over 2000) a note says so.
- **Recent changes** (a card under the Plan, for everybody like the map): the ownership changes (an alliance took a city, a stronghold or the Royal City, from nobody or from another alliance, or abandoned one; the Royal City from the first read that lists it), newest first, with the alliance's colour, a green TAKEN or red ABANDONED pill, the tile ("← FLOK" in red for the alliance it was taken from) and a rough time ("by 11:34", in the viewer's time zone, named under the list; the tooltip has the two scans it falls between; a click frames the tile, a second one lets go). **All changes are kept for good**; the page shows the newest 10, "Show more" up to 50, which makes the card longer (`GET /api/territory/changes` gives `{ changes, truncated }`, the newest 2000: the card takes 50 of them, the map history all). The tracker has no capture time (`fight_at` is of unknown meaning), so `src/tools/territory/changes.js` compares each read of the home map with the last snapshot (`territory_scan` and `territory_tiles`, read as `{ kid, scanAt, tags, ids, until }`) and dates a change by the two scans around it; the `afterRead` hook of `HOME_VIEW` in `handleView` records it (no request of its own), one `territory_changes` row per change (`{ id, kind, tag, from, aid, fromAid, at, since }`, `id` the tile, `aid` and `fromAid` the alliance ids; the key is `(at, tile)`, so the newest ones are one indexed query). Nothing is recorded on the first read (the baseline), for another server, or for a scan that is not newer; a tile taken and lost again between two reads is not seen; hand-made owners never count; a change of tag under the same alliance id is none. The list fills only as the map is read (a page visit, a scan from the hub, Player Watch after a scan). The protection ends are recorded too, for a later version of the map history, which replays ownership only for now (nothing reads them): a `territory_protections` row = `{ id, until, was, at, since }`, one row when a tile's `protected_until` is a new end (more than 60 s from the last known one, `PROTECT_JITTER_S`), the last ends in the snapshot's `until` (`territory_tiles.protected_until`). They are a table of their own so that the changes the page lists are not diluted.
- **The map follows Player Watch's cron** (the page never starts a scan; the button starts one early): the update box (`createMapUpdate({ follow: true })`, for everybody) polls with `auto=0`, so it follows a scan but never marks the
  server as watched and never starts one (the normal poll of the home server with the action password does, on every other page). For the home server the Worker answers such a poll `manual: false` with the countdown to the cron's scan while the cron's scans are on
  and a key of the cron's may scan (`cronKeys` in `map/keys.js`, its own key if it has one); the ring is the countdown, then a spinning wheel ("updating the map…", `countdownOf` with `spinner`) until the new map is shown (`newerMapDue` in `territory/app.js`: the map shown is older than the kingdom's 10 minutes, or `stale: 'pending'`; the Worker's countdown restarts when the scan starts and doesn't decide it), polled every 10 s
  (`FOLLOW_MS`: reads of the Worker's state, no request of the tracker's key), and after 5 minutes without one `OVERDUE` ("no new map yet", one poll a minute until a new map appears). A `manual` answer (the cron's scans switched off, no key that may scan) hides the box for visitors without the action password and stops their polls.

### Arena Compare (`src/tools/arena/`, `public/arena/`)

- Pipeline: `index.js` (`handle`: the `/api/arena/*` routes behind the admin password, reading the list too; `refreshAll`, the daily cron run at 02:40 UTC, **paused
  since 2026-12-13**: the website routes it reads answer a Cloudflare challenge (403), so adding a player fails too; adding a player reads them at once; **there is no manual refresh**) on `state.js` (pure: the state, 30 days of history per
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
.venv/Scripts/python -m pytest -q          # the tool's tests (game_asset_extractor: 222, mahjong_minigame_helper: 64, block_stacker_helper: 113, game_ad_ranking_capture: 174)
.venv/Scripts/python main.py --help        # the CLI (game_asset_extractor and game_ad_ranking_capture: also gui.py / start_gui.bat; mahjong and block_stacker_helper: gui.py / start_gui.bat)
```

`hub/` (Node 22+, no dependencies): `npm test` (`node:test`, no network and no Cloudflare needed); `npm run dev` runs the Worker and the pages locally,
`npm run heroes` / `npm run skills` regenerate the hero and skill names after a game update (see its README).
`tracker_api/` (the same: `npm test`, 27 tests on the spec and the checks; `npm run probe` calls the live API, about 10 requests of the key, see its README).

Tests use small inline data and need neither the game nor a device. The Mahjong and Block Stacker tests on recorded games skip themselves when
the recording (git-ignored `recordings/`) is missing; the mapping-editor test skips when Tk cannot start. CI (`.github/workflows/test.yml`) runs the four Python suites on Windows with no
webapp checkout and a small screen (tests stub the webapp's folder and size the editor window themselves), and the JavaScript tests (`hub/` and `tracker_api/`) on Linux.

## Tracker API reference

- **Look a field up in `tracker_api/openapi.json` before using or changing a tracker call** (grep the `operationId` or the field
  name; the README lists the greps). It holds both hosts (the key API `/v1/...` and the website's `/api/...`), every response
  schema, what each field means, and examples. `x-undocumented` marks what the tracker's own docs and site never explain,
  `x-meaning: inferred` / `unknown` what is a guess (say so where it matters), `x-used-by` which tool file calls a route.
- **A newly found route or field goes into the spec in the same change as the code that uses it**: schema, anonymized
  example (the test checks it against the schema; made-up names, ids and tags, the repository is public), the markers, `x-used-by`.
  Then `npm run probe` in `tracker_api/` must say "No drift" (it costs about 10 requests of the key; never run it in a loop or in CI).
- The field meanings live there and in the code that reads them, not in a tool's CLAUDE.md section: keep a section to the
  tool's own rules and point at the spec.
- `x-never-called` routes (the website's refresh buttons) are never called, by hand or by a script, and no header is faked
  to get past a refusal (only with the maintainer's say-so). `x-starts-work` (the key API's map scan, `postMapUpdate`) is called only by the hub, on the click of someone with the action password or by the Worker itself for a watched
  page within the key slots and the map budget (`auto.js`), never by a script, the probe or a test against the live API, and never in a loop.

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

## Block Stacker Helper

- Pipeline: `capture.py` (frames and drags through ADB) > `vision.py` (the tray's groups and every tile's stack, read by colour
  from the picture) > `track.py` (the advisor's memory of the board: simulates every placement with `rules.py` and checks it
  against the screen, the screen wins where they differ) > the solver > `advice.py` and `overlay.py` (the marks over the game
  window). `replay.py` / `main.py evaluate` measure the merge rule against recorded stages. `gui.py` is the tkinter launcher
  (`start_gui.bat`, runs `main.py` commands in the background; its Stop closes the command's input, which `main.py` takes as
  Ctrl+C); `make_icon.py` draws `icon.ico`.
- The solver is `solver_fast.py`, compiled with numba (required, like in the mahjong tool: `main.py` says so when it is missing,
  the first start after editing the file compiles for about 15 s, then it is cached in `__pycache__`): a beam search over
  which group goes on which tile, then a lookahead that tries the best boards against sampled random next trays. `solver.py` +
  `rules.py` are the readable Python model and the reference the tests compare it with (also what `evaluate` uses for the other
  merge rules; the compiled one knows "pure" only). The boards of the search are judged by a small network
  (`profiles/<name>/value_net.npy`: colour-blind features of the board > 64 tanh units > the points still to come), fitted by
  `train_value.py` (fitted value iteration on simulated games of Stages 4 to 7, about an hour; the shipped net was trained with `--focus "Stage 7"`; it only overwrites the
  file with a better network, `--fresh` starts over). Without the file the formula of `solver.board_value` plays. Retrain
  after changing the features (`solver_fast.NF`), the stage table, the spawn model or the rules model: an old file no longer
  fits a changed `NF` / `HID`.
  The simulated spawn model (`solver.SIZES` / `SEGMENTS` and their weights, copied in `solver_fast.py`) is what 441 groups of the
  recordings showed: 2 to 6 blocks (7 / 21 / 25 / 29 / 18 %), one colour 42 %, two 45 %, three 13 %, colours about uniform. A
  longer group on the screen has always been a misread, `solver_fast.plan` still sizes its arrays to the longest one.
- The progress bar is read too (`vision.read_progress` > `Frame.progress` = (score, target): the white digits of "score/target"
  matched against `profiles/<name>/digits.json`, bit maps cut from recorded frames; the box is the profile's `progress`).
  `advice.analyze` gives the points still needed (`left`) to `solver_fast.plan`, which, within `FINISH_WITHIN` points of the
  target, first searches (beam `FINISH_BEAM`, blocks cleared only) for a turn that clears that many and plays it: the status says
  "THIS TURN WINS THE STAGE". The solver otherwise has no idea of the target, so it once left a winning turn (27 cleared, 16
  needed) for a healthier board. The event items are never used for points (the user's rule), only to rescue a
  board that is about to be lost: `advice.item_tip` advises Clear ("Clears all blocks on a single tile") when the plan cannot place
  every group or leaves the board nearly full, and only on a tile after which every group fits and room is left
  (`solver.clear_gain`, a good chance of recovering), else Refresh / Move. (A Clear scores its blocks, which won the recorded
  Stage 6 game at 397/400, but the advisor does not play for that.)
- `benchmark.py [games]` (`main.py benchmark`, the launcher's "Test the solver") plays simulated Stages 4 to 7
  (`benchmark.STAGES`, from the recordings; Stage 5 starts empty) on all processors and prints, per stage, the win rate with its
  95 % interval for random placement, the solver with the formula and the solver as the advisor plays; the solver's result is
  kept in the git-ignored `benchmark_result.json` and shown in the launcher. Last measured (500 games each, with the measured
  spawn mix, the net trained on Stages 4 to 7): Stage 4 100 %, Stage 5 100 %, Stage 6 (8 colours) 85 %, Stage 7 (8 colours, target
  450, 20 tiles) 82 % (formula alone: 99 %, 100 %, 41 %, 57 %). The net from before Stage 7 was in the training played Stage 6 at 94 %
  but Stage 7 at 55 % (it had learned the stages it saw: a new stage layout needs a retraining); the shipped one gives up some of
  Stage 6 for Stage 7. A bigger lookahead (24 boards x 12 trays x beam 8 instead of 8 x 6 x 4) adds about 5 points on Stage 7 at
  eight times the time per turn, and a bigger beam alone nothing: not adopted. The simulation plays no event items. The finish search does not move these numbers (it
  matters in single positions). Compare solver changes on 200+ games: 30 is noise. Everything that
  runs many games uses `solver_fast.run_threads`, which opts the process out of Windows' efficiency-core pinning
  (`prefer_fast_cores`): a background process otherwise runs on the efficiency cores only, half the speed on a hybrid CPU.
- The game text does not say which stack receives a merge; `MERGE_POLICY` in `rules.py` ("pure") is the best fit to all three
  recorded stages (Stages 4, 5, 6; `main.py evaluate <folder>` compares the rules) and is not certain. The event items (Clear,
  Move, Refresh) were never recorded: their advice rests on the game's text only. Record more stages (`record`) and run
  `evaluate` to refine both.
- The game's numbers live in `profiles/<name>/profile.json` (default `joy_multiplied`); stage layouts differ, so the board's
  tiles are found per screen, on a hex lattice (pitch 148.75 x 149.75) whose origin differs per stage (`vision.find_origin`
  measures it from the flat top edges of the tiles; Stage 6 sits about 13 px left of Stages 4 and 5). Colours: blue, cyan, red,
  yellow, orange, green, pink, black (black is a "dark" rule in `hsv.dark`, not a hue range). `record` saves settled screens as
  `recordings/<profile>/<run>/` (git-ignored: the test data).
- The plan's tile numbers are indices into the tracker's layout (`Tracker.keys` / `layout.xy`, built from the stage's first
  frame), never positions in the current frame's cell list: a tile hidden by a banner or a tall stack is treated as unavailable
  instead of shifting the numbers (that shift once sent stacks onto locked or taken tiles).
- The advisor tells the full-screen dialogs apart (`vision.read_screen`, points in the profile's `screens`): "won" (Victory) and
  "lost" (LOSE!) end the stage and are logged. A recording's `game.json` gets `"result": "won"` when the Victory screen was seen and
  `"lost"` otherwise (the advisor is often stopped before the LOSE screen shows, or the stage left unfinished: a stage that does not
  end in a win is a loss; the launcher counts them so); "no_room" (the Notice "Not enough empty slots" dialog) shows "NO ROOM" and keeps the tracker.
- Auto-drag sends real swipes to the game: do not run `run --auto-drag` (or anything that drags) unless asked. The advisor's F9
  (works with or without `--auto-drag`) drags the first move of the advice on screen once, so it is the way to test a swipe one step
  at a time; F8 pauses / resumes auto-drag. Both are global hotkeys (`hotkeys.Hotkeys`, `RegisterHotKey` on a thread of its own, so a
  tap is never missed); the console says at the start whether Windows gave the key, and logs every F9 press. When another
  program holds a key it falls back to polling the key's state, where a quick tap can be lost. An F9 press while the board is
  still being read waits up to `F9_WAITS` for it and then drags. A drag the screen does not answer within `NO_EFFECT_AFTER` s
  (the game ignores a swipe now and then, e.g. during an animation) makes auto-drag read the board again and drag again, up to
  `MAX_RETRIES` times in a row, before it pauses (F8 resumes); a new plan is made each time, never the old drag repeated. The swipe gesture
  itself is untested against the game.
- `vision.stack_top` takes the largest block count whose face fits, which a stack on the tile above can fool: its face lies where
  the top of a stack 11.5 blocks taller would on this tile (3 yellow above 2 red read as 14 yellow, the tile above vanished from
  the board for a whole Stage 7). From `GHOST_FROM` blocks up a reading must therefore have only side bands, no face, between its
  face and its base (`_on_its_sides`); lower readings are not checked (a stack of a neighbouring column can be in front of the column).
- `vision.read_group` reads a tray group's side bands from the bottom up and stops at the top face. The bottom band is shaded
  (`DARK_SIDE_TOL`), and a face that lies within the side tolerance of its colour (pink's, darker in the tray than in the
  profile) is told from the sides by being much brighter than the band below it (`FACE_JUMP`); before that a pink-topped group
  read 1 to 5 blocks too long.
- `vision._run_start` ends the run of a face's colour where the stack behind begins. Two stacks of near colours need extra
  care there: blue vs cyan (a blue face's run goes up into the dark side bands of a cyan stack behind it, whose red value is as
  low as blue's: it ends where the green value stays above `BLUE_GREEN_MAX` over `CYAN_SPAN`, three points, because the thin
  rims between a blue stack's own bands reach the same green) and black (a black face's run ends where the pixel gets darker
  by more than `BLACK_STEP`: the black bottom layers of a stack behind are side bands). When such a run was misjudged the stack's
  height was unreadable (`n = 0`) and the board never looked at rest, so the advisor stood still for minutes (Stage 7). Two
  more checks in `stack_top`: `_one_shade` (the points of a blue / cyan face must lie on one of the two, told by the green value
  `CYAN_GREEN_MIN`, not the red value, which halves in the lower part of a cyan face: the dark blue bands of a mixed stack behind
  plus a cyan face under them read as one blue face of more blocks) and `_runs_start_at` (one of the three runs may go on up to
  `RUN_OVER` px above the face's top edge: the light dots of an orange face's icon behind a yellow stack are yellow; the other two
  must agree).
- `track.rest_problems(frame)` lists why a board does not look like one at rest (a stack of unreadable height, touching stacks
  with the same top colour); `at_rest` is "no problems", and the "never looked like a board at rest" message of `main.py` names
  them. After `STUCK_AFTER` s the advisor reads the board as it is, with doubt (`tracker.guessed`): auto-drag then does not drag, F9 does.
- A stack whose height cannot be read (its face partly hidden, or its bands like those of a stack behind: a face under the
  same-hue bands of a mixed stack, a cyan face under dark blue bands) used to keep the advisor waiting for minutes and, with the
  3 s wait, left auto-drag guessing (`tracker.guessed`: F9 only). `Tracker.update` now takes such a board in as at rest when the
  only fault is stacks of unreadable height (not touching ones) and the memory, after the placement of the groups that left the
  tray, has a stack there with the same top colour (`same_hue`: blue and cyan are one hue for an unmeasured face). Fixing the reading
  itself was tried three ways (a face-vs-side-band colour test, a looser side-band row, a closer cyan test) and each broke other
  boards among the 940 recorded frames: change `vision.py` only with `cmp_board`-style comparison of old and new reads over all
  recordings, not on the frames of one stage.
- `Tracker.update` starts a new stage when a tile that is not on the stage's layout shows up or too many are gone; a single stack
  off the tiles (`MAX_STRAYS`: a block flying over the ring's empty middle during a merge) is no reason, it once wiped the whole
  memory and the next turn's placements were matched against nothing (16 tiles of mismatch). Auto-drag acts while the last
  placement left at most `advice.DRAG_MISMATCH` (4) tiles different from the screen (chains of merges from three groups at once
  are not always predicted; the screen wins in the memory anyway), else it waits for F9.
- The advisor's console output is saved with every stage it records, as `advisor.log` in the stage's recording folder
  (`recorder.LogSink`: `main.py run` copies stdout and stderr into it, tracebacks too; what is printed before a stage's folder
  exists, the start-up lines and the "recording this game" line, is held back and written first; the time between two stages
  goes into the next stage's log). Read it with the frames to see what the advisor said and did (drags, F9 presses, mismatches,
  tips, screens). It is not written with `--no-record`.

## Game AD Ranking Capture

- Pipeline: `device.py` (ADB frames, taps, swipes) > `screens.py` (which screen, map -> Duel icon -> Rank -> day tab) >
  `scan.py` (one day's list: swipe, `rows.py` reads a page, merge by rank; self-calibrating swipe length) (an incomplete scan of an ended day is gone on from: `scan_day(known)`, its rows are not copied again; a page without rank numbers is placed by name as the OCR read it, else by unique points; a failed name copy is tried `COPY_TRIES` times) > `capture.py`
  (all days, writes the week file) > `store.py` / `corrections.py` / `aggregate.py` > `viewer_server.py` + `viewer/index.html`.
  `tracker_members.py` makes the own alliance's member list from the tracker's live answer (names and `rank_code`, from the same request as the name roster: the own alliance is read live on every capture, `main.py members` / `tracker` and the window's button; stored as `"source": "tracker"` when somebody joined, left or changed rank; a list read in the game the same day is not replaced); `members.py` + `roster.py` (`main.py members --scan`, slow OCR, only as a fallback) read the alliance's member list (Alliance Members screen, folded rank groups opened) into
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
