# The hub

One site for every web tool of this repository: a Cloudflare Worker (free plan) with static pages and one D1 database.

| Page | Needs | What it is |
| --- | --- | --- |
| `/` | nothing | A card per tool; those that need a password only show once it is entered. |
| `/squads/` | nothing | The alliance's squad ranking, read twice a day. |
| `/caravans/`, `/caravans/visitors` | nothing (the automatic scans and the "Update map" button: action password) | Pumpkin Caravans nobody has plundered and Golden Trains (alliance caravans) plundered fewer than twice (on the offered servers), and "Alliances & Visitors": the alliance hives and the players from other servers on our own server. |
| `/caravan-rides/` | view password | Caravan Rides: who drove, guarded (VIP or Guard) and rode in our alliance's caravans and who plundered them from which server, the newest 14 trips (two weeks) and statistics per coachman, VIP / Guard and passenger over everything recorded. |
| `/raid/` | view password (the automatic scans and the "Update map" button: action password) | "Alliance Duel Raid", on the game's Saturday only: the cities to raid on another server (level 30, unshielded, 100M power or more, not from our own server) and our alliance's members there, with its alliance hives. |
| `/leadership/` ("SoIM 2.0") | admin password | The new leadership (one R5, up to eight R4s) and who takes which responsibility (a lead and a team per task). The admin edits a draft and publishes it. Ready-made tasks (alliance events and affairs) are named in the reader's language; other tasks and groups take optional translations. |
| `/playerwatch/` | view password (edit, on / off and test message: admin password) | Player Watch: players the admin lists (by name or id) are followed on the home map; the map shows each one's last position (red unshielded, blue shielded) and an optional Discord webhook and Telegram bot are told when one drops their shield, moves, is renamed or changes alliance, or starts gathering a resource (a message of its own; the fields and the time left are in the table and on the map). |
| `/duel/` | view password | The Alliance Duel rankings the local capture (`../game_ad_ranking_capture`) commits. |
| `/thieves/` | view password (the automatic scans and the "Update map" button: action password) | The thieves on our own server's map, the one that disappears first on top, in a fair-game and a reserved table with level, owner and when they turn fair game, with an alert for the switch (with the view password a thief's place and owner only 15 minutes after it turns fair game; your base on the map only with the admin password). |
| `/plunder/` | admin password | Plunder targets, nearest first. |
| `/arena/` | admin password | My arena teams and Raven against others, read daily. |
| `/admin/` | admin password | When each scheduled job runs and how its last run went, the API calls left today per key (with a chart of the day, its pace and the soft cap) and the day's map calls, and the deployed version of the Worker (its version ID and upload time, to compare with the `Current Version ID` a deploy prints). |

Four levels, each opening what is below it. Nobody needs a password for the squad ranking, the Pumpkin Caravans and the Alliances & Visitors page; none of them can make the tracker's key do anything the cache and the day's map budget don't allow.
The **view password** (the alliance) opens the Alliance Duel, the Alliance Duel Raid and the Thief Hunt (without your base, and without the newest thieves' places), which like the public map pages only shows the
map as it was kept. The **action password** (close friends) opens that too, and makes the map pages update themselves and starts a map scan. The **admin password** (you) opens everything: the Plunder Watch, the
Arena Compare, SoIM 2.0, the admin page and your base on the Thieves map; it may also change lists and plans and ask the tracker on
demand. Enter one with the lock button in the top bar; the browser keeps it in a cookie until "Lock again".

## Set up (once)

From this folder, with a Cloudflare account:

```bash
npx wrangler login
npx wrangler d1 create last-asylum               # put the printed database_id into wrangler.toml
npx wrangler d1 migrations apply last-asylum --remote
npx wrangler secret put LAT_API_KEYS             # the tracker API key(s), several separated by commas
npx wrangler secret put VIEW_PASSWORD
npx wrangler secret put ACTION_PASSWORD
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put PLAYERWATCH_API_KEY      # optional: a key only the home server's scans use (Player Watch's, and the home pages'; the same as one of LAT_API_KEYS is fine, then it is shared)
npm run deploy
```

Player Watch's channels are optional secrets, set the same way (comma-separate several): `DISCORD_WEBHOOK_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` and, only for the bot's `/start` greeting, `TELEGRAM_WEBHOOK_SECRET`. For Telegram: create the bot with @BotFather, write to it and read your chat id from `https://api.telegram.org/bot<token>/getUpdates`, then register the webhook once with `https://api.telegram.org/bot<token>/setWebhook?url=https://<site>/api/playerwatch/telegram&secret_token=<TELEGRAM_WEBHOOK_SECRET>`.

`wrangler.toml` holds the server, the alliance, `ME`, `PRO_DAILY_BUDGET` and `FREE_DAILY_BUDGET` (requests per UTC day the hub may use of a Pro key and of one without; which keys are Pro is `MAP_KEYS`, every key where it is unset) and `MAP_DAILY_BUDGET` (how many of those the map pages may use: every look at a map and every scan, 1000), and optionally `MAP_KEYS` (which keys have Pro). Pushing to `main` deploys by itself once the repository has the secrets `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` (`.github/workflows/deploy.yml`).

## Develop

```bash
npm test                                         # node:test, no network and no Cloudflare needed
npm run dev                                      # build, migrate the local database, run on http://localhost:8787
npm run dev:mock                                 # the same with a mocked tracker (server 88's thieves), see below
```

`dev:mock` is for the map and squad pages when the live data has nothing to show (the thieves are rarely on our own server): `dev/mock-worker.js` is
the Worker unchanged with the tracker mocked, `fetch` answers the key API's `/v1/map/<server>` with `test/fixtures/map-88.json` moved to the present (its thieves keep
the time left they had; `dev/mock-map.js`), the map scans (`POST /v1/map/<server>/update` and `GET /v1/map/jobs/<id>`: a job of 30 seconds, ten minutes apart per server) and made-up players for the squad ranking (`dev/mock-squads.js`: 40 players with 30 days of squads written into the database as the job would have, renewed each day, with a new member, a former one, a rename, a failed read, a player without squads, a faint row and a row with outdated squads, so `/squads/` has everything to show), and every other tracker call fails (503). It runs with `SERVER` 88 and
a player profile seeded once (server 88, alliance `AP3X`, so the Thief Hunt and Alliances & Visitors show server 88), a made-up key (`LAT_API_KEYS`) in a database of its own
(`.wrangler/mock`), so `npm run dev` keeps its data. The passwords are the same `.dev.vars`.

For `dev`, put `VIEW_PASSWORD=...`, `ACTION_PASSWORD=...`, `ADMIN_PASSWORD=...` and, to ask the key API, `LAT_API_KEYS=...` into `.dev.vars`
(git-ignored). A job is fired by the time it runs at, here the Plunder Watch's 02:30 UTC:
`curl "http://localhost:8787/cdn-cgi/handler/scheduled?time=$(node -p 'new Date().setUTCHours(2,30,0,0)')"`.
The local database starts empty. To work on the live site's data, copy it over (all tools; the local data is replaced;
`.wrangler/` is git-ignored, and the file holds other players' names):

```bash
npx wrangler d1 export last-asylum --remote --table documents --no-schema --output .wrangler/live.sql
npx wrangler d1 execute last-asylum --local --command "DELETE FROM documents"
npx wrangler d1 execute last-asylum --local --file .wrangler/live.sql
```

`npm run heroes` and `npm run skills` regenerate the hero and skill names after a game update (see their headers).

## How it is put together

- `src/index.js` routes `/api/<tool>/…` to `src/tools/<tool>/`; `src/cron.js` runs the scheduled jobs (the admin page lists them all: the daily ones of `SCHEDULE` and the recurring `RECURRING`, Player Watch's map scan with the key it uses; a new job goes onto the page too); `src/auth.js` is the three
  passwords; `src/tracker/` is the one client, key pool and cache every tool uses.
- `public/` is the pages. `public/shell/` is what they share: the top bar and its password gate, the texts, the number
  formats, the map. A few pure modules live there because the Worker and a page both import them
  (`public/arena/compare.js`, `public/squads/players.js` and `table.js`).
- `build.js` copies `public/` to `dist/` and adds the Duel under `dist/duel/`.
- Data: the table `documents` (each tool's own), `tracker_cache` (what the tracker answered, shared), `key_usage` (per key, day and five minutes: the count the pool starts from and, for
  today, the admin page's chart), `auth_failures`.

### The admin page's chart of the day (`/admin/`)

Under the "API calls left today" table every key has a chart of its UTC day (00:00 to 24:00, times in your time zone): the **calls left** as the tracker counts them (a step line, so it also
includes calls made from outside this site), the **soft cap** as a dashed line (where this site stops using the key: the calls left now less what its daily budget still allows it, so it sits at
`limit − budget` and moves down when the key is used from outside) and the **pace** as a dotted line: the average of the day so far continued from now, with a sentence about when it reaches the soft cap
and zero, or that the key lasts until the reset. The pace needs 30 minutes and 20 calls of the day, and does not know about the squad snapshots at 09:00 and 21:00 still to come. The data is
`key_usage` (`src/tracker/keys.js`: one row per key and five minutes, each save overwrites the row of the current five minutes, so there is one write per save and no log to thin); the nightly
clean-up drops the days before today. The chart's maths is `public/admin/usage-chart.js` (pure, tested). The chart keeps the day's rows when the migration
`0004_key_usage_buckets.sql` is applied (`npx wrangler d1 migrations apply last-asylum --remote`, which `npm run deploy` does).

### The free plan's limits, which shape the code

| Limit | Where it matters |
| --- | --- |
| 50 outgoing requests per run | `MAX_TARGETS` (50; a full list's own base is read in a second run), `MAX_PLAYERS` (20), the squad job's batch of 35 |
| 50 database queries per run | several rows are written in one `batch()`, which counts as one |
| 10 ms CPU per run | the squad job merges 20 players per run; the ranking table is built by the page; of a server's map only the filtered answer is kept. The visitors view parses a whole kingdom's `cities` (about 3 MB, 8 to 10 ms of `JSON.parse` alone in Node): the margin is thin, see the Visitors section |
| 5 cron triggers per account (all its Workers together) | the hub takes one, and the time of a firing picks the job (`src/cron.js`) |

## What the pages show

The rules behind the numbers are in the header comments of the modules named below; this is what the pages do with them.
Times are shown in the viewer's own time zone, the texts in English, German or Russian (the masthead's language).

### Squad ranking (`/squads/`)

The rules: `public/squads/table.js` (which reading counts, the places, the comparison), `config.js` (the periods),
`src/tools/squads/job.js` and `snapshot.js` (what is taken twice a day) and `store.js` (where it is kept: the tables of migration 0006, **every day for good**, a
squad's reading only when it changes; the page is given the last 90 days of them, `HISTORY_DAYS`).

- **Columns.** The three strongest squads of a player, strongest first: a ranking by might, not squad numbers (hover a value to
  see which squad it is). **Σ Top 3** is their sum; the list is sorted by it, ties by name. A player with fewer than three known
  squads has gaps, one without any comes last with no place. **Δ** is the places gained or lost and **Change** the change of
  the total, both against the newest snapshot at least `COMPARE_DAYS` (7) older than the newest (`new` for a player who wasn't a
  member then; nothing in the first week).
- **Sort buttons.** Σ (the default), Rank, Sanctuary level, Soldier tier and VIP, as bare pictures that are gray and dimmed
  until chosen. They sit in the table's group row, left of "Top 3 squads", so they stay in view with the sticky heads (on a
  phone, which has no sticky heads, in a row above the table). Choosing one shows it as the fourth column (instead of the rank) and sorts the members by it,
  highest first, those without a value last, ties by the total (`sortRows` in `table.js`); a click on the chosen one or on Σ
  goes back to Σ Top 3 and the rank. **#** and **Δ** stay the place by Σ Top 3, so they are out of order while another sort is on.
  The choice is not remembered (a new visit starts with Σ Top 3); the former members keep their order (last day) but show the same column.
- **A squad counts with the latest reading the tracker has for it, not the highest**: a might doesn't only go up.
  A squad the tracker hasn't seen again keeps its old reading. The squad cards say when each squad was last seen.
- **A faded row**: the newest sighting of its counted squads is more than `STALE_SQUAD_DAYS` (14) days old (counted up to the
  time the data was fetched). **Possibly outdated readings**: a squad whose reading is more than `OUTDATED_HOURS` (24) older than
  the player's newest one, **or whose heroes were read later in another squad of the player** (a hero is in one squad at a time,
  so the older reading is out of date; this catches gear moved between two readings minutes apart), is marked (gear moved to
  another squad is then on both, which inflates the sum): its "Last seen" turns
  amber with a dot. **The ranking doesn't count such a day**: a player with a counted squad like that keeps the squads and sum of
  their last day when none was, for as long as it takes (the places, Change and Δ follow), with an amber
  dot before the sum (its hover says which day the sum is from). A player who has had no such day yet has no sum and no place
  and comes last, also with the dot. The player's details keep the readings as they were: the cards, the charts (the day is a
  hollow point with dashed lines) and the day table (with the dot) show the live sums.
- **A jump waits for the squad's next sighting, up or down.** A squad whose reading rose by `JUMP_CONFIRM` (3M) or more over its
  recent peak (the highest might it counted with in the last `PEAK_DAYS`, 7: a squad that was down and is back where it was counts
  again at once, it is a restore), or fell by that much below what it counts with, isn't counted with that reading yet: no squad
  gains or loses that much between two readings by itself (gear is worth 3M to about 12M), it is gear moved between squads that the
  tracker may have seen on one side only. The squad counts with its previous might until the tracker sees it again (a newer "Last
  seen") and the jump is still there (`CONFIRM_SHARE`, 95 %); a reading that came back counts as read. While a jump waits the sum has
  the same amber dot (hover: which squad), the card has it on "Last seen", and the day is a hollow point in the details. Measured on
  the December data: of 55 rises of 3M or more 41 were confirmed by the next sighting (median 31 h later), 6 fell back, 8 were not
  seen again yet; of 37 drops of 3M or more only 4 stayed down, 31 were back by the next sighting, 2 not seen again. A real change
  of a squad the tracker doesn't see again therefore stays out of the ranking until it does. The hero rule and this one are worked
  out from the stored readings each time the page loads, so they apply to the past days too.
- **Layout.** From 720 px the table's two head rows stay in view below the top bar. On a phone only the columns marked `phone`
  show, and the table scrolls sideways with the name in view. Below it: when the data was fetched, the date it is compared
  with, the number of members and the rule of the ranking.
- **The avatar** left of a name is the game's picture, loaded lazily and without a referrer, only from an `https` link; an
  empty circle stands in where there is none or it doesn't load.
- **A row opens** into the player's head (avatar, name, chips: alliance rank, VIP, Sanctuary level, highest soldier tier, and a
  Profile link to the tracker; the first day in the data and earlier names), the squads as cards in the order of the game (Squad 1
  to 4: might, a Top 3 pill where it counts, otherwise dimmed; five heroes with picture, level, stars, awakening level and the
  frame of their quality; the most soldiers it can lead; when it was last seen), three charts at the full width (the sum, the three
  strongest squads, the place; hovering one marks the same day in all three; days away are gaps) and the day table. Only one
  player is open at a time, and the address holds it (`?player=<uid>`), so a reload or a shared link opens the same one.
- **Former members** (folded): everyone in the data who isn't on the roster, with their last values and history. They leave the page 90
  days after their last day (their history stays in the database); if they come back, their history continues. A player is their `uid`, so a rename keeps it.

### Pumpkin Caravans and Visitors (`/caravans/`, `/caravans/visitors`)

The rules: `src/tools/caravans/` (`caravans.js`: the quality looked for and the row format; `hives.js`: the hive rule and where its
numbers come from; `foreigners.js`; `raid.js`) and the map tool `src/tools/map/` they all share (`index.js`: the one read of a map and the scans, `/api/map/update`; `map.js`: the map's envelope and clock; `update.js`: the scan's state; `auto.js`: when the Worker scans by itself; `usage.js`: the day's map budget), and
`public/caravans/servers.js` (the offered servers, shared by the Worker and the page).

**Where the maps come from.** The tracker's key API: `GET /v1/map/<server>?layers=` with a **Pro** key (the website's own `/api/map` answers 403
since 2026-12). One request of the key per look, whatever the layers, so the public pages are built to ask as little as possible: only the offered
servers are ever looked at, a view is kept until a newer map can exist (the map's own scan plus ten minutes, never under 30 seconds after a read; a map already older than that is read again after a minute while somebody looks; a caravan is on the road for only about 14; and it ends early when a scan of the server was seen to finish), of several looks
at once one reads the map, and looks and scans together have a budget of their own per day (`MAP_DAILY_BUDGET`, 1000), so that nobody can use up
the key's day. Our own server is read once for everything its pages show (every layer, no `layers` parameter: Visitors, Thief Hunt, the Territory Plan and Player Watch are always the same scan, one request); a caravan server for its caravans. Used up, or if the tracker fails, the pages show the last map that was kept with a note. The admin page shows the day's count.

The visitors view has to parse a whole kingdom's `cities` (about 3 MB; `JSON.parse` alone takes 8 to 10 ms in Node, and the free plan allows 10 ms of CPU
per run): if Observability shows the Worker exceeding its CPU on `/api/caravans/foreigners`, that is why. The raid view parses another server's `cities` the same way.

- **Alliance Duel Raid** (`/raid/`): the visitors page for another server, picked with a bubble (`RAID_SERVERS`, for now 99, 106 and 111). It only loads on the
  game's Saturday (Saturday 02:00 to Sunday 02:00 UTC); on any other day it says that there is no raid, and the Worker refuses to look at the server.
  Listed are the players with a level 30 city, no shield and at least 100'000'000 power who are not from our own server (`src/tools/caravans/raid.js`;
  one whose home server isn't known is left out): red where they are of the selected server, yellow where they are of another, with the map's alliance
  hives. Our own alliance's members there are blue dots on the map and listed in a table of their own below the targets, shielded or not, whatever their level and power (our
  alliance is the one of your own profile, as on the Thief Hunt). The page and its data need the view password. Like the Pumpkin Caravans page it is manual first: the map updates itself only after a scan was
  started by hand (action password), until the page is opened afresh or another server is chosen.

- **The server**: bubbles for `SHORTCUT_SERVERS`, and no other (there is no field: a look at a map costs a request of the key). It is in
  the address (`?server=118`); without it the last server used is searched again. Any other server in the address is told so and nothing is asked.
- **Two pages.** The caravans (the bubble servers), and "Alliances & Visitors", which is about our own server (the kingdom of your own profile as the Plunder Watch
  last read it, else `SERVER` in `wrangler.toml`; given to the pages by `/api/config`, `src/base.js`): it has no server to pick and shows on its map the players who are from another server,
  as dots, blue when shielded and red when not, and as table rows (player with alliance, home server, position, power),
  strongest first. Pointing at a row lights up its dot.
- **The map** is the game's world: X 0 to 1000 from left to right, Y 0 to 1000 from bottom to top, a grid line every 200. The
  thin outer line is the border where nothing can stand (the playable squares are 1 to 999). The middle is a dark brown square
  (X and Y 448 to 552) with the Royal City's picture on it (`assets/icons/map/royal-city.png`, over X and Y 490 to 510), under a dark
  layer on 200 to 800 and a second one on 400 to 600.
  The ground follows the game's era: snow-white in the Frozen Era, green in the Era of Revival (`ERA` in `public/shell/map.js`,
  `'frozen'` or `'revival'`; the colours of both are in `map.css`).
  A caravan is a **cart** (`assets/icons/map/cart_6.png`) with its number from the table (hover: owner and route), a **line** to its destination and a **ring** there.
  A **Golden Train** (an alliance caravan, `kind` 2; top quality like the caravans, listed until it was plundered twice) is the same with `assets/icons/map/train_gold.png`, in gold,
  numbered G1, G2 … in a table of its own below the caravans (with how often it was plundered); both pictures face left and are mirrored where the way leads to the right.
  Dots are redrawn with the countdowns every 15 seconds, so they move on: the position is on the straight line between the two
  ends, as far as the time passed says (`positionAt` in `public/caravans/format.js`; a steady march on a straight line is an
  **assumption**, not checked against the game). Pointing at a table row lights up its caravan. **Alliance hives** are a dashed
  yellow box with the alliance tag around the players of a base.
- **How old the map is** comes first in the result, in large type with a bar: the tracker's last scan ("Map scan 4 h ago"), green under 10 minutes, amber up to an hour, red after that or where the scan time is unknown (`public/shell/map-age.js`); below it when this site read it and, where the kept map is not the newest, why. Where no map could be shown at all, the reason stands in a red-barred notice at the top. The Thief Hunt has the same box.
- **The summary**: how many caravans match (still on the way and not plundered; the Golden Trains are counted apart), how many are on the map in all, and how old the
  tracker's last scan of the map is. Positions and times are only as fresh as that scan.
- **Only with the action password** does a page update itself: a browser without it gets no ring, no automatic scans and no re-reading of the map while the page is open (except right after a scan somebody else ran, while its map is not there yet: then the page asks again by itself), only the map as the cache has it when the page loads and the "Update on the site" link below (the Worker answers its poll with `auto: false`). The rest of this entry is what a browser with the action password (or above) sees.
- **The map update** is a **countdown ring** at the top of the page: a circle that is full at 10 minutes and empties as the next automatic update of the map comes (a page opened with 5 minutes left shows it half full), the time left in the middle
  (`m:ss`) and, beside it, what it is waiting for. While a scan goes the ring shows its progress (queued, then the percentage), and where nothing can happen it is grey with the
  reason (the day's map budget used up, a game outage, the tracker's updates paused). **The Worker scans by itself while somebody has one of the map pages open**: every page polls the
  state of its server (every 30 seconds while idle, every 2 while a scan goes, not while the tab is hidden; the countdown is read at its end), the poll tells the Worker that the server is
  watched, and the same request starts the next scan when one is due and follows its job. So the first visit with the action password to Alliances & Visitors or Thief Hunt updates the map at once when it can, and nothing is scanned while nobody looks.
  **The Pumpkin Caravans page is manual first**: until the first scan of the server has been started by hand (the button, action password) the ring says "automatic updates start after the first manual update"; from then on the timer runs and the page updates itself, for as long as the same server stays selected (choosing another server, or opening the page afresh, is manual again; half an hour without a poll ends it too).
  A scan is due when **the kingdom's 10 minutes are over** (a map can be refreshed every 10 minutes at most, by anybody; the map's own scan time says when) and **a Pro key's slot is free**
  (each key starts one scan per 10 minutes across all servers, so one key means one scan per 10 minutes for everything; a second key doesn't shorten it for one kingdom, as the kingdom itself takes a scan only every 10 minutes).
  The home server (Thief Hunt, Visitors, Plunder Watch) goes first, but of two watched servers the one with the older map goes first, so a caravan server is not starved (the ring then says
  "after the home server"). That is for a pool of general keys only: with a key of Player Watch's own (`PLAYERWATCH_API_KEY`, a different one) that key scans the home server and nothing else, and the general keys scan every other server and never
  home, so a caravan server never waits behind home (a key without Pro puts the home server back on the general keys for the day). The cron scans the home server about every 10 minutes **whether Player Watch is switched on or not** (Player Watch's switch is only for its notifications; with it off the cron still makes the scan and follows the listed players, and posts nothing; with an empty list it reads no map), so the home pages (Thief Hunt, Alliances & Visitors) don't scan: they count down to the cron's scan and read the map. Only with the cron's scans switched off on the admin page (or its key without Pro: then the general keys) do they scan as every page does. With the action password (or the admin's) there is also an **"Update map"** button once the wait is over: the same scan a little early, never against the kingdom's wait or the
  keys' slots. The tracker seems to reuse its map answers for about 30 seconds (not documented, seen once), so the first read after a scan can still be the old map (it is read from the job's `map_url` first, whose shape the logs will show): then the page waits (up to 10 minutes) and asks again every 35 seconds
  until the map shows it. A scan somebody else started (the tracker's own site, other API users) shows within a minute of a page being open (a map older than 10 minutes is read again every minute);
  a job nobody follows is given up after 3 minutes. **The admin always has "Update on the site"** next to it (the tracker's own map update is for its Pro members only, so the others don't see it, and a box with nothing else in it is hidden for them): a link to the
  tracker's own map page, whose "Update Map" button has a cooldown of its own, apart from the key's, so both can be used (a scan started there is not followed
  here; the new map shows once the kept view is renewed).
- **The table**, soonest first: the number on the map, **Arrives** (a countdown, below it the arrival as server time and in the
  viewer's time zone), **Owner** with `[alliance]`, **Now ≈** (where the caravan probably is, the same estimate as its cart) and **To**.
  A caravan that has arrived leaves the list by itself. Server time is UTC−2 all year: the game's 00:00 is our 02:00 UTC.

### Thief Hunt (`/thieves/`)

The rules: `src/tools/thieves/` (`thieves.js`: the row format, the power-to-level table, the three-hour rule; `index.js`: the route).
Needs the view password, which only reads the kept map (no ring, no automatic scans, no button and no regular re-reading while the page is open: reload it; see "Only with the action password" above); the action password has them. Your base (the ring, dark on snow) is drawn only for the admin password: the answer carries the alliance tag for everybody
who may open the page, and the place of the base for the admin only.

- **The thieves** come from the key API's map (`GET /v1/map/<server>?layers=cities,thieves`, read together with the visitors, the same cache, budget and rules as the
  caravans). A row has `x`, `y`, `level`, `power`, `leaves_at`, `protected_until` and `found_by`; **the thieves list was empty on every server
  when this was written, so the shape of a row is not yet checked against real data** (the readers accept the plausible ones; rows that cannot
  be read at all make the page say the tracker's format changed, never "no thieves"). A thief lives about 3.9 hours. The page lists the ones
  that are not gone yet in **two tables, the one that disappears first on top**: **Fair game** (crossed swords) and **Reserved** (sleeping icon, with the time until it turns fair game),
  and drops each at its time. It asks the Worker again every two minutes. On a phone the order is the summary, the Fair game table, the map, the Reserved table; from 1060 px the map is on the right.
- **The level** is the API's own, or where a row has none worked out from the power (`LEVELS`: 5 to 100 in steps of 5, the tracker's own `thief_leaders.json`: for instance
  22M power is level 55, 33M is level 80). A power that isn't in the table shows `Lvl ?` and its power.
- **The herbs** a thief gives show under its level (short, `1.05M`; the exact number on hover) and in its hover text on the map, so stamina can
  go where it pays best. They depend on the level alone (`HERBS` in `public/thieves/format.js`, 702'000 at level 5 up to 1'504'000 at 100).
  The power, which says no more than the level, is in the map's hover text, and under the level only where the level isn't known.
- **The level filter** ("Level 5 – 100": a lowest and a highest level, each in steps of 5) leaves out the thieves outside the range, in
  the table and on the map; the summary then says "n of m". 5 and 100 leave nothing out, and a choice that would leave the range empty
  is greyed out. The choice is kept in the browser. A thief whose level isn't known is never hidden.
- **The map update** is the caravans page's countdown ring (`public/shell/map-update.js`), with the "Update map" button for the action password.
  The home server is the one the Worker scans first, and its map is read once for the thieves, the visitors and the territories together (every layer), so this page and Alliances & Visitors always show the same
  scan. When it has seen a scan end it loads the thieves again.
- **The head start of the action password**: with the view password a thief's place, owner and tag (ours too) come only once it has been fair game for
  15 minutes (`REVEAL_DELAY_MS`); its level, power and times show as usual. The Worker leaves them out of the answer (`withholdRecent`), the page shows
  blurred stand-ins, leaves the thief off the map, alerts when a place shows instead of when the thief turns fair game, and asks again at that moment.
- **The chart by alliance** under the map's legend (action and admin passwords, not on a phone): a bar per alliance with how many thieves it has on the map, ours in
  blue, whatever the level filter and the dismissed ones leave out. The view password gets neither the chart nor any count per alliance: knowing
  where an alliance's bases are, it would hint at where the hidden thieves are.
- **The server's rule**: a thief is reserved for its own alliance until less than 3 hours are left of it (it has gone unkilled
  for an hour), then it is fair game. A thief whose owner has **no alliance** (no tag on the map) is reserved for only 5 minutes: fair game once less
  than 3 h 55 min of its 4 hours are left (the view password sees it 15 minutes after that). **Our alliance's thieves follow the same rule**; they are only drawn in blue (on the map, and a blue edge and name in their table row). The status is the table it is in (its heading has the icon, a row has none; a row shows the place first, the owner under it, the ✕ at the far right); on the map a fair thief is its picture with its level in the middle, a reserved one a small dot.
- **The alert**: the bell switch (kept in the browser, `tw_alert`) plays two short tones and, where the browser allows it, shows a notification when a thief turns fair game, at the moment it does
  or when a new scan shows one that is fair game already. What is there when the page opens never alerts, nor does a thief the level filter hides or one you dismissed. Limits: the page has to stay open
  (a closed or sleeping tab runs nothing); a browser plays sound only after a tap or click on the page (after a reload with the bell on, the note under the switch says so); on an iPhone, Safari shows
  notifications only for a page added to the Home Screen (iOS 16.4 or newer), and Chrome on Android allows none without a service worker, so there only the sound plays; the alert is only as fresh as the last scan.
- **Dismissing**: the ✕ of a row takes a thief that was killed already off the list and the map, in this browser only (`tw_dismissed`, forgotten when the thief is gone); "Show again" under the count brings them back.
- **Our alliance** is not a setting: it is the alliance tag of your own profile, as the Plunder Watch last refreshed it (its daily run or
  its refresh button). The answer carries the tag (`me.tag`; the admin password also gets the place of the base) outside the shared cache, so a move to another alliance
  follows at the next refresh. Without a refreshed profile nobody is "our own".
- **The map** is the shared one with the Royal City; a fair thief is `assets/icons/map/thief-leader.png` with its level on it, and your
  base is the ring (dark on snow, white on green). Pointing at a table row lights up its thief (and the reverse). The icons of the tables are `assets/icons/attack.png` and `waiting.png`. There is **no server to pick**: it is always the home server, the
  kingdom of your own profile as the Plunder Watch last read it (`SERVER` in `wrangler.toml` until it has), so the base and the thieves are on the same map.

### Caravan Rides (`/caravan-rides/`)

Our alliance's caravan trips, kept for good (the tracker only has 30 days). The rules: `src/tools/caravan-rides/` (`caravan-rides.js` reads a trip and writes it, `job.js` the daily run, `index.js` the two routes).

- **The data** is the key API's `GET /v1/alliances/<id>/caravans/history` (Pro key, one request a page; fields in `tracker_api/openapi.json`, `AllianceCaravan`), read by the cron at **02:34 UTC**, after the game's reset: the trips of the last three days, so a trip's later plunders replace what was stored; the first run takes everything the tracker has (up to 8 pages of 25) and sets a mark (`documents` 'caravan_rides' / 'job') only once the last page was read. Our alliance's id comes from the roster the squad job reads (`SERVER` and `ALLIANCE`), usually from the cache. Normally one to two requests a day.
- **Stored** in two D1 tables (migration `0003_caravan_rides.sql`): `caravan_rides` (a row per trip: golden or regular, departure, passengers, times plundered, the guard squads' power, plus the squads one by one and the plunders as JSON) and `caravan_riders` (a row per person on a trip: the coachman, the guest as `vip` or `guard`, every passenger with their wagon). **A player is their uid** (the tracker's `player_id`) everywhere; the name is only what they were called on that trip, and the statistics show the one of the newest trip. A plunder keeps who plundered (uid, name, alliance tag, **server**) and whether it worked.
- **The page** (view password) lists the newest 14 trips (two weeks), one row each that can be read at a glance: the golden or the regular caravan's picture, a gold edge on golden trips, the departure (your time), the coachman (with the hat) and the VIP or Guard (shown as the role's picture alone, named in its tooltip; the head carries both pictures), what defends it (the three guard squads' **total** with a bar as long as its share of the strongest defence in the list, the squads one by one in the tooltip; a VIP as the guest leaves nobody guarding it, so the coachman's own power is shown, with a grey bar), the number of passengers and the outcome as a quiet label (the word in the text colour with a small mark: a gold ★ Perfect where nobody tried, a green ✓ Defended, a red ! Plundered, no fill or outline so the column stays calm) with the attempts under it ("1 of 2 attempts"). As the window gets narrower the Passengers column goes first (under 1100 px), then the Defence (under 900 px); on a phone (under 640 px) a trip is two lines, its picture, the departure and the chip above the coachman and the guest, with no head, no avatars and no passengers or defence columns (a line under the note names the guests' pictures). A trip opens (one at a time) to panels for the crew, the defence (the guard squads with their total, or the coachman's power) and every plunder attempt with the plunderer's server and the result seen from the trip (red Plundered where it worked, green Defended where it failed), above a card per wagon with its up to six passengers. Below are three statistics over everything recorded (no date filter; the caption says since when): the coachmen, the VIPs and Guards and the passengers, each player with their picture, the number of rides as a number and a bar (as long as its share of the top player's; the VIPs and Guards have no bar but the VIP and Guard rides as two columns more, headed by the role's picture, zero in grey) and the last ride as "3 days ago" (the date is the tooltip). A click on a heading sorts by it (the player A to Z, the others from the most / the newest; a tie is broken by rides and last ride), a second click reverses it; the columns keep their width, so nothing moves when the sorting changes. The choice is not remembered.
- **Checked against one real answer** (2026-12-30): `guard_squad_power` is a list with a number per guard squad (the page shows the squads one by one in the list and in an opened trip, with their total in the latter; without squads it shows the coachman's power as the defence), the loot is an object of the game's item keys to amounts (kept as sent, not shown), a wagon holds up to six passengers (four wagons of six were seen; a trip has at most four) and a failed plunder is listed with `won: false` but not counted in `times_plundered`. The avatars (coachman, guest, the statistics' players) are the squad snapshot's, so somebody who isn't (or is no longer) in it shows an empty circle.
- **CPU:** a page of trips is a lot of JSON for 10 ms; the pages are small (25) and written one by one, so a first run that runs out leaves what it read and tries everything again the next day.

### Player Watch (`/playerwatch/`)

The rules: `src/tools/playerwatch/` (`detect.js` what counts as news, `messages.js` the texts, `notify.js` the channels, `list.js` the two documents).

- **The list** is the admin's: add a name (on `SERVER`) or a player id (up to 50); after the first lookup only the id is used, so a renamed player stays on it. The view password sees the page; the add field, the remove buttons, the notifications switch (only for what is posted to Discord / Telegram: the players are followed and the map is scanned either way) and the test message need the admin password.
- **The map** is the shared one: a red dot is a player without a shield, a blue dot one with it. The table beside it says where, how strong and how old the reading is.
- **Where the readings come from:** a position and a shield are only as new as the tracker's last scan of the game map (`?fresh=1` doesn't change that), so the Worker starts the home server's scans itself, within the key's slot and the kingdom's gap (the tracker scans a kingdom every 10 minutes at most, by anybody, so a reading about every 10 minutes, whatever the number of keys) and the map budget (about 288 of the day's 1000). This is the one case where a map is scanned while nobody has a page open. A player in another kingdom is read from their profile, at most once an hour.
- **Gatherings:** the home map is read with every layer, among them `resources` (the fields on the map; a row with a `gatherer`). A watched player who gathers on a field gets a line within their row in the table (the resource's picture, "Herbs Lv.8", the place, "2 h 13 min left") and the field is on the map with the same picture, the time left and a dashed line to their city. The kind is the game's (the tracker's `food` is the Farm, grain; `wood` the Lumberyard, timber; `iron` the Herb Garden, herb; diamonds by the game's Diamond Mine ids, none seen yet). **The time left is an estimate:** the field's amount at the gather rate from when it started (the amount does not shrink while somebody gathers); once it is past, the line says so and the map drops the field.
- **The messages** (Discord and / or Telegram): ⚔️ unshielded (or open when first seen), 📍 moved, ✏️ renamed, 🚪 / 🤝 alliance left or joined, 📋 list changed, and in a message of their own, once per gathering at its start (never when it ends), 🌿 herbs, 🌾 grain, 🪵 timber or 💎 diamonds gathered, with the time left. Nothing technical is ever posted (a stalled map is only logged). News no channel could take is sent again at the next reading.
- **Setup:** the secrets in "Set up", then the Telegram webhook. The page shows only how many channels are set up, never their values. The cron fires every minute: a daily job takes its own minute, every other minute is this watch, which waits for the scan it started and reads the map at once.

### Plunder Watch (`/plunder/`)

The rules: `src/tools/plunder/watchlist.js` (the entry, the distance, the sort, the "joined an alliance" mark) and the header of
`index.js` (what a refresh costs).

- **My base** (`ME`) is refreshed with the targets. **The map** is the same square as the Caravan Finder's, with the base as a
  ring and a dot per target of your kingdom, coloured by its resource with the largest share (Grain yellow, Herb green, Timber
  brown; grey for no share or a tie at the top). A **red ring** marks a player who joined an alliance. Hover a dot for name, place
  and share, click it to jump to the card. Targets of another kingdom aren't on it (a note says how many).
- **A card per target**, nearest first, or by the share of Grain, Herb or Timber, largest first (the switch above the cards; players
  without a share come last, equal shares stay nearest first; "Distance" goes back, and a reload starts there): the avatar and name (a link to their place on the tracker's map, to their page while the
  place is unknown), `[alliance]`, kingdom (amber when it isn't yours), level and "Shielded" while shielded; the share bar in the
  middle; at the right the coordinates in large type, the distance, how old the tracker's scan is and the Remove button. A target
  that moved says where it was; one whose last refresh failed says so and keeps its older data. Power and VIP are read but not
  shown. A target in another kingdom has no distance and comes last.
- **Travel time** next to the distance (`≈ 2 min 50 s`): the distance times a constant measured once in the game (131.7 took
  2 min 50 s, `SECONDS_PER_UNIT` in `public/plunder/format.js`). It assumes the time grows in proportion to the distance and
  ignores the march, so it is only as good as that one measurement.
- **Joined an alliance**: a player who had none when last read and is in one now gets a red border and "Now in an alliance
  (TAG), seen <date>: do not plunder" and stays marked while they are in one (`alliance_joined_at`). A player first seen in an
  alliance isn't marked.
- **The avatar** is the link the tracker gives; without one, its default head (`/static/avatars/head_<icon_id>.png` on the
  tracker's site), and without an `icon_id` `DEFAULT_AVATAR`.
- **The share (Grain / Herb / Timber)** is your own note, as the tracker has no resource data: typed in once when adding the
  player (amounts as plain numbers; only whole percentages adding up to 100 are kept), read-only afterwards (remove the player
  and add them again to correct it). Without amounts the player has no share, and none can be set later.
- **Add** takes a name (on `SERVER`) or a player id, up to `MAX_TARGETS` (50); **Remove** asks a second time; **Refresh now**
  waits 5 minutes after the last refresh.
- **The position is as old as the tracker's own scan of the game map**: a player who moved after that scan is found at the old place.

### Blazing Furnace (`/furnace/`)

A calculator in the "Frozen Era" group of the masthead, public, with no Worker route and no database. One page, answer first, everything **live** (no button):
the **headline** (level 30 in ..., the local date and time, server time muted, the RES now and at 30, when all mines are maxed, how old the amounts are), the **next
upgrade**, the **setup** (all inputs), the **Double Exchange** card and the **key dates** (a timeline of now, every RES milestone, level 30 and the mines estimate, with
"All levels" under it: the table of every level to come; collapsed, one tap away), then one collapsed "What this assumes". On a phone the cards
follow in that order and a slim bar at the bottom keeps "Level 30 in ..." in view once the headline has scrolled away; from 1000 px the setup is a sticky column of its own
and the rest the right one. The table loses its Mines column at 640 px and under.

**Setup.** Labelled groups: the five Iron Ore mines (0 = inactive, 30 at most, 720 Iron Ore per hour per level, the total in the heading, with a switch for the **Alliance Iron Mine Workshop**: `IRON_WORKSHOP_PER_HOUR` = 1'440 Iron Ore an hour on top of the mines, in the total and in every date; stored as `furnace_iron_workshop`), the Iron Ore and Charcoal on hand (`82.5k`, `1.2m` or ' , . space thousands work, shown as
`82'500` once the field is left), the Blazing Furnace level and the cost reduction (percent, one decimal; the up and down arrow keys move it by 0.5), the Charcoal per hour of the
strongholds, with a switch for the **Alliance Charcoal Workshop** (`CHARCOAL_WORKSHOP_PER_HOUR` = 5'400 an hour on top of them, counted in the total and in every date; stored as `furnace_workshop`) (the Alliance Duel and the Survival Battle add a fixed `DAILY_EVENT_CHARCOAL` = 390'000 a day on top, spread evenly over the day; both are listed, with the total per hour) and the
RES bonuses (Weekly Era Pass +250, Phantom Skin +100). A field that can't be read shows its error under it (`aria-invalid`) and the last good value stays in use.

**Amounts count from when you typed them.** Typing the Iron Ore or Charcoal stores the moment (`furnace_amounts_at`); every date is counted from there, so a reload
hours later still shows the right dates, a moment that is already past reads "should be there by now" and amounts older than a day get a warning to enter them again. A minute's
tick and a phone waking up refresh the countdowns.

**Next upgrade.** Its own exact calculation: the current mines and the Iron Ore as they are (no future mine upgrades). The Iron Ore the next upgrade needs is the table
`UPGRADE_ORE` in `public/furnace/calc.js`, from lastasylum.gg's Blazing Furnace page: **its numbers are rounded** (three significant figures up to
level 18, two from level 19), replace them with the game's exact values when those are known. The reduction is taken off it and the result rounded up. The card shows
the time left, the day and time (local, and the game's clock, server time, UTC−2), a progress bar, and under "Details" base cost, reduction, cost, Iron Ore on hand and missing, production and time.

**Key dates and the way to level 30.** `public/furnace/sim.js` (pure, tested) plays the way through hour by hour: the Charcoal buys the lowest mine's next level (all mines cost the
same per level, so this is the cheapest +720 Iron Ore per hour) and the Iron Ore the Furnace's next level, **upgrades finish the moment they are paid for (build times are ignored: the
player is assumed to speed them up)**, the same cost reduction applies to Charcoal and Iron Ore, and the mine costs (`MINE_CHARCOAL`, from lastasylum.gg's Iron Mine Workshop page:
**rounded** like the Furnace's) are the same for all five mines. When the mines aren't maxed by level 30 the run goes on with the Charcoal alone to estimate that. RES per level
(`FURNACE_RES`, from lastasylum.gg) is not a flat amount per level. A level's zones open at the first Furnace level whose RES is at or above its target (`RES_MILESTONES`: 5'750 Lv.2 zones, 7'750 Lv.3, 9'250 Lv.4, 9'750 Lv.5, 10'250 Lv.6). The first level that reaches one is a line of the timeline and a tinted row of the table; a level can reach two (without the pass, level 30 opens Lv.5 and Lv.6), and the pass and the skin move which level that is.

The **Double Exchange** (the skill's text in the game: "1:2 Era Resource Exchange (Up to {0} Resources) Cooldown: 47.5h") turns up to 25'000
Iron Ore into 50'000 Charcoal or the other way, every 47.5 hours, the first moment being now. The card says whether it is worth it
(it must save at least `MIN_GAIN_MS`, 30 minutes, and then shows the saving) and, if so, lists the exchanges to make (direction, how often, from when to when); "Why this plan?"
gives the reason of each step (Iron Ore into Charcoal while the mines are the bottleneck; Charcoal into Iron Ore once more mine levels no longer pay back before level 30, or all mines are maxed)
and the finish with and without. The switch on the card decides whether the dates follow the plan.
`bestExchange` finds the plan by search, not proof: at each of the exchange moments it may choose Iron Ore → Charcoal, Charcoal → Iron Ore or skip; it starts from
"Iron Ore → Charcoal for the first n moments, then Charcoal → Iron Ore (or nothing)", improves one moment at a time while level 30 comes sooner and drops the exchanges that
don't matter (checked against trying every combination on a small case in `test/furnace/sim.test.js`; on random cases it matched within a minute in 35 of 36 and was at most 12
minutes off). It only chooses at the fixed moments (the first now, then every 47.5 hours), not at any time in between.

**Code.** `calc.js` (parsers, the next upgrade's arithmetic), `sim.js` (the way to level 30), `store.js` (the state and its `localStorage` keys: `furnace_mines`,
`furnace_reduction`, `furnace_level`, `furnace_ore`, `furnace_coal`, `furnace_coal_rate`, `furnace_pass`, `furnace_skin`, `furnace_exchange`, `furnace_amounts_at`; the old
`furnace_last` is dropped) and `model.js` (what each card shows) are pure and tested; `render.js` draws the cards and `app.js` wires the inputs. Nothing is sent. The pictures are
`assets/buildings/{2001,2009_1,pic_city_15}.png` (the Iron Mine, greyed out at level 0; the Blazing Furnace; the strongholds that make Charcoal) and `assets/icons/{coal,iron,exchange}.png`.

### Territory Plan (`/territory/`)

In the "Frozen Era" group of the masthead; **the map and the table under it are public**, the **plan** (the Plan card with its steps, what it marks on the map and the **yellow stars** of the zone we aim to hold, with their legend and tooltip text) needs the view password, the admin password edits. Without the view password the Worker sends no steps (`GET /api/territory/state` answers `steps: []`) and the page hides the card. The **territorial map** of the home server (13 by 13 tiles around the Royal City,
cities and strongholds alternating, north up) drawn like the community planner's: the level shades, the alliance colours with their tag and `C1` / `SH2`, X and Y axes. The admin
plans what **our alliance takes next and what it abandons** by clicking tiles:

- **Plan mode** (default): a tile nobody on our side holds becomes a **take** (dashed outline in our colour, numbered in the order of the clicks), a tile we hold an **abandon** (dashed
  red outline with a cross); a take on a tile another alliance holds also **dims that alliance's colour**; a second click removes the mark. A tile the rules refuse isn't marked and the reason is shown.
- **Owners mode**: pick an alliance (or "Nobody") and click tiles to set their owner by hand, any tile, any alliance (kept by the alliance's id, `ALLIANCES` in `alliances.js`). A hand-made owner has a dotted edge. It is used only where the
  tracker's list has no entry for the tile.
- **Steps**: the plan is a list of **steps** (tabs "Step 1", "Step 2", ..., up to 10; everybody can switch between them), each with its own takes and abandons. **Step 1 starts from
  the map as it is, step 2 from the map with step 1 done, step 3 with steps 1 and 2 done**, and so on; the map shows the selected step (tiles that are ours only after an earlier step
  are faded), a red dot on a tab means something in that step no longer works. The admin adds a step with **+** and removes the **last** step with "Remove step" (a step in between can't
  be removed). In front of the steps is a **Current** tab that is always there and can't be removed, and the one the page opens on: the map as it is now with no step applied (nothing to plan on it; "Owners mode" still sets owners there). Changing a step **keeps the later steps**: each rests on the ones before it, so a take or abandon that a change no longer allows (a neighbour that is no longer ours, a protection that is still on, a limit that is now reached) turns **invalid there** (red, with its reason, and the red dot on its tab) and changes nothing for the steps after it; it is valid again as soon as it is possible again, and the admin removes it with its ✕ when it isn't wanted any more. **Implemented** (step 1's tab, two clicks) says step 1
  is done in the game: its takes become ours and its abandons nobody's in the hand-made owners (a tile the tracker lists keeps the tracker's owner until the next scan), the other steps move down,
  so the plan has one step less (a plan with only that step keeps one empty step), and it is saved at once with the editor staying open. A plan saved before the steps becomes step 1.
  Each step may have a **planned date** (the admin sets it with a date field under the tabs, with the editor open): a note for the alliance, shown on the tab and, for viewers, as "Planned for ...".
  It has no effect on the rules or the order of the steps, stays when the plan is cleared, and moves along with its step on Implemented.
- **Territories per alliance**: a card of its own under the map, a table of how many cities and strongholds each alliance holds on the map as shown (the owners at the start of the selected tab: on Step 3 the earlier steps are done, the step's own
  takes and releases aren't counted yet; the Royal City isn't counted, but its holder, from the tracker's `royal_city` layer, colours its tile and shows in its tooltip), the alliance with the most territories first (then the most Fire Crystals per hour, then the most Charcoal per hour, then by tag), each with its colour from the map. Two more columns, for everybody, show what all its territories give per hour (`tile.income` in `grid.js`, summed by `tally`): the Fire Crystals between the Cities and the Strongholds, the Charcoal (strongholds only) between the Strongholds and the Total (the table is sorted by them after the total).
- **Show protection timers** (checkbox under the map, on by default): draws the protection bubbles and the time left on the map and in the info box. An off is kept in this browser (`localStorage` `tp_protection` = `0`); on is the default and stores nothing. The JSON export always has the protection data.
- **Alliances are their tracker id, not their tag**: the tracker's `alliance.id` (`allianceId` of a tile and of `royal`) is the key of the change detection (an alliance that renames itself, WLV to WINK, is no change: only the tag in the snapshot moves), of the colours (`ALLIANCES` in `public/territory/alliances.js` lists `{ id, tag, color }`; the listed tag is only shown for a tile set by hand where the map doesn't name the alliance; an unlisted alliance's fallback colour comes from its id), of the table of territories per alliance (a renamed alliance stays one row), of our own alliance in the plan (`ALLIANCE` of wrangler.toml stays a tag, resolved to our id through `ALLIANCES`, else through the map) and of the hand-made owners (`{ "x:y": alliance id }`). A new alliance for the Owners palette needs its id in `ALLIANCES` (the ids are in the tracker's map: `alliance.id`). The Recent changes list shows an alliance by the tag the map has for its id now, so a later rename relabels the old entries by itself.
- **Export JSON** (a button styled as a link in the top right corner of the map card, for everybody like the map): downloads the current situation, never a plan step, as `territories-<server>-<date>-<hhmm>.json`: the 168 cities and strongholds with x, y, type (City / Stronghold), level, bonus (`Herb +5%`), RES (strongholds), the tracker's name and state, the owner (the alliance's `id`, tag, alliance name, `source`: `tracker` or `manual` for a hand-made one, which has no name), `protected` and `protected_until` (Unix seconds and ISO text, always, whether or not the timers are shown), plus `map_updated_at` (when the tracker scanned) and `exported_at`, both Unix seconds with an ISO text, a `format_version` (2) and an `alliances` list (`id`, `tag`, `name`, `cities`, `strongholds`, `royal_city` for each alliance that holds a territory or the Royal City). Key on the id: a tag changes when an alliance renames itself. No player names. The format is documented in the header of `public/territory/export.js`.
- **Off the final plan** (a card between the Unlocks card and the Recent changes, for everybody): the territories a wrong alliance holds on the live map against the final state of the community planner's plan (`public/territory/targets.js`, 100 tiles, ten for each of ten alliances, read from its Final step on 2027-01-02): "NSK · City Lv.4 · 737:337, should be SOIM". A territory nobody holds yet doesn't count, nor does one the final plan leaves to nobody; a click on a row frames the tile. The yellow stars are still only our alliance's own final tiles and only for the view password.
- **Time until cities become contestable** (the "Unlocks" card, `unlocks.js`; between the Plan and the Recent changes, for everybody): the kingdom-wide moments the higher city levels (Lv.3 to Lv.6) and the Royal City unlock, one row each with a timer that runs down to the second, and the moment in the viewer's local time. A row disappears when its moment is reached, the whole card when none is left. The moments are in `public/territory/unlocks.js`, **stored in game time** (UTC-2: game 00:00 = 02:00 UTC = 03:00 CET); add the next one there when the game announces it.
- **Map history** (a bar under the map, for everybody like the map; `public/territory/replay.js`, pure): a slider with **one step per game day**: the map as it stood at each daily reset (02:00 UTC = 03:00 CET, shown in the viewer's local time) from the first reset after the oldest recorded change on, and **Now** (the live map) at its end, with previous / next / Now buttons and the selected moment as its headline (on a past day a short note explains the outline; the bar keeps its height). It is **ownership only** (no protection timers, no plan marks, no hand-made owners): the page undoes the recorded changes (`GET /api/territory/changes`) from the tracker's owners now, newest first (a take gives the tile back to its `from`, an abandon to the alliance that gave it up; an alliance wears the tag the map gives it now), so a day is as rough as the changes' dates (the scan that showed them). The tiles that changed hands in the day before the shown step are outlined in white (net: a tile taken and lost again within the day is not), Now has no outline. The table of territories per alliance follows the step; a click on a tile only frames it (read-only, the notice says so for the admin). No changes recorded: no bar. Where the route cuts off older changes (`truncated`, over 2000) a note says so.
- **Recent changes** (a card under the Plan, for everybody like the map): the ownership changes (an alliance took a city, a stronghold or the Royal City, from nobody or from another alliance, or abandoned one; the Royal City from the first read that lists it), newest first, with the alliance's colour, a green TAKEN or red ABANDONED pill, the tile ("← FLOK" in red for the alliance it was taken from) and a rough time ("by 11:34", in the viewer's time zone, named under the list; the tooltip has the two scans it falls between; a click frames the tile, a second one lets go). **All changes are kept for good**; the page shows the newest 10, "Show more" up to 50, which makes the card longer (`GET /api/territory/changes` gives `{ changes, truncated }`, the newest 2000: the card takes 50 of them, the map history all). The tracker has no capture time (`fight_at` is of unknown meaning), so `src/tools/territory/changes.js` compares each read of the home map with the last snapshot (`territory_scan` and `territory_tiles`, read as `{ kid, scanAt, tags, ids, until }`) and dates a change by the two scans around it; the `afterRead` hook of `HOME_VIEW` in `handleView` records it (no request of its own), one `territory_changes` row per change (`{ id, kind, tag, from, aid, fromAid, at, since }`, `id` the tile, `aid` and `fromAid` the alliance ids; the key is `(at, tile)`, so the newest ones are one indexed query). Nothing is recorded on the first read (the baseline), for another server, or for a scan that is not newer; a tile taken and lost again between two reads is not seen; hand-made owners never count; a change of tag under the same alliance id is none. The list fills only as the map is read (a page visit, a scan from the hub, Player Watch after a scan). The protection ends are recorded too, for a later version of the map history, which replays ownership only for now (nothing reads them): a `territory_protections` row = `{ id, until, was, at, since }`, one row when a tile's `protected_until` is a new end (more than 60 s from the last known one, `PROTECT_JITTER_S`), the last ends in the snapshot's `until` (`territory_tiles.protected_until`). They are a table of their own so that the changes the page lists are not diluted.
- **Messages** ("limit reached", "saved elsewhere", the reason a click was refused) show in the column beside the map, above the plan; on a phone between the map and the plan.
- **The rules** (per step): at most **6 cities and 4 strongholds held** at once, at most **3 cities and 2 strongholds taken** in the step, a take must **touch a held tile or an earlier take**
  (diagonals count). A tile marked to be abandoned counts as a neighbour only while we are below the limit of its kind; at the limit it has to go first. The plan list shows each
  step with its reason, **in the order to carry them out**: a take at the limit comes after the abandon that makes room for it; the boxes show held now → after the plan and the takes against the daily limits. **Protection**: a territory under protection (the map's `protected_until`) can only be taken in a step whose **planned date** ends after the protection does: a take on one that is still protected at the end of that day is refused ("Still under protection at the end of this step's day", the tab gets its red dot) and isn't offered as a candidate. The day is the game's (it ends at 02:00 UTC of the next date, server time is UTC−2), the same for everybody; a step without a date isn't checked, nor is a tile an earlier step gave up. **Not checked**: that the territory stays connected after an abandon,
  the days a level opens, RES.
- **Save** stores the plan and the hand-made owners for everybody (another admin's newer save is refused: "saved elsewhere"); **Undo** goes back to the saved state; **Clear** empties the plan. A save **closes the editor**, as does **Close editor** (not while there are unsaved changes): the admin then sees the page as everybody else does, with an **Edit plan** button beside the plan to open it again. The page always **loads with the editor closed**, also for the admin.
- **The map follows Player Watch's scans**: the page never starts a scan itself. The cron scans the home server every ten minutes (whether a page is open or not, and whether Player Watch is switched on or not; the admin page can switch the scans off), and the update box, which **everybody** sees, counts down to that scan, turns into a spinning wheel ("updating the map…") when it is over and loads the new map once it is made (it reads the Worker's scan state every 10 seconds then, `GET /api/map/update?auto=0`: no request of the tracker's key, so any number of open tabs costs none of its day; a hidden tab reads nothing). If the new map doesn't come within five minutes the wheel stops ("no new map yet"); where the cron can't scan (switched off on the admin page, its key without Pro) the box says the map only updates by the button, and visitors without the action password see no box. The button ("Update map", action or admin password) starts a scan early. The tracker lists the
  territories in its `mechs` layer (empty on server 127 on 2026-12-25, all 168 rows since 2026-12-27); a tile it doesn't list keeps the owner set by hand.
  **Protection:** a territory under protection (the row's `protected_until`) has a translucent bubble on the map and the time left, in blue, above its name (or above the icon where nobody holds it), in days and hours ("2d 6h", "5h", "<1h"); the tooltip says "protected for ...". It is only shown: the planner's rules don't use it, and a tile an earlier step takes or gives up shows none.

### Arena Compare (`/arena/`)

The rules: `src/tools/arena/snapshot.js` (what is kept of an arena answer, the gear ids), `state.js` (the 30 days, the limits),
`public/arena/compare.js` (the comparison).

- **Where am I**: one table, you first, then the others (click a head to sort). Arena power, the sum of all skill levels (five
  slots per hero), the sum of all gear levels, the number of heroes in the arena teams, Raven level, Raven power, the sum of the
  Raven's six gear levels and a 30-day line of the arena power. The small number under a value is the change over 7 days (hover:
  since yesterday). Below the table: your rank in each column ("3 of 12"), the best value and the median.
- **My heroes against one player**: my arena heroes (my teams in order) as cards against the player chosen in the table (click a
  row or use "Compare with"; by default the strongest other player; the choice is in the address as `?player=<uid>`). A card pairs
  my hero with the same hero of theirs (by id, their strongest copy from any of their teams): **one bar per row**, grey up to what
  both have, then **green for what I am ahead by or red for what I am behind by**; their value left of the bar, mine right of it,
  then my difference (mine minus theirs; where a gear piece's rarity differs, the rarity step). The rows are the stars, the
  awakening level, the five skills (with picture and name where known, else the generic name) and the four gear pieces, with
  both heroes' power above. A hero they don't have is dimmed with only my side. The awakening row is left out while it is 0 on
  both sides, and the fifth skill while it is level 1 on both.
- **The Raven** of the chosen player is one more card of the same kind: level, stars, power, skill power and damage, the six
  pieces (level in a frame of the piece's quality, with the progress to the next level on the outer side) and the two sets. Its
  piece and set names are the game's English texts from the tracker, not translated. Remove is in the player's head above it.
- **Add** takes a name (exact, on `SERVER`) or a player id (any server), up to `MAX_PLAYERS` (20) besides you; you can't remove
  yourself. There is no refresh button: the daily run reads everyone, and adding a player reads them at once.

What the numbers are, and are not:

- **The arena teams are the lineups a player registered for the Triangular Arena, not their squads.** Measured on one alliance,
  only about a quarter of the arena teams had exactly the heroes of a squad. A player who doesn't change their teams shows the
  same heroes day after day (the numbers still move with their levels); some have fewer than three teams or none ("No arena team
  set"; they have a Raven, though).
- **The read time is the time of the request**: the tracker reads the game live on each call, so a day's numbers are as old as
  the last run, not as old as the tracker's map scan.
- **The arena is only played two weeks, then it rests two weeks.** Whether the teams stay readable during the break was not
  checked: a failed read keeps the last good day (and marks the player), an empty answer is stored as "no team".
- **Gear is compared by rarity (R, SR, SSR, UR), then level.** A piece's id is `1 0 <rarity> <slot>` (100503 = UR Gauntlets); the
  slots are Sword, Armor, Gauntlets, Boots, as in the game's own table. The Raven's quality colours (4 purple, 5 gold, 6 red)
  are an assumption.
- **Gear has no star level.** The tracker gives a piece only as an id and a level (0 to 60), never its stars (0 to 5). A level
  above 44 / 48 / 52 / 56 means at least 1 / 2 / 3 / 4 stars (the UR gear caps of the webapp), but a lower level can have any
  stars, so the page compares rarity and level only.
- **A hero's five skills are the game's own slots**: 1 Auto Attack, 2 Ultimate, 3 Active, 4 Passive, 5 Tenacity (the header of
  `scripts/skills.js` says where the names come from). Only the UR heroes' skills are numbered that way in the game's readable
  tables, and the pictures are the webapp's, so about half of the heroes in the arena teams (the SSR and SR ones) show the
  generic slot name and no picture. All five slots count (the fifth is level 1 on every hero seen).

## Pictures

- **Heroes**: `public/assets/heroes/<hero id>.png` (so `public/assets/heroes/50010.png`), committed with the rest, no extra step.
  Square PNG, about 76 x 76 (shown up to about 56 px; more is sharper on high-density screens). A hero without a picture shows a
  dark tile with its name (its id where there is no name; on the arena page the first letters), so a new hero or a missing file
  is visible, never broken. The game's own portraits (`game_asset_extractor`) are named by card codes (`pic_card4_01`), not by
  these ids, so the id has to be mapped to the picture by hand. The **names** are `public/assets/heroes.json` (`npm run heroes`,
  see its header): the game's own, never typed in or translated, shown first in a hero's tooltip (`Annie · level 150 · 10★ ·
  awakening 40`); a language the game lacks a name in falls back to English.
- **Icons** go in front of a text, in `public/assets/icons/`:

  | File | Shown in front of |
  | --- | --- |
  | `vip.png` | the VIP chip in a player's details and the VIP sort button (Squad ranking) |
  | `rank.png` | the Rank sort button above the Squad ranking (the letter R where there is no file); the Sanctuary and soldier tier buttons use `skins/castle_7.png` and `soldiers/t10.png` |
  | `skins/skin_<skin id>.png`, `skins/castle_7.png` | the Sanctuary level chip: the picture of the player's current castle skin (the latest `skin_id` seen; the tracker serves the same picture as its `hq_skin`); `castle_7.png` where none is recorded yet; a skin without a file shows no icon |
  | `tracker.png` | the Profile chip, which opens the player's page on the tracker in a new tab |
  | `soldiers/t<tier>.png`, tier 1 to 10 | the soldiers' icon, which depends on the tier: on the chip the player's highest, on a squad card that squad's own (the player's highest where an older squad has none recorded) |
  | `grain.png`, `herb.png`, `timber.png` | the resource names of the Plunder Watch's share bar (a colour swatch where a file is missing) |
  | `grain.png`, `herb.png`, `timber.png`, `diamond.png` | also the gatherings of Player Watch (table line and map marker; a coloured dot where a file is missing: `diamond.png` is yours to add) |

  Square PNG with a transparent background, shown at 16 to 22 px (32 x 32 or 64 x 64 is sharp on any screen). A missing file is
  never an error: the text shows without its icon, so icons can be added one at a time.
- **Caravan Rides**: `public/assets/caravan-rides/` (the game's pictures): `golden_small.png` / `regular_small.png` (about 280 x 200, transparent) in front of a trip's row, `role_vip.png` / `role_guard.png` (200 x 200 badges) in front of a guest's role, `coachman.png` (the coachman's hat, trimmed). The avatars (coachman, guest, the statistics' players) are the squad snapshot's (`avatar_url` of the alliance's members).
- **Arena**: `public/arena/assets/gear/` holds copies of the webapp's `items/gear` (R, SR, SSR, UR) and `gear/slots/`, and
  `public/arena/assets/skills/` with `public/arena/skills.json` is what `npm run skills` writes (see its header).
