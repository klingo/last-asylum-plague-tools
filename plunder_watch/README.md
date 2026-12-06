# Plunder Watch

A watchlist of plunder targets. You plunder someone every day, and now and then you find a player with lots of
resources. After Saturday's big fight such a target is often relocated, and finding them again by hand is hard. Add them
here once: their coordinates are read again from the [Last Asylum Tracker API](https://api.lastasylumtracker.com/docs)
every day (and whenever you press the button), shown in large type, and the list is sorted by the distance from your own
base (the straight line on the square map, so it is nearest first).

It is one Cloudflare Worker with a KV namespace, like `unshield_watch/`: the Worker keeps the list, refreshes it on a cron
and serves the page (`public/`) and its small API from one address. Nothing runs in GitHub Actions.

## What the page shows

- **My base**: your own coordinates (the player named in `ME`), refreshed together with the targets.
- **The map**: the square map of the game's world (the drawing of the Caravan Finder's page, copied), with your base as a white
  ring and a dot per target of your kingdom, coloured by the resource with the **largest share** (Grain yellow, Herb green,
  Timber brown; grey for no share or a tie at the top). A **red ring** marks a player who joined an alliance. Hover a dot for the
  name, place and share, click it to jump to the player's card. Targets in another kingdom aren't on it (a note says how many).
- **A card per target**, nearest first, in three sections: the avatar with the name (a link to their place on lastasylumtracker.com's map, `/map?kid=&x=&y=&uid=`, opened in a new tab; their player page while the place is unknown), `[alliance]`, kingdom (`K127`, amber
  when it isn't yours), level and a "Shielded" note (only while shielded); the share bar (below) in the middle; and the
  coordinates in large type at the very right, with the distance, a small "Scan 1 h ago" (how old the tracker's scan is,
  hover for what that means) and the Remove button under them. A target that moved since the last read says where it was,
  and a target whose last refresh failed says so (it keeps its older data). Power and VIP are read but not shown for now
  (`vip.png` and their texts are still there).
- **Travel time**: next to the distance, `≈ 2 min 50 s`. It is the distance times a constant measured once in the game
  (131.7 took 2 min 50 s, `SECONDS_PER_UNIT` in `public/format.js`), so it assumes the time grows in proportion to the
  distance and is only as good as that one measurement; it also depends on the march, which isn't taken into account.
- **Joined an alliance**: a player who had no alliance when last read and is in one now (the tracker's `union_abbr`) gets a
  **red border** and "Now in an alliance (TAG), seen <date>: do not plunder", and stays marked while they are in one (the
  mark is `alliance_joined_at` in the state); it goes away once a read finds them without an alliance again. A player first
  seen in an alliance, for example one added while in one, is not marked, and a profile that doesn't say anything about an
  alliance changes nothing.
- **The avatar**: the player's avatar link; a player without one has the tracker's default head (`avatar_url` is then a
  relative `/static/avatars/head_<icon_id>.png`, which the page loads from `https://lastasylumtracker.com`); and where there is
  no link and no `icon_id`, `head_90001.png` of the same site stands in (`DEFAULT_AVATAR` in `public/format.js`).
- **The share (Grain / Herb / Timber)**: one bar with a segment per resource, its icon and percentage inside (the icon from 18 %, the percentage from 8 %; hover for the rest), only for a player added with amounts. It is read-only:
  it is typed in once, when the player is added, and can't be changed afterwards (remove the player and add them again to
  correct it). The tracker has no resource data, so this is your own note.
- **Remove**: asks a second time, then takes the player off the list.
- **Refresh now**: reads the base and every target at once. Waits 5 minutes after the last refresh.
- **Add** (below the list): a player name (on the Worker's `SERVER`) or a player id, and optionally how much Grain / Herb / Timber the
  player holds, as plain numbers. Only their share is kept (whole percentages adding up to 100); the numbers themselves
  are not stored. Left empty, the player is added with no share, and none can be set later.

A target in another kingdom than your base has no distance and comes last. The page is in English, German and Russian
(the browser's language first). Times are shown in your own time zone.

## The data and its cost

`GET /v1/players/{uid}?fresh=1` gives `x`, `y`, `sid` (the kingdom), `nick`, the alliance tag, power, VIP, level, avatar,
`shielding` and `map_updated_at`. **The position is as old as the tracker's own scan of the game map** (the "Tracker scan
… ago" chip); a player who moved after that scan is found at the old place.

One refresh costs **targets + 1** requests of the key's daily limit (1000 free, 2000 paid), errors included: a daily
run with 20 targets is 21. Adding a player costs 1. At most **40 targets** (`MAX_TARGETS`), so a refresh stays under a
Worker's 50 subrequests. A 401 (key rejected) or 429 (limit used up) stops the refresh; the rest stays as it was.
The cron runs at **02:30 UTC**, 30 minutes after the game's reset, so Sunday's run sees where everyone ended up after
Saturday's fight (`crons` in `wrangler.toml`).

## Setup (once, by hand, from this folder)

```bash
npx wrangler login
npx wrangler kv namespace create STATE      # put the printed id into wrangler.toml
npx wrangler secret put LAT_API_KEY         # the tracker's API key (lap_...)
npx wrangler secret put ACCESS_TOKEN        # the page's password: any text you choose
npx wrangler deploy                         # prints https://last-asylum-plunder-watch.<you>.workers.dev
```

Open the printed address and enter the token (it is kept in the browser's `localStorage`). Set `ME` in `wrangler.toml` to
your own player name and `SERVER` to your server. To put the page on the landing page, write its address into
`PLUNDER_URL` in `landing/landing.js`; the card stays hidden while it is empty.

The address is public, the data is not: every `/api/*` route needs `Authorization: Bearer <ACCESS_TOKEN>` (compared in
constant time), and nothing is allowed while `ACCESS_TOKEN` is not set. The list holds other players' names and places:
keep the address to yourself.

## The API (all routes need the token)

| Route                          | What it does                                                                      |
| ------------------------------ | --------------------------------------------------------------------------------- |
| `GET /api/list`                | `{ me, targets, refreshedAt, nextRefreshAllowedAt }`, the targets nearest first    |
| `POST /api/targets`            | `{ query, amounts? }`: adds a player by name or id (1 request); `amounts` = `{ grain, herb, timber }` become the share; 404 / 409 (listed) / 400 (full, bad amounts) |
| `DELETE /api/targets/:uid`     | removes a target                                                                  |
| `POST /api/refresh`            | refreshes the base and every target; 429 with the list during the 5-minute cooldown |

State is one KV entry, `state`. A refresh reads all profiles first and merges them into the state as it is at the end, so
a target added or removed meanwhile isn't lost.

## Try it locally

Put both secrets in `.dev.vars` (git-ignored: `LAT_API_KEY=...`, `ACCESS_TOKEN=...`), then:

```bash
npm run dev                                   # wrangler dev with the cron test endpoint, http://localhost:8787
curl "http://localhost:8787/__scheduled"      # runs the daily refresh (spends real requests)
npm test                                      # unit tests, no network
```

**Icons** (optional, added by you): `public/assets/icons/grain.png`, `herb.png`, `timber.png` and `vip.png` (the VIP one is the squad ranking's), square PNGs with a transparent
background (64 × 64 or more; shown at 16 to 22 px) in front of the resource names and the VIP level. Where a resource's file is missing the page shows a
small square in its colour instead, a missing VIP icon is left out.

The code: `src/watchlist.js` (the entry, distance, sort and checks; no I/O), `src/api.js` (the tracker calls),
`src/index.js` (the Worker: routes, refresh, KV), `public/` (the page: `app.js`, `format.js`, `i18n.js` and
`i18n/{en,de,ru}.json`).
