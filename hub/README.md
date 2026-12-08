# The hub

One site for every web tool of this repository: a Cloudflare Worker (free plan) with static pages and one D1 database.

| Page | Needs | What it is |
| --- | --- | --- |
| `/` | nothing | A card per tool; those that need the action password only show once it is entered. |
| `/squads/` | nothing | The alliance's squad ranking, read twice a day. |
| `/caravans/`, `/caravans/visitors` | nothing | Pumpkin Caravans nobody has plundered, and the players from other servers on our own. |
| `/leadership/` ("SoIM 2.0") | exclusive password | The new leadership (one R5, up to eight R4s) and who takes which responsibility (a lead and a team per task). The admin edits a draft and publishes it; this password sees what is published. Ready-made tasks (alliance events and affairs) are named in the reader's language; other tasks and groups take optional translations. |
| `/duel/` | view password | The Alliance Duel rankings the local capture (`../game_ad_ranking_capture`) commits. |
| `/plunder/` | action password | Plunder targets, nearest first. |
| `/arena/` | action password | My arena teams and Raven against others, read daily. |
| `/admin/` | action password | When each scheduled job runs and how its last run went, and the API calls left today per key. |

The **view password** opens the Alliance Duel. The **exclusive password** opens that too, plus the published SoIM 2.0
page. The **action password** opens everything (the Plunder Watch, the Arena Compare and the admin page as well), and
may change lists and plans and ask the tracker on demand. Enter either with the lock button in the top bar; the browser keeps it in a cookie until "Lock again".

## Set up (once)

From this folder, with a Cloudflare account:

```bash
npx wrangler login
npx wrangler d1 create last-asylum               # put the printed database_id into wrangler.toml
npx wrangler d1 migrations apply last-asylum --remote
npx wrangler secret put LAT_API_KEYS             # the tracker API key(s), several separated by commas
npx wrangler secret put VIEW_PASSWORD
npx wrangler secret put EXCLUSIVE_PASSWORD
npx wrangler secret put ACTION_PASSWORD
npm run deploy
```

`wrangler.toml` holds the server, the alliance, `ME`, and `DAILY_BUDGETS` (requests per UTC day of each key, in the keys'
order). Pushing to `main` deploys by itself once the repository has the secrets `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` (`.github/workflows/deploy.yml`).

## Develop

```bash
npm test                                         # node:test, no network and no Cloudflare needed
npm run dev                                      # build, migrate the local database, run on http://localhost:8787
```

For `dev`, put `VIEW_PASSWORD=...`, `EXCLUSIVE_PASSWORD=...`, `ACTION_PASSWORD=...` and, to ask the key API, `LAT_API_KEYS=...` into `.dev.vars`
(git-ignored). A job is fired by the time it runs at, here the Arena Compare's 02:40 UTC:
`curl "http://localhost:8787/cdn-cgi/handler/scheduled?time=$(node -p 'new Date().setUTCHours(2,40,0,0)')"`.
The local database starts empty. To work on the live site's data, copy it over (all tools; the local data is replaced;
`.wrangler/` is git-ignored, and the file holds other players' names):

```bash
npx wrangler d1 export last-asylum --remote --table documents --no-schema --output .wrangler/live.sql
npx wrangler d1 execute last-asylum --local --command "DELETE FROM documents"
npx wrangler d1 execute last-asylum --local --file .wrangler/live.sql
```

`npm run heroes` and `npm run skills` regenerate the hero and skill names after a game update (see their headers).

## How it is put together

- `src/index.js` routes `/api/<tool>/…` to `src/tools/<tool>/`; `src/cron.js` runs the scheduled jobs; `src/auth.js` is the three
  passwords; `src/tracker/` is the one client, key pool and cache every tool uses.
- `public/` is the pages. `public/shell/` is what they share: the top bar and its password gate, the texts, the number
  formats, the map. A few pure modules live there because the Worker and a page both import them
  (`public/arena/compare.js`, `public/squads/players.js` and `table.js`).
- `build.js` copies `public/` to `dist/` and adds the Duel under `dist/duel/`.
- Data: the table `documents` (each tool's own), `tracker_cache` (what the tracker answered, shared), `key_usage`,
  `auth_failures`.

### The free plan's limits, which shape the code

| Limit | Where it matters |
| --- | --- |
| 50 outgoing requests per run | `MAX_TARGETS` (40), `MAX_PLAYERS` (20), the squad job's batch of 35 |
| 50 database queries per run | several rows are written in one `batch()`, which counts as one |
| 10 ms CPU per run | the squad job merges 20 players per run; the ranking table is built by the page; of a server's map only the filtered answer is kept |
| 5 cron triggers per account (all its Workers together) | the hub takes one, and the time of a firing picks the job (`src/cron.js`) |

## Moving from the old tools (one-off)

1. Freeze them: set `crons = []` in `../plunder_watch`, `../arena_compare` and `../squad_ranking/trigger`'s `wrangler.toml`
   and `npx wrangler deploy` in each.
2. Export into `migrate/` (git-ignored; keep it as the backup):

   ```bash
   mkdir -p migrate
   npx wrangler kv key get state --namespace-id fe94a06cbc824a969b256868e0dffd02 --remote > migrate/plunder.json
   npx wrangler kv key get state --namespace-id f9791dc61ca54b3f84bfdf3252072129 --remote > migrate/arena.json
   git -C ../squad_ranking/data pull
   ```
3. Import: `node scripts/import.js`, then `npx wrangler d1 execute last-asylum --remote --file migrate/import.sql`.
4. Compare: `node scripts/compare.js https://last-asylum.<you>.workers.dev`, with `ACTION_PASSWORD`, `OLD_PLUNDER_TOKEN` and
   `OLD_ARENA_TOKEN` in the environment.

`scripts/import.js`, `scripts/compare.js`, `test/migrate.test.js` and this section go once the old tools are gone.
