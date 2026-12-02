# Unshield Watch

A Cloudflare Worker that posts to a Discord channel (and/or a Telegram chat) when a watched player goes from shielded to unshielded, with the
coordinates: `⚔️ **QueenSirox** [STBF] unshielded at **X 537 : Y 422** (K127) · power 189.6M · scan 20 min old · 23:15 ST`.
The alert, move and left lines end with the game's server time (`23:15 ST`: server time is UTC−2, its day resets at 00:00).
The texts use ⚔️ for an unshielded and 🛡️ for a shielded player; they are all in `src/messages.js`.

It uses the [Last Asylum Tracker API](https://api.lastasylumtracker.com/docs). The shield state (`shielding` on a player's
profile) isn't in the API's docs, and the tracker learns it from its own scan of the game map: **an alert is only as fresh
as that scan** (`scan … min old` in the message tells how much, from a day on as `1 d 3 h`). From 60 minutes on
the line adds `⚠️ stale` (the player may have shielded again), and `scan age unknown` stands when the tracker gives no
scan time.

## What it watches

In `wrangler.toml` (`[vars]`): the `SERVER`, and any of

- `ALLIANCES`: tags; every member is watched (the roster is read once a UTC day, so new members join the next day),
- `PLAYERS`: names (looked up once, then watched by their id, which stays when you edit the list, so a player who
  renames themselves in the game is still followed; only a new name is looked up, or all of them when `SERVER` changes. A
  missing or shared name is skipped and tried again the next day). A name may carry the alliance the player must stay in, `"QueenSirox:STBF"` (the case doesn't matter). When
  the profile then shows another alliance, or none, the Worker posts `🚪 **QueenSirox** left [STBF] → [NML] · last seen
  at **X 537 : Y 422** (K127) · no longer watched · 23:15 ST` once and stops checking that player. A name without a tag is always
  checked. Putting the player back on the list with another tag, or none, watches them again.

Edit the list, then `npx wrangler deploy`. A player alerts when first seen unshielded (so whoever is already open when
the watch starts, or when you add them, is told once) and whenever they go from shielded to unshielded after that.
Every change of a player's position is told as well, shielded or not:
`📍⚔️ **Vishneria** [STBF] moved to X 670 : Y 300 (was X 666 : Y 296) · scan 12 min old · 23:15 ST`, with 🛡️ instead of ⚔️ after the 📍 for a shielded
player (the first sighting of a shielded player is silent: there is nothing to compare with). `SHIELDED_MOVES = false` in
`wrangler.toml` turns the shielded ones off again (only an unshielded player's move is told).
When a deploy changes the list (a player or alliance added or removed, another tag, another server), the channels get
one note first, `📋 Watch list changed`, with a line each like `+ Anna [STBF]` or `− alliance NML`. It
is told once (kept for the next check if no channel took it), the very first list is not announced, and a mere
reordering is not a change.
Members of an `ALLIANCES` roster aren't tag-checked: one who leaves just drops out of the roster the next day.

## The request budget

Every `/v1` call counts against the key's limit per UTC day (1000 for a free key, 2000 with a paid Patreon membership;
`npm run check` shows how many are left), and a shield state costs one request per player. The Worker may use
`DAILY_BUDGET` of it, spread evenly over the day's 288 ticks, and checks the players in rotation. For a single 2000 key
`wrangler.toml` would set it to 1900, which leaves 100 for manual calls (without a setting the Worker uses 900, for a free key;
never set it above the key's limit). That is about 7 profile checks per tick:

| Watched players  | Every player is checked about every |
| ---------------- | ----------------------------------- |
| up to 7          | 5 minutes                           |
| 10               | 8 minutes                           |
| 30               | 23 minutes                          |
| 63 (an alliance) | 48 minutes                          |
| 100              | 1.3 hours                           |

With a free key (a budget of 900) these times are about twice as long. The rosters and name lookups come out of the same
budget.

### Several API keys

More keys add their budgets up. Give `LAT_API_KEY` all the keys separated by commas (one secret) and `DAILY_BUDGET` one
number per key **in the same order**: `wrangler.toml` has `DAILY_BUDGET = [1900, 1000]` for a key of 2000 (100 kept for
manual calls) and one of 1000 (all of it), so the secret is `lap_for_the_2000_key,lap_for_the_1000_key`. The table above
then holds for the sum, 2900 a day (about 10 profile checks per tick: 10 players every 5 minutes, an alliance of 63
about every 31).

- Every request goes to the key with the most requests left in the tick, so each is used in proportion to its budget.
- Each key counts its own requests and its own quota. A key the tracker rejects (401) or that has no requests left
  (429) stops for the rest of that tick (one without requests left rests until the UTC reset, a rejected one is
  tried again at the next tick) while the others carry on, and the request it failed is repeated on another key. A
  rejected key is posted once a day, with its number (`API key 2 rejected (401)`); the "limit used up, paused"
  warning only comes when every key is out.
- Keep the order: the counters belong to the position in the list. Add a new key at the end; if you reorder or remove
  one, the day's counters are wrong until the UTC reset (at worst a key is asked for a few requests too many and
  answers 429, which is handled). One number for `DAILY_BUDGET` stands for every key.
- `npm run check` uses the first key only, so the 100 requests kept back are on that one; the second key has none to
  spare.

## Setup (once, by hand, from this folder)

```bash
npx wrangler login
npx wrangler kv namespace create STATE      # put the printed id into wrangler.toml
npx wrangler secret put LAT_API_KEY          # the tracker's API key (lap_...); several: lap_a,lap_b (see Several API keys)
npx wrangler secret put DISCORD_WEBHOOK_URL  # Discord: channel settings > Integrations > Webhooks
npx wrangler deploy
npx wrangler tail                            # the log, one summary line per tick (see below)
```

`wrangler tail` shows per tick one summary line, plus a line for whatever went wrong or was posted:

```
checked 7 of 10 watched · 1 failed (Anna) · 0 unshielded · 0 moved · 0 left their alliance · requests today: key 1: 412/1900 used, 1488 left at the API; key 2: 130/1000 used, 870 left at the API
profile Anna (117662269567) failed: 502 (error code: 502) via key 2; checked again next round
lookup name:Ghost failed: 404 (not_found); tried again tomorrow
API key 1 rejected by the tracker (401), trying another key
posted to 2 of 3 channels: ⚔️ **Anna** [STBF] unshielded at **X 537 : Y 422** (K127) · power 189.6M · scan 20 min old · 23:15 ST
```

To post to several channels, give `DISCORD_WEBHOOK_URL` all the URLs separated by commas (one secret): every message goes
to every webhook. An alert counts as delivered once at least one webhook took it, a webhook that keeps failing is only
logged (`npx wrangler tail`). If none takes it (all fail, or none is set), the change stays pending and is posted on a
later check.

### Telegram (optional, as well as or instead of Discord)

A push to the phone through a Telegram bot. In Telegram, ask **@BotFather** for `/newbot` (it gives the token), open the
new bot's chat and press **Start** (a bot can't write first), then read your chat id:

```bash
curl.exe "https://api.telegram.org/bot<TOKEN>/getUpdates"   # result[0].message.chat.id (PowerShell: curl.exe, not curl)
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID                     # several chats (a group's id is negative): separated by commas
npx wrangler deploy
```

Every message goes to every Discord webhook and every Telegram chat, and counts as delivered once at least one of them
took it. Telegram gets the same text as HTML (names in bold; the reset time of the limit warning in UTC, as Telegram
has no relative times). A failing chat is logged by its id and the status, never with the token. To ring through Do Not
Disturb, set the bot's chat to "Always notify" (or exempt it from Do Not Disturb) on the phone. Without a token the
Telegram part stays off.

**A greeting on `/start`** (optional): whoever starts the bot gets what is watched (the alliances with their member
counts, the named players, and who left their alliance). Telegram has to call the Worker for that, so register its
webhook once, with a secret of your choice (letters, digits, `_` and `-`) that the Worker checks on every call:

```bash
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npm run deploy                                    # prints the Worker's URL, https://last-asylum-unshield-watch.<you>.workers.dev
curl.exe "https://api.telegram.org/bot<TOKEN>/setWebhook?url=<WORKER URL>/telegram&secret_token=<SECRET>"
```

Only chats in `TELEGRAM_CHAT_ID` get the list. Any other chat that sends `/start` is told its own chat id (so it can be
added to `TELEGRAM_CHAT_ID` by you) and nothing else. With a webhook set, `getUpdates` no longer works (that's what the
id reply is for); `curl.exe "https://api.telegram.org/bot<TOKEN>/deleteWebhook"` turns the greeting off again.

A rejected key (401) is posted to the channel(s) once a day. So is the daily request limit being used up (a 429, or the
last request leaving none): `⚠️ STBF Watcher: daily request limit used up, paused until <time>` (the UTC reset),
the time shown in each reader's own time zone. The checks then pause until the UTC day changes.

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

The code: `src/watch.js` (config, budget, rotation, change detection; no I/O), `src/messages.js` (**every text posted to
Discord and Telegram**: change a wording there), `src/api.js` (the calls: tracker, Discord, Telegram), `src/index.js`
(the tick, the KV state, the log lines and Telegram's `/start` webhook).
