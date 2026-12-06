# Squad Ranking

Which members of the alliance (SoIM, server 127) have the strongest squads? Once a day a GitHub Action takes a snapshot of
every member's squads from the [Last Asylum Tracker API](https://api.lastasylumtracker.com/docs), commits it as one JSON
file, and publishes a ranking page at `<site>/squads/` on GitHub Pages: the three strongest squads of every member and
their total (sorted by it), the places gained or lost and the change of the total since a week ago, and a history per
player. The site's root is a neutral landing page (`landing/`) with a card to this page (`/squads/`) and one to the
Alliance Duel viewer (`/duel/`); this page doesn't link to the viewer, and the other way round.

## Where the data comes from

`GET /v1/players/{uid}` has an undocumented `squads` list (found by probing, like `shielding` in `unshield_watch/`): per
squad `squad` (the slot, 1 to 4), `power`, `soldiers`, `soldier_load`, `heroes[]`, `troops[]` and `seen_at`. The tracker
learns it from the game map, so **a squad is only as new as its `seen_at`**: one the tracker last saw nine days ago still
shows its might of then. Soldiers lost in a fight lower the might (`soldiers` below `soldier_load`). Two slots can hold the
same lineup; that is the tracker's data. The tracker's own history has no squads, so ours starts with the first snapshot.
`?fresh=1` (a live lookup, same cost) is used for the roster and the profiles, so joins, leaves, names and power are
current; it doesn't make the squads newer.

## What the ranking shows

- **Top 3 squads: 1st / 2nd / 3rd**: the player's three strongest squads (of up to four), strongest first. These columns are a
  ranking by might, not squad numbers: hovering a value says which squad it is ("Squad 4: 36'610'138"). **Σ Top 3**: their
  sum, not the total of all squads. The list is sorted by it (▼), ties by name. A player with fewer than three known squads
  has gaps (—); one without any comes last with no place.
- **Each squad counts with the latest reading the tracker has for it**, not the highest: a might doesn't only go up, since gear
  moves between squads. The reading is the one the tracker saw last (the squad's `seen_at`; with the same sighting the
  newest snapshot), so a squad that is seen again weaker is weaker from then on. A squad the tracker hasn't seen again keeps
  its old reading, which can make the same gear count on two squads for a while (squad 1 was cached with it, then it moved to
  squad 2): that is the tracker's gap, and the squad cards show when each squad was last seen. A squad slot that a later
  snapshot lacks keeps its latest reading (a player never loses a slot); a failed read and an empty list add nothing.
  The price: a lineup that is temporarily weaker (gear moved away for a moment) shows as weaker until the tracker sees it
  again.
- **Δ**: the places gained (▲) or lost (▼) against the newest snapshot that is at least 7 days older than the newest
  (`COMPARE_DAYS`); `=` the same, `new` for a player who wasn't a member then (a new one, or one who came back). Nothing in
  the first week, while no snapshot is that old. **Change**: the total's change over the same time.
- A row is faded when the tracker last saw all of its counted squads more than 14 days ago.
- **Possibly outdated readings are marked.** A squad whose reading is more than 24 hours older than the newest reading of the same
  player (`OUTDATED_HOURS`) has been seen by the tracker before the player's other squads: gear moves between squads, so it may
  have lost or gained gear since (squad 1 was cached with the gear, then it moved to squad 2). On its squad card the "Last seen"
  line turns amber with a dot, and in the list an amber dot in front of the sum says that a squad counted in it is such a reading. The
  numbers stay as the tracker has them: this only says how far to trust them. The same flag runs through the history: in a
  player's charts a day whose sum counted such a squad is a **hollow point with dashed lines** into and out of it (the hover
  says why; a note appears under the charts), in the day-by-day table it has the amber dot, and a list row's **Change** is
  shown faint with a "~" when either of the two days it compares is such a day. Nothing is dropped or smoothed: a real jump
  stays visible.
- **The header (title, language) always stays at the top, and the table's head stays in view below it** while you scroll (both rows: the group label and the column heads) on screens 720 px
  wide and up. On a phone the table is wider than the screen and scrolls sideways (the player's name stays in view); its
  head scrolls away like the rest of the page, because a head can't stick below a sideways-scrolling wrapper and a scroll
  box of its own would be a scroll inside a scroll. Below the table: the time the data was fetched (in your local time; the date alone for data without one), the date it is compared with,
  the number of members and the rule of the ranking.
- **The player's avatar** is shown left of their name, as a small round picture loaded straight from the game's picture server
  (lazily, about 40 KB each, with no referrer). Without an avatar, with a link that isn't `https` or one that doesn't load,
  an empty circle stands in. The avatar links are published with the page, like the names. The details show it large (see below).
- **Open a row** for the details, top to bottom: the head of the player (the avatar large, the name, and chips: the alliance rank, **VIP**,
  **Sanctuary Lv.**, and the highest soldier tier as **Soldier T10**, each left out where it isn't known yet, then **Profile**, a link to the player's page on the tracker (`tracker.png` icon, opens in a new tab); below them the first
  day in the data and earlier names); the player's squads as cards,
  the way the tracker's own page shows them (Squad 1 to 4 in that order, whatever their might): the squad number, its might,
  a **Top 3** pill where it counts in the sum (the others are dimmed), its five heroes (picture, level, stars, the awakening
  level where there is one, a frame in the colour of the hero's quality), the maximum soldiers and when the tracker last saw
  the squad; then three charts one under the other at the full width (the sum of the top 3, the three strongest squads, the
  place), so the days line up from chart to chart. Each is drawn at the width it has and redrawn when that changes. Hovering
  one chart marks the same day in all three, with that day's numbers; days as a member only, gaps for the days away. Last the
  day by day table.
- **Only one player is open at a time**: opening a row closes the one that was open (the clicked row stays where it was on the
  screen, although the details above it vanish). The open player is in the address, `?player=118101311615`: a reload or a
  shared link opens the same details and scrolls to them, and opening or closing a row updates the address in place, without
  adding history entries. An id that isn't in the ranking is dropped from the address (of an older link with several ids,
  the first counts), and a player who left is found in the "Former members" list, which is unfolded for them.
- **Former members** (folded below): everyone in the data who isn't on today's roster, with their last values and history.
  They disappear 90 days after their last day (see below). If they come back, their history continues. A player is
  their `uid`, so a rename keeps the history.

## The data: one file per player, the last 90 days

`npm run fetch` (the workflow `squads.yml` runs it **twice a day, at 09:00 and 21:00 UTC** (10:00 and 22:00 in Switzerland in winter, 11:00 and 23:00 in summer; the game's reset is at 02:00 UTC), started by the
[trigger](#the-trigger), and on demand) asks for the roster and every member's profile: **members + 1 requests, about 95 a run, 190 a day**, against the key's limit. It adds that day
to every member's file, `data/players/<uid>.json`, and writes `data/meta.json` (the run's fetch time and its failed reads).
A run on the same day replaces that day, so the history keeps one entry per day, the day's last reading, and the second run only
makes the newest day fresher.

```json
{
  "uid": 114812657791,
  "name": "QueenSirox",
  "rank": "R4",
  "vip": 16,
  "level": 30,
  "avatar_url": "https://phs-image.globallap.com/V1_ASTC6_114812657791_1796158328414.jpg",
  "skin_id": 1015,
  "troop_tier": 10,
  "names": [["2026-12-04", "QueenSirox"]],
  "days": [
    ["2026-12-04", [[1, 34826194, 2325, 1796222329, [[50010, 150, 50, 5, 0, 68, 32, 10]], 10], [2, 29849484, 2305, 1795000000, [], 9]]],
    ["2026-12-05", "="],
    ["2026-12-06", null],
    ["2026-12-07", [[1], [2, 29900000, 2305, 1796300000, []]]]
  ]
}
```

- **A day is an entry because the player was on that day's roster.** The squads are `[slot, might, soldier_load, seen_at,
  heroes, troop_tier]` (`soldier_load`: the most soldiers the squad can lead, the only soldier count kept, as the current number
  changes with every fight; `troop_tier`: the highest tier, 1 to 10, of the squad's troops, which decides the soldiers' icon;
  older files without it, or with the soldier count as a third value, still read, with an unknown tier; heroes: `[id, lv, star, q, awaken, honor, ue, tier]`); `"="` = the same squads as the last known
  day, most days, since the tracker only learns a squad when it sees it on the map; `null` = the profile could not be read
  (the player is present, the squads unknown, and listed in `meta.json`'s `failed`: a failed read is never a leave). On a
  day with something new, a squad that is exactly as before is only `[slot]`; a squad left out is gone. A file never
  depends on another one.
- **What a player's file remembers once** (above the days, not trimmed with them): `rank`, `vip`, `level`, `avatar_url`,
  `skin_id` (the castle skin) and `troop_tier`, the highest troop tier (1 to 10) of their squads. `vip`, `level` and
  `troop_tier` keep the **highest** value ever seen, the avatar and the skin the **latest**; a value the tracker doesn't give (a failed read) never overwrites one. A
  failed profile still gets `level` and the avatar from the roster. The page shows all of them in the head of the
  player's details (see below). They are gone with the file, 90 days after a leaver's last day.
- **Only the last 90 days** (`HISTORY_DAYS` in `src/config.js`) are kept, in every file: each run drops the older days, and a
  file with no day left is deleted. So **a player who left the alliance is gone 90 days after their last day**. What was
  dropped stays in git's history; raising `HISTORY_DAYS` keeps more from then on. The page's charts and tables reach back
  that far, the rank and might changes only need 7 days.
- **Size:** about 4 to 10 KB per file with 90 days (the heroes, stored whenever a squad is new, are most of it), so well under
  1 MB for the alliance, and about 10 to 20 KB of new data a day. The bot rewrites every member's file each day, but git
  stores that as small deltas.
- A call that fails with no answer or a 5xx is tried once more, from the tracker's cache, after 3 seconds. A 404 isn't.
- The run is all or nothing: a rejected key (401), a used up limit (429) or no roster stops it with an error and **writes
  nothing**, so a half-empty snapshot can't pass as a mass drop. The workflow then fails and you see it in the Actions tab.
- The troops (but for their highest tier) and a player's own total power aren't stored. The files hold other players' names and avatar links (the page, too: it asks
  search engines not to index it, which is a request and no protection).

## Hero pictures and names

The squad cards show each hero by its game id (`50010`, the `id` in the tracker's squads).

- **Pictures** are files you put in **`viewer/assets/heroes/<hero id>.png`** (so `viewer/assets/heroes/50010.png`), committed with the
  rest: `build.js` copies `viewer/` into the site, so they are published with no extra step. Square PNG (the file name is
  fixed to `.png`); about 76 x 76 works at normal screen density, more is sharper on high-density screens (they are shown up
  to about 56 px). A hero without a picture shows a dark tile with its name (its id where there is no name), so a new hero or a
  missing file is visible, never broken. The game's own portraits (`game_asset_extractor`) are named by card codes
  (`pic_card4_01`), not by these ids, so the id has to be mapped to the picture by hand.
- **Names** are in `viewer/heroes.json` (`{ "50011": { "en": "Annie", "de": "Annie", "ru": "Анни" } }`), shown first in a hero's
  tooltip (`Annie · level 150 · 10★ · awakening 40`) and on the tile of a hero without a picture. They are the game's own,
  taken from its text tables, never typed in or translated: `npm run heroes` reads `HeroInfo.txt` of every language of the page
  from `../game_asset_extractor/out/data/GameData/basedb_F` (extract the game's texts there first; `-- --from DIR` for another
  folder) and writes the file. Run it again, and commit the result, after a game update that adds heroes: until then a new hero
  is "Hero <id>" in its tooltip. A language the game lacks a name in falls back to English.

## Icons

Small icons go in front of a text, in **`viewer/assets/icons/`** (committed; the build copies `viewer/`):

| File | Shown in front of |
| --- | --- |
| `vip.png` | the VIP chip in the head of a player's details |
| `skins/skin_<skin id>.png` (for example `skins/skin_1014.png`) | the Sanctuary Lv. chip: the picture of the player's current castle skin, the latest `skin_id` we saw (the tracker serves the same picture as its `hq_skin`). A player without a skin recorded yet (`skin_id` is null) gets `skins/castle_7.png`; a skin without its file shows no icon |
| `tracker.png` | the Profile chip in the head of a player's details, which opens the player's page on the Last Asylum Tracker (`lastasylumtracker.com/player/<uid>`) in a new tab |
| `soldiers/t<tier>.png`, tier 1 to 10 (`soldiers/t1.png` ... `soldiers/t10.png`) | the soldiers' icon depends on their tier: on the soldier tier chip (Soldier T10) the player's highest tier, on a squad card the tier of that squad's own troops (the player's highest where an older squad has none recorded) |

Square PNG with a transparent background, shown at 16 px, so 32 x 32 or 64 x 64 is sharp on any screen. A missing file is not
an error: the text is simply shown without its icon (and the file isn't asked for again during that visit). The text stays
next to the icon, so the icons can be added one at a time (and a tier without its file just shows no icon).

## Setup (once)

1. Get **an API key of its own** for this tool at the tracker (a free key's 1000 a day is plenty). Don't use the Unshield
   Watch's keys: they are spent to the last request.
2. GitHub repository > Settings > Secrets and variables > Actions > New repository secret: `LAT_API_KEY` = the key.
3. Run the workflow once by hand (Actions > Squad ranking > Run workflow) to get the first files and the page.
4. Deploy [the trigger](#the-trigger) so that it runs twice a day.

## The trigger

The workflow has no `schedule` of its own: GitHub's cron ran hours late or not at all. Instead a small Cloudflare Worker
(`trigger/`, free plan) has the cron `0 9,21 * * *` (in `trigger/wrangler.toml`) and starts the workflow through GitHub's API
(`workflow_dispatch` on branch `main`, the same as the "Run workflow" button; a run starts within seconds).

Setup, once:

1. GitHub > Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token: **Only select
   repositories**: this one; Repository permissions: **Actions: Read and write** (nothing else). Pick the longest expiry.
2. From `squad_ranking/trigger/`:

```bash
npx wrangler login
npx wrangler secret put GITHUB_TOKEN     # paste the token
npx wrangler deploy
```

- **The token expires** (a year at most). Then the trigger gets a 401 and no run starts: Cloudflare > Workers > squad-ranking-trigger >
  Logs / Observability shows `GitHub answered 401`. Make a new token and `npx wrangler secret put GITHUB_TOKEN` again.
- A server or network error is retried (3 attempts); a 401 / 404 fails at once, with GitHub's answer in the log. The log is Workers Logs, switched on by `[observability.logs]` in `wrangler.toml` (it records from the deploy on).
- Test without waiting: `npx wrangler dev --test-scheduled`, then open `http://localhost:8787/__scheduled` (it starts a real run).
- Changing the times: edit `crons` in `trigger/wrangler.toml` (UTC) and deploy again.

## The data branch

The data (`data/`) does **not** live on `main` but on its own branch, **`squad-data`**, which only the workflow writes: its commits
stay out of `main`, so nothing has to be pulled before a push, and `main`'s history is about the code. A run commits (to that
branch) and publishes the site **only when a player's file changed**; `meta.json` alone (the fetch time) is no reason, so a run
that finds nothing new leaves no commit and no deployment. `pages.yml` builds the site from `main`'s code and the newest data of
the branch. The first run creates the branch if it doesn't exist.

On your machine `squad_ranking/data/` is a **git worktree**, a checkout of that branch (`data/` is in `main`'s `.gitignore`):

```bash
# once, from the repository root: data/ becomes a checkout of the branch
git fetch origin squad-data
git worktree add squad_ranking/data squad-data

# bring in what the workflow committed
git -C squad_ranking/data pull

# after a local `npm run fetch` (the next workflow run puts the site right again anyway):
git -C squad_ranking/data add -A
git -C squad_ranking/data commit -m "chore(squads): local fetch"
git -C squad_ranking/data push
```

**Moving the data off `main` (once, if it is committed there now).** From the repository root, with your other work committed
or stashed. The branch is made in a second checkout, so your working tree isn't touched:

```bash
git worktree add --detach ../lap-squad-data               # a second checkout, next to the repository
cd ../lap-squad-data
git switch --orphan squad-data                            # an empty branch with no history
cp -r ../last-asylum-plague-tools/squad_ranking/data/. .  # the current data at the branch's root
git add -A && git commit -m "chore(squads): data branch, starting from the existing data"
git push -u origin squad-data
cd ../last-asylum-plague-tools && git worktree remove --force ../lap-squad-data

git rm -r --cached squad_ranking/data                     # main stops tracking the data (data/ is ignored now)
# commit that together with the workflow changes, then:
rm -rf squad_ranking/data                                 # it is on the branch now
git worktree add squad_ranking/data squad-data
```

## Commands (Node 22+, no dependencies; from this folder)

```bash
npm test                   # node:test: the table, the snapshot (stubbed tracker), the player files, the build, the page's helpers
npm run fetch              # today's snapshot into data/players/ (members + 1 requests; key in .dev.vars or the environment)
npm run build              # the site into site/ (git-ignored); --out DIR for another folder
npm run heroes             # viewer/heroes.json from the game's text tables (see Hero pictures and names)
npm run preview            # serves site/ on http://127.0.0.1:8080/ (--port N)
npm start                  # both in one: builds, then serves (npm start -- --port N)
```

`.dev.vars` (git-ignored) holds `LAT_API_KEY=lap_...` for local runs.

## The code

- `src/config.js`: server, alliance tag (`SoIM`: a capital i), the history length, the comparison and fading periods and the number of squads that count.
- `src/api.js`: the tracker calls. `src/snapshot.js`: one day's snapshot (retry, all or nothing). `src/players.js` (pure):
  the player files' format, merging a snapshot in, the 90-day trimming. `src/store.js`: reading and writing `data/`.
  `src/table.js` (pure): everything the page shows; its header comment has the rules.
- `trigger/`: the Cloudflare Worker that starts the workflow twice a day (`index.js`, `wrangler.toml`; tests in `test/trigger.test.js`).
- `fetch.js`, `build.js`, `preview.js`: the commands. `build.js` writes `api/ranking.json` and `api/players/<uid>.json` next
  to a copy of `viewer/`.
- `viewer/`: the page (`index.html`, `app.js`, `chart.js`, `format.js`, `i18n.js`, `style.css`), all ES modules, no build
  step. Every text is in `viewer/i18n/{en,de,ru}.json` (same keys and order, a test checks it; a new language is a file plus
  an entry in `LANGUAGES` in `i18n.js`). Names are put into the page as text, never as markup.
- The charts follow the dataviz rules: one axis per chart, 2 px lines, a legend, hover values, the dark palette checked
  as a set (squad 1 blue, 2 orange, 3 aqua).
