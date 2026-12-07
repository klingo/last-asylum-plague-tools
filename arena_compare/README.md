# Arena Compare

Where do my arena teams and my Raven stand against other players'? Add the players you want to compare with once; their
arena teams and Raven are read from the [Last Asylum Tracker](https://lastasylumtracker.com) every day (and when you press
the button), kept for 30 days, and shown in two views. Hero skill levels, gear levels and the Raven are what it is about.

It is one Cloudflare Worker with a KV namespace, like `plunder_watch/`: the Worker keeps the list, reads it on a cron and
serves the page (`public/`) and its small API from one address. Nothing runs in GitHub Actions. **It needs no tracker API
key**: it reads the website's own routes (documented in `../tracker_api/openapi.json`: `getSitePlayerArena`, `getSitePlayer`,
`searchSite`).

## What the page shows

- **Where am I**: one table, you first, then the others (click a column head to sort them). Columns: arena power, the sum of
  all skill levels (five slots per hero), the sum of all gear levels, the number of heroes in the arena teams, Raven level,
  Raven power, the sum of the Raven's six gear levels, and a 30-day line of the arena power. The small number under a value is
  the change over the last 7 days (hover for the change since yesterday). Below the table: **your rank** in each column ("3 of
  12"), the best value and the median.
- **My heroes against one player**: below the table, my arena heroes (my teams in order) as cards against the player chosen in the
  table (click a row, or the "Compare with" list; by default the strongest other player; the choice is in the address as
  `?player=<uid>`, so a reload keeps it). A card pairs my hero with the same hero of theirs (by id, their strongest copy, from any of
  their teams): **one bar per row**, grey up to what both have, then **green for what I am ahead by or red for what I am behind by**;
  their value is left of the bar, mine right of it, followed by **my difference** (mine minus theirs, positive where I am ahead,
  negative where I am behind; where a gear piece's rarity differs, the rarity step). Each card has a row for the **stars** (in whole stars), the
  **awakening** level, the five skills (with the skill's picture and name where known, else its generic name: Auto Attack, Ultimate,
  Active, Passive, Tenacity) and the four gear pieces, and shows both heroes' power above them. A hero they don't have is
  dimmed with only my side. The awakening row is left out while it is 0 on both sides, and the fifth skill while it is level 1 on both.
- **The Raven** of the chosen player below the cards, as one more card of the same rows (the same bar and values,
  the bars against the highest level seen, or against the larger of the two for the powers): level, stars, power, skill power and
  damage, the six pieces (level in a frame of the piece's quality, with the progress to the next level on the outer side; the bar is the level plus
  its progress, and on the same level the higher progress leads) and the two sets. The Raven's
  piece and set names are the game's own English texts from the tracker (not translated). **Remove** (in the player's head above it)
  takes the player off the list.
- **Add** (below): a player name (exact, on `SERVER`) or a player id (any server). Up to 20 players besides you. **Remove**
  is in a player's detail (asks a second time). You can't remove yourself.
- **Refresh now** reads everyone at once; it waits 10 minutes after the last read, because every arena read is a live
  lookup at the tracker.

The page is in English, German and Russian (the browser's language first). Times are shown in your own time zone. Hero names
are `public/heroes.json` (the game's own texts, copied from `squad_ranking/viewer/heroes.json`), hero pictures are
`public/assets/heroes/<hero id>.png` (copied from there too; a hero without one shows a tile with the first letters).

## What the numbers are, and are not

- **The arena teams are the lineups a player registered for the Triangular Arena, not their squads.** Measured on one
  alliance, only about a quarter of the arena teams had exactly the heroes of a squad. A player who doesn't change their
  teams shows the same heroes day after day (the numbers still move with their levels), and some players have fewer than
  three teams or none (shown as "No arena team set"; they have a Raven, though).
- **The read time is the time of the request.** The tracker reads the game live on each call, so a day's numbers are as old
  as the last run, not as old as the tracker's map scan.
- **The arena is only played two weeks, then it rests two weeks.** Whether the teams stay readable during the break was not
  checked: a failed read keeps the last good day (and marks the player), an empty answer is stored as "no team".
- **Gear is compared by rarity (R, SR, SSR, UR), then level.** A piece's id is `1 0 <rarity> <slot>` (100503 = UR Gauntlets);
  the slots are Sword, Armor, Gauntlets, Boots, as in the game's own table. The columns show the slot's picture, each cell the
  piece's picture (its rarity) and level. The Raven quality colours (4 purple, 5 gold, 6 red) are an assumption.
- **Gear has no star level.** The tracker gives a piece only as an id and a level (0 to 60, the highest level depends on the tier), never its stars (0 to 5). A piece's level above 44 / 48 / 52 / 56 means at least 1 / 2 / 3 / 4 stars (the UR gear caps of the webapp), but a lower level can have any stars, so the page compares rarity and level only.
- **A hero's five skills are the game's own slots**: 1 Auto Attack, 2 Ultimate, 3 Active, 4 Passive, 5 Tenacity (its text table numbers
  a skill `hero id * 100 + slot * 10 + level`; the arena's `skills` are `[slot, level]` pairs of the same slots, which the data bears out:
  slot 1 is the lowest on most heroes, slot 5 is level 1 on all). The names are the game's, but only the UR heroes' skills are numbered
  that way in its readable tables, and the pictures are the webapp's, so about half of the heroes in the arena teams (the SSR and
  SR ones) show the generic slot name and no picture.
- **Skills count all five slots** of a hero (the fifth is level 1 on every hero seen).

## Cost and limits

A run asks **two routes per player** (arena and profile) and one name search the first time for `ME`: 21 players = 42 calls
and two KV operations, under a Worker's 50 subrequests, which is why the list is capped (`MAX_PLAYERS`, 20). The routes are
the website's own: no key and no quota, but undocumented and free to change or close, and each arena read is real work for
the tracker. So: once a day by the cron (**02:30 UTC**, 30 minutes after the game's reset, `crons` in `wrangler.toml`), never
polled, and the manual refresh waits 10 minutes. The state is one KV entry, `state`, about 2 KB per player and day (30 days).

## Setup (once, by hand, from this folder)

```bash
npx wrangler login
npx wrangler kv namespace create STATE      # put the printed id into wrangler.toml
npx wrangler secret put ACCESS_TOKEN        # the page's password: any text you choose
npx wrangler deploy                         # prints https://last-asylum-arena-compare.<you>.workers.dev
```

Set `ME` in `wrangler.toml` to your own player name and `SERVER` to your server (looked up once, then followed by id).
Open the printed address, enter the token (kept in the browser's `localStorage`), press "Refresh now", then add players.
The address is public (the landing page links to it, `ARENA_URL` in `landing/landing.js`), the data is not: every `/api/*` route
needs `Authorization: Bearer <ACCESS_TOKEN>` (compared in constant time) and nothing is allowed while `ACCESS_TOKEN` is not set.
The list holds other players' names and arena details: keep the token to yourself.

After a game update that adds heroes: run `npm run heroes` in `squad_ranking/` and copy its `viewer/heroes.json`, then run `npm run skills` here (it rewrites `public/skills.json` and copies the skill pictures from the webapp) (and any new
portraits from `viewer/assets/heroes/`) here. The gear pictures in `public/assets/gear/` are copies of the webapp's `items/gear/` (R, SR, SSR, UR) and `gear/slots/`.

## The API (all routes need the token)

| Route                       | What it does                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET /api/list`             | `{ meUid, names, maxPlayers, players, refreshedAt, nextRefreshAllowedAt }`; a player has `latest`, `change1`, `change7`, `trend` |
| `POST /api/players`         | `{ query }`: adds a player by name or id and reads their arena; 404 / 409 (listed) / 400 (full) / 502 |
| `DELETE /api/players/:uid`  | removes a player (400 for yourself)                                                                |
| `POST /api/refresh`         | reads everyone; 429 with the list during the cooldown                                              |

## Try it locally

Put the secret in `.dev.vars` (git-ignored: `ACCESS_TOKEN=...`), then:

```bash
npm run dev                                   # wrangler dev with the cron test endpoint, http://localhost:8787
curl "http://localhost:8787/__scheduled"      # runs the daily read (real calls to the tracker, two per player)
npm test                                      # unit tests, no network
```

The code: `src/snapshot.js` (what is kept of an arena answer), `src/state.js` (the state, the 30 days, the limits; no I/O),
`src/api.js` (the tracker calls), `src/index.js` (the Worker: routes, the run, KV), `public/compare.js` (the comparison maths,
used by the Worker and the page), `public/` (the page: `app.js`, `format.js`, `i18n.js` and `i18n/{en,de,ru}.json`).
