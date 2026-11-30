# Unshield Watch

A Cloudflare Worker that posts to a Discord channel when a watched player goes from shielded to unshielded, with the
coordinates: `🔓 **QueenSirox** [STBF] unshielded at **X 537 : Y 422** (K127) · power 189.6M · map data 2.3 h old`.

It uses the [Last Asylum Tracker API](https://api.lastasylumtracker.com/docs). The shield state (`shielding` on a player's
profile) isn't in the API's docs, and the tracker learns it from its own scan of the game map: **an alert is only as fresh
as that scan** (`map data … h old` in the message tells how much).

## What it watches

In `wrangler.toml` (`[vars]`): the `SERVER`, and any of

- `ALLIANCES`: tags; every member is watched (the roster is read once a UTC day, so new members join the next day),
- `PLAYERS`: names (looked up once, then watched by their id, which stays when you edit the list, so a player who
  renames themselves in the game is still followed; only a new name is looked up, or all of them when `SERVER` changes. A
  missing or shared name is skipped and tried again the next day). A name may carry the alliance the player must stay in, `"QueenSirox:STBF"` (the case doesn't matter). When
  the profile then shows another alliance, or none, the Worker posts `🚪 **QueenSirox** left [STBF], now in [NML] · last seen
  at **X 537 : Y 422** (K127) · no longer watched` once and stops checking that player. A name without a tag is always
  checked. Putting the player back on the list with another tag, or none, watches them again.

Edit the list, then `npx wrangler deploy`. A player alerts when first seen unshielded (so whoever is already open when
the watch starts, or when you add them, is told once) and whenever they go from shielded to unshielded after that.
While a player stays unshielded, every change of position is told as well:
`📍 **Vishneria** moved to X 670 : Y 300 (was X 666 : Y 296)`. A move while shielded is not.
Members of an `ALLIANCES` roster aren't tag-checked: one who leaves just drops out of the roster the next day.

## The request budget

Every `/v1` call counts (1000 a day, UTC), and a shield state costs one request per player. The Worker may use
`DAILY_BUDGET` (900, the rest stays for manual calls), spread evenly over the day's 288 ticks, and checks the players in
rotation:

| Watched players | Every player is checked about every |
| --------------- | ----------------------------------- |
| up to 3         | 5 minutes                           |
| 10              | 15 minutes                          |
| 30              | 50 minutes                          |
| 63 (an alliance) | 1.5 hours                           |
| 100             | 2.5 hours                           |

The rosters and name lookups come out of the same budget.

## Setup (once, by hand, from this folder)

```bash
npx wrangler login
npx wrangler kv namespace create STATE      # put the printed id into wrangler.toml
npx wrangler secret put LAT_API_KEY          # the tracker's API key (lap_...)
npx wrangler secret put DISCORD_WEBHOOK_URL  # Discord: channel settings > Integrations > Webhooks
npx wrangler deploy
npx wrangler tail                            # one line per tick: watched, checked, alerts, used, remaining
```

A rejected key (401) is posted to the channel once a day. A webhook that fails keeps the change pending, so it is
posted on a later check.

## Check one player

```bash
npm run check -- QueenSirox            # a name, on the SERVER of wrangler.toml
npm run check -- 114812657791          # a player id
npm run check -- QueenSirox --server 128
npm run check -- QueenSirox --full     # the tracker's whole answer as JSON
```

It prints the shield, alliance, position and the age of the tracker's data, and how many requests the key has left.
It costs 1 request and reads `LAT_API_KEY` from the environment or from `.dev.vars` (`LAT_API_KEY=lap_...`, git-ignored).

## Try it locally

Put both secrets in `.dev.vars` (git-ignored: `LAT_API_KEY=...`, `DISCORD_WEBHOOK_URL=...`), then:

```bash
npm run dev                                   # wrangler dev with the cron test endpoint
curl "http://localhost:8787/__scheduled"      # runs one tick (spends real requests)
npm test                                      # unit tests, no network
```

The code: `src/watch.js` (budget, rotation, change detection, the Discord text; no I/O), `src/api.js` (the calls),
`src/index.js` (the tick and the KV state).
