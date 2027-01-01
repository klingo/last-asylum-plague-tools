# Game AD Ranking Capture

Reads the **Alliance Duel** daily ranking of *Last Asylum: Plague* from BlueStacks (ADB screenshots + OCR), stores it as
one file per calendar week and shows it in a local browser page: points per day, total and average per player,
with a "My alliance" filter. A local helper; nothing is sent anywhere. Its only input to the game is taps and swipes (it
only reads the Android clipboard, when a name is copied from the game's profile card).

## Use

Double-click **`start_gui.bat`**: it creates `.venv` if missing, runs `pip install -r requirements.txt` on every start
(offline it warns and goes on) and opens the window. The first scan downloads the OCR models (about 30 MB).

In the window:

1. **Checks** run when it opens (adb, device, game, the screen the game shows): everything should say OK. BlueStacks needs
   *Settings > Advanced > Android Debug Bridge* switched on and the game running.
2. **Scan** opens the Rank screen by itself (from the map, or from wherever the game is) and reads every ticked day that has
   data. **Do not touch the emulator while it runs.** One day with 160 players takes about 3.5 minutes. **Stop** ends it
   at once: from the click nothing more is sent to the game (no tap, no swipe, not even closing a player's card that is
   open: close it by hand). Rows read so far stay (an unfinished day is stored as not complete).
3. **Scan alliance members** (slow, OCR; the tracker's **Update members** button does it without the emulator) reads the alliance's member list (Alliance > Alliance Members) for the zero-point days, see
   below. Run it when someone joined or left, not every day. It also reads both alliances' rosters from the tracker again
   (see **Names: the tracker's rosters**).
4. **Open rankings in browser** shows the weekly files. **Open data folder** opens `data/`.

Command line (from this folder): `.venv/Scripts/python main.py check | capture [--days mon,tue] [--force] | members [--since DATE] [--scan] | tracker [--opponent SERVER:TAG] | status | view`.

## How it works

- **Navigation** (`screens.py`): every screen is recognised by its text; the Duel's icon on the map (no text) by matching
  `templates/duel_icon.png`. Each step is checked, an unknown screen is left with the on-screen back arrow (never the Android
  back key), and after a few of those it stops with a message instead of tapping around.
- **Servers**: the Duel's **Details** tab shows both alliances' server numbers (`#127` for yours on the left, `#122` for the
  opponent on the right). On a Sunday the Duel has no Details tab: its **Settlement** tab (the week's final result) shows
  the same numbers. A scan reads them once per week, before it opens the Rank screen, and keeps them in the week file's
  `meta` (`my_server`, `opponent_server`); a week that has them is not touched again (`--force` / "Read final days again"
  reads them again). It is best effort: a tab that cannot be read costs a message in the scan log, never the scan (the
  tracker's rosters then fill the numbers in). The API tables (`aggregate.week_table`) carry both numbers.
- **Days**: Monday to Saturday (the Duel has no Sunday, but the week's ranking can still be read then). A day tab the game
  does not switch to has **no data yet**.
  A day's numbers are **preliminary** until its game day has ended: the game's day changes at the 02:00 UTC reset (server
  time is UTC-2), i.e. 03:00 CET / 04:00 CEST, so Monday's list is final from Tuesday 03:00 CET on. A preliminary day is
  recorded (marked `final: false`, "preliminary" in the viewer) and read again by every scan. A day is **final** once a
  complete scan of it *started* after its game day ended (a scan that runs across the reset does not count); final days are
  skipped (`--force` / "Read final days again" reads them again), so a run only fills in missing and preliminary days.
- **Reading a list** (`scan.py`, `rows.py`): scroll to the top (fast swipes, several between two looks at the screen, nothing read on the way), read a page, swipe, repeat until two swipes bring nothing new
  (the list ends at the last player with points, at most 200). Pages are merged by rank. The swipe length is measured from
  where the same cards sit on two pages, so a skipped card is noticed and read again, and so is a single card within a page\n  that was not recognised (its rank is missing: the list is moved and the card read again, twice at most). Ranks 1-3 are medals: they get their
  rank from the card below. The points are the anchor of each row; name, alliance and rank are found around them.
  From about rank 105 on the game shows "Not ranked" instead of a number: those players are read all the same (name, alliance,
  points), placed by a card the earlier pages already read, and numbered by their position in the list, which is by points
  (highest first, the last one has the last rank).
  A rank no row was read for is named in the day's line of the report (`Thu: 159 rows, !! MISSING RANKS: 81`), also on later
  runs that skip the day as final; read it again with `--force`, or add the row to the week file by hand.
- **OCR**: RapidOCR. Latin names and digits are read well; rows with an empty or unsure name are read again with a Cyrillic
  model. A name made of square symbols (`■□■`, the game's stand-in for characters its font lacks) is no text to any
  model: when both engines found no name, the name line is searched for solid and outlined squares (`symbols.py`). Anything
  still unreadable is stored as `?` and goes to the review list.
- **Names copied from the game** (`copy_name.py`): a card whose **name has any chance of being misread** is opened once,
  when its page is first read: a tap on the portrait opens *Doctor Info*, its three dots *User Profile*, whose **Copy**
  button puts the exact username on the Android clipboard (`device.clipboard`, ADB's clipboard service: the transaction
  number is Android 9's, BlueStacks'). The name replaces the OCR's, the card is no longer in the review, and both
  overlays are closed with their X, so the list is where it was. Which cards:
  - **an alliance with a roster** (see below): only a name the roster *proves* is trusted, whatever the OCR's confidence:
    the same text as a roster name, or the same but for what the OCR cannot see (case, decoration, Cyrillic look-alikes,
    `I l | 1`, `O 0`) with no other roster name looking the same. Every other name is copied: a leaver, a new player, a
    name the OCR damaged, a name of squares (the game also draws any character its font lacks as one).
  - **an alliance without a roster** (no key, nothing found, a third alliance): the OCR's own signs decide
    (`Row.name_unsure`): no name read, a word of it below 98 % confidence (`NAME_CONFIDENCE`; clean reads are 99 %+), or
    a name that is not only letters and digits free of `I l 1 O 0`, `rn`, `vv`, `cl`. That is most names, so a week
    without the opponent's roster takes long (about 70 cards a day, 10-15 s each): read it with `main.py tracker`.

  Each step is checked by the screen's title; a card that opens nothing, has no profile or whose Copy leaves the
  clipboard unchanged costs only the name (the OCR's reading stays and the card goes to the review as before); a screen
  that is none of the expected ones, or overlays that do not close, stop the scan (`NavigationError`), since the scan
  must not tap on top of them. Your own card is left out.

## Going on after a failed scan

A day whose scan did not reach the end (it stays preliminary, not final) is read again on the next capture, but **goes on from
the rows it has**: if the earlier scan was made after that game day had ended (the list does not change any more), its rows count
as read, their cards are not opened again to copy the names, and they place the cards without a rank number. Only the rows whose
name could not be read are read and copied again. The scan still goes down from the top (looking at a page is cheap, copying a
name is not). A day read before its end (today's) always starts from scratch, its list is still changing.

## Files

- `data/<year>-W<week>.json`: one calendar week (ISO), committed. `{week, start, meta: {my_name, my_tag, my_server, opponent_server, alliances},
  days: {mon: {date, captured_at, final, complete, rows: [{rank, name, tag, points}]}}}`, one row per line so a
  diff shows what changed. A row has only its alliance's tag; `alliances` gives each tag's full name. `complete: false`
  means the list was not read to its end. Older weeks have `opponent_members` in `meta`, the opponent's member count as
  entered by hand: it stays and wins over the tracker's count; new weeks don't get it.
- `corrections.json`: two sections, written into the data files: a scan stores corrected names, and **`main.py apply`** (the
  window's **Apply corrections**; it also runs at the end of every scan) rewrites the week files and member lists after you
  edited this file, also for days that are final and never scanned again. The viewer applies it as well when it builds
  its table, so an edit shows at once; it is only in the files after `apply`. The files should hold no misspelling.
  - `"known"`: a list of names that are right although the tracker's roster does not have them (a player who left, a
    name the tracker spells differently). Every other name that is not in its alliance's roster is flagged (see below).
  - `"corrections"`: `"misread": "right"` replaces that text wherever it is a name, alliance or tag (the game's font makes
    `I` and `l` look the same: `"SolM": "SoIM"`); `"<week>/<day>/<rank>": "name"` sets the name of one card, e.g.
    `"2026-W47/mon/18": "Name"` for a name the OCR could not read (stored as `?`).
  - `"aliases"`: a player who **renamed**. `"OldName": "NewName"` makes every card named OldName, in every week, a card of
    NewName, so the days before and after the rename are one player in the table (total and average over all
    of them). Look-alike spellings of OldName match too, and renames can be chained (`"A": "B", "B": "C"`).
- `members/<year>-W<week>.json`: the alliance's member lists, one file per calendar week (see **Members** below).
- `tracker/<year>-W<week>.json`: the two alliances' rosters (exact in-game names) and member counts from the tracker, one file per calendar week,
  committed, and, in older files, the own alliance's joins and leaves (see **Names: the tracker's rosters** and **Members** below).
- `review/<week>/<day>/rank-<n>.png` (git-ignored): pictures of the cards the OCR was unsure about, to check by eye.

## Members: the zero-point days

**The tracker keeps this list up to date by itself** (`tracker_members.py`): every capture reads the own alliance live from the
tracker, in the same request that gives the name roster, and stores a member list (`"source": "tracker"`, names and ranks, valid
from today) whenever somebody joined or left or a rank changed. `main.py members` (the window's **Update members (tracker)**) does
just that without the emulator; `members --scan` (the window's **Scan members (slow)**) reads the game's screen instead, which
takes long and relies on OCR: it is only for when the tracker is behind the game ("N players of your alliance are not in the
member list" stays after an update). A list read in the game the same day is never replaced by the tracker's.

`members` (or the window's **Scan alliance members**) reads the alliance's member list, which is only needed when someone
joined or left, and the viewer then counts every member missing from a day's ranking as **0 points** for that day (in
italics, with a tooltip): the zeros are part of the average, the day gets the lowest colour. Players of other
alliances are not touched.

- The screen shows the leader pinned at the top and the other members as cards in two columns, **grouped by rank, each group
  foldable**. A folded group shows no cards: the scan reads every group header's arrow (up = folded) and opens the folded
  ones (they stay open in the game). The cards of a group must add up to the group's count and everything to the member
  count at the top of the screen; a list that does not add up is **not stored** (a wrong list would put wrong zeros in the
  table).
- This screen only takes a drag that starts on a card: a swipe that starts on a rank header or in the gap between two rows
  does nothing. A swipe that moved nothing is repeated from other start heights, and only counts as the end of the list when
  every one of them failed.
- **One file per calendar week**, like the points files: `data/members/<year>-W<week>.json` holds that week's lists
  `{since, scanned_at, total, members: [{name, rank}]}`. A list is valid from its `since` day (the game day it was read,
  or `--since YYYY-MM-DD` when the change is known to be older; the date can also be edited in the file) until the next one.
  Reading the list again on the same day replaces it, and the scan says who **joined or left** since the list before.
- **Which list a day uses**: the most recent list valid by that day, so a week without a list of its own uses the latest
  earlier one (you only read the list when someone joined or left) and a joiner counts from the list on, a leaver only up
  to it. If there is none, the earliest list of the same calendar week (a first list read on Wednesday also covers Monday
  and Tuesday); else the day has no member list and gets no zeros, so weeks before the first list stay as they are.
- **A leaver does not fill a week with zeros.** A member of the list that applies to a day who is not on a newer list has left
  since (the tracker's list is read on every capture, so the newest list is who is in the alliance now). Their zeros stop after
  the last day they were on a card: later they may have left or just not played, and that is not known. A leaver who was on no
  card of the week is not in its table at all. A member who is on the newest list keeps all their zeros.
- The zeros are worked out when the table is built, never written into the weekly points files: a corrected or backfilled
  list changes the history at once.
- **Joins and leaves, up to 2026-12-09.** The member list is only read now and then, so a player who left would keep
  getting zeros until the next read. Older files in `data/tracker/` have the own alliance's joins and leaves (`events`),
  and `Corrections.full_member` gives no zero for a day before a join, after a leave, or on the day of either (a member
  for only a part of a day: how much they could have played is unknown). The day shows `-` and is left out of the average (a player with no day at all is not in the table);
  points on such a day still count. A member list read after the leave that has the player again wins (they are back).
  They came from the tracker's website, which can't be read any more (the key API has no such route), so **read the member
  list again when someone leaves**. A player the events do not know is judged by the list alone.
- **The ranking tells when the list is out of date.** After each ranking scan, players of your alliance who are not in the
  list that applies are reported as probably joined, and listed members who appear under another alliance as probably left
  ("Read the member list again"): you do not have to remember to re-scan.
- **A joiner counts without a new list.** A player of your alliance who is in a day's ranking but not in that day's list is
  taken as a member from that day on (the days before are left empty: they were no member yet), so their later days
  without points get a zero as well. This holds for the week the table is built for; reading the list again makes it
  official (and gives the rank).
- Member names are matched like the ranking's names (look-alike characters, case, `corrections.json` and aliases), so a
  renamed member is one player. A member whose name could not be read (`?`) cannot be matched and is left out.

## Names: the tracker's rosters

The OCR misreads names (`I` and `l`, decoration, Cyrillic letters that look Latin), and the member list is read by OCR too.
The Last Asylum Tracker has the exact names, so the viewer **snaps** every name to its alliance's roster
(`namematch.py`, applied in `corrections.Corrections.row` before a name is written, and for older files by `main.py apply`):

1. the same text is right;
2. the same *key* (case, spaces, decoration and invisible fillers, accents, Cyrillic look-alikes, `I l | 1`, `O 0` ignored)
   gives the roster's spelling (`Sauron` becomes `Sаurоn` with its Cyrillic letters, `Kittycats` becomes `꧁Kittycats꧂`);
3. a name that is nearly the same (85 % alike, 5 letters at least) and clearly closer than any other gives it too;
4. a name the OCR **cut short**: it reads Latin letters and digits well but loses others, so `Марри72` comes out as `72`.
   A name that is a part of exactly one roster name that has such characters (non-ASCII), and that no other card of
   the same day already has (a player is in a day's list once), is that player. This is decided per day, so two cards
   that want the same player get neither. A Latin name that is only the start of another (`Anna` / `Annabelle`) is not completed.
5. a name the OCR **scrambled** (`иффЛц` for `Лyффи`: the same letters in another order, one misread): at least 80 % of its
   letters are one free roster name's (a name no card of the day has, with characters the OCR cannot read), and no other
   such name comes within 0.2 of that;
6. a name of **symbols only** (`-•-` for `-•Анна•-`): the symbols are, in order, in exactly one such name.

A tie, a name the roster does not have (a leaver, a name too far off) and a `?` stay as read; `corrections.json` still comes
first (a hand-set name is snapped too, to the roster's spelling of it). The review list at the end of a scan leaves out the cards
the roster settles. The member list's names are snapped the same way.

**A name that is not in the roster is flagged, never guessed.** What step 4 cannot settle (no or several players could be
meant, a leaver, a scrambled name) stays as read. After every day the report lists each card whose name its alliance's roster does not have, with the
roster names it may be (`? rank 113: "Noggi" (SoIM): not in the tracker's roster, maybe "Nogi99"`; a player another card of that day
already has cannot be it, so that name is left out; the all-weeks list leaves out the names every one of the text's days has), and **Apply corrections**
(and the end of every scan) lists them for this week and the two before it (`REPORT_WEEKS_BACK` in `config.py`; older ones are left be). Fix each one in `corrections.json`: `"misread": "Right"` (every card of
that text) or a card key, or put the name under `"known"` when it is right (a leaver). Names of an alliance without a roster
are not checked, and a `?` is the OCR review's business.

**The data files are written corrected.** A scan reads the week's rosters right after its first scanned day (which says who
the opponent is) and corrects and reports every day with them; when the run ends, every week file and member list is corrected
again (`apply_files`), so a new week's files are clean as soon as the scan ends. After you edit `corrections.json` (a hand-set
`?` name, a rename), run `main.py apply` or press **Apply corrections**. The raw OCR text is not kept: the review crops
(`review/`) are the record of what the card looked like.

- **Where the rosters come from**: `tracker_roster.py` asks the tracker's key API (`tracker_api/`) for each alliance: the
  own one (`my_tag`, `my_server` of the week file) and the opponent (the week's other tag, `opponent_server`), by the id
  an earlier week has, else by server and tag (case-sensitive), one request of the key each. Without a server number, or
  when the tracker has nothing under it, the alliance is looked up by its full name (`meta.alliances`). Many servers can
  have an alliance of one name, so of those with the tag the one on the server is tried first, and it only counts if it
  has at least half of the players of the week's ranking (this can take a few requests). Tags are compared by `store.spelling_key`, which merges look-alike characters, also a Cyrillic letter and the Latin one it
  looks like (the tracker spells a tag `Pус` with a Latin P, the OCR reads `Рус`). The server the tracker gives
  is written into the week's `meta`. The website's own routes, which needed no key, answer a Cloudflare challenge (403).
- **The key**: the `LAT_API_KEYS` environment variable (one key, or several separated by commas), else the `LAT_API_KEYS`
  line of `../hub/.dev.vars`, so with the hub set up on this computer there is nothing to do. It is only sent to the key API.
- **When**: once per week and alliance. A capture that stored a day reads the rosters the week does not have yet, before it
  reports that day (the opponent is only known from the first day's rows); **Scan alliance members** and `main.py tracker` read them again (someone joined,
  the opponent changed a name). A player who leaves during the week stays in that week's file, and the names of all weeks of an
  alliance are used, so older cards still match.
- **By hand**: `main.py tracker` needs no emulator. If the opponent is not found (its tag or name was
  misread), give it: `main.py tracker --opponent 115:3DD` (server and tag), or the tracker's alliance
  id (the number in the alliance page's address).
- **Best effort**: no network, no key or a changed answer costs a message, never a scan; without a roster nothing is snapped.

## Viewer

Week selector (newest first), **My alliance** (the alliance of your own pinned row), sortable columns. The **Rank** column
(R5 is the highest, sorted R5 first) is the member's alliance rank from the member list, so it is there for your own
alliance; players the lists do not know (other alliances) have none. A member who left keeps the last rank known. A player missing from
a day's list shows `-` and is left out of the average (not counted as 0). The same player read with `I` one day and
`l` another is one player. Days that are still preliminary are marked "preliminary" in orange (hover for the explanation). The info line under the table shows when the last scan was
taken, and hovering a day's heading shows when that day was scanned (both in the viewer's local time). On your own alliance's rows every daily cell has a small icon on the left
(`viewer/assets/`): `red.png` below phase 5, `green.png` from phase 9, `amber.png` in between (the first and last phase
of the colour scale in `config.py`).

The **Bottom 10** page (`viewer/bottom.html`, table from `bottom.py`, route `api/bottom.json`) lists the alliance's weakest
members over the newest 4 weeks, so it moves on by itself as weeks are scanned. Only your own alliance's members of the newest
week count, and only **final** days (a preliminary day can still change; on a Monday the window may hold just 3 weeks).
**Saturday** can still be read on Sunday, and that scan makes it final. The ranking is gone with the reset at the end of
Sunday (Monday 02:00 UTC: 03:00 CET, 04:00 CEST in summer, the game has no summer time), so from then on Saturday is final
whatever its last scan was. Scan on Sunday: points only grow during a day, so an earlier scan can miss the last minutes
of play, never invent any.
This holds on every page (Saturday loses its "preliminary" mark, the week is no longer "In progress", Saturday's duel points
count). The static site only knows it at the time it
is built, so it moves on with the next deploy.
The two "below phase" columns show the share of the member's days first, then the count (`60% (3/5)`).
Every day is measured against the Duel's phases: below phase 7 (`MINIMUM_PHASE`) is a miss, below phase 9 (`TARGET_PHASE`)
is short of the goal (phase 8, `MIDDLE_PHASE`: 3'620'000 points a day, only draws the Below P8 line), and **whoever reaches phase 9 on every day is never listed**, even if they would be among the bottom
ten. The order is: most misses, then most days below phase 9, then the lowest average, then the name. A day filled in with
0 points (member missing from the ranking) counts; a day before a member joined does not. **R2** (the vacation flag) is
shown with a highlighted rank and a tooltip but ranked like everyone else; R1 is treated normally. Each week's average is
shown too, its heading links to that week's details. The week columns run from the newest on the left to the oldest on the right.

The **Below P7**, **Below P8** and **Below P9** lists (the same page with `?list=p7` / `?list=p8` / `?list=p9`, the table's `full` block) are for kick
candidates: **every** member whose daily average was below phase 7 (8, 9) in **each** of the newest 4 **complete** weeks,
however many there are, the lowest average of those weeks first. A week is complete when all six days are read and final
(`bottom.is_complete`, the details page's "Incomplete" badge says the same): the week in progress and a week with a day
that was never read are skipped, so the window reaches back past them and its weeks need not follow each other (the info
line names them). Single days at that phase or higher do not matter, but one complete week averaging it takes a member off
the list; a week the member was not there for is skipped, and a member who joined after the window has no counted day and is not
judged. The days, average and week columns are those of this window, not the Bottom 10's. The line above the table says
how many of the members are listed. Check the days column (a new member may have only a few) and the R2 flag. Each list has
the "below phase" column of its own phase only.

Every page has the same header (`viewer/base.css`): the title, the links to the overview, the details and the four bottom lists, and the language
selector. On the details page a bar below it has the week selector and the info line (preliminary days, last scan), and a bar
above the table the "My alliance" filter and the colour legend.

Above the table, a panel shows the week's duel (yours blue, the other red; the "My alliance" filter does not change
it), built by `viewer/week-panel.js` like the overview's rows. Left: the calendar week, its dates and "In progress" while a day
is not finished; once the week is over (Sunday's game day has ended, `over` in the week table) a week with a day missing or
not final shows "Incomplete" instead, as nothing more will come. In the table below, a finished week also gets a column for
every weekday without any data (empty cells, "Nov 28 missing" under the weekday in the same red as the badge). In the middle the score: a won day gives points (Monday 1, Saturday 4, the other days 2), only finished days count,
yours first; whoever reaches 7 of the 13 points has won and gets `win.png` beside their tag. Right: the points of the week so
far with each one's share bar, the average and median per member and the members with 0 points (a member's total for the week; your
alliance counts its roster members with 0 points, the other the players the lists show, plus nameless members with 0
points up to its member count: the tracker's, or an older week's `opponent_members`). At the far
right (below the stats on a narrower window) the weekdays underneath each other, one share bar each (a day without data has no
bar; hover a bar for the two point totals), with `win.png` on the side of the winner of a finished day.

**Overview** (`index.html`, the start page; the "Overview" link in the details page's header): one panel per week, newest first: the
calendar week and its dates, the two alliances with the score of the duel (`win.png` beside the winner once it is decided,
"In progress" while a day is not finished, "Incomplete" for a finished week with missing days; the score's two numbers have a fixed width so the win / lose icons line up from week to week), and their total points and average / median per member. A panel opens the
details page (`details.html?week=<week>`) with that week selected. The panel is the same as the details page's (`viewer/week-panel.js`, `week-panel.css`), without the days and the share bar; the numbers come from `viewer/compare.js`.

**Languages**: English, German and Russian. The page starts in the browser's language (the first of its preferred
languages that is supported, else English); a small selector in the top-right corner changes it and the choice is
remembered in the browser. The texts are in `viewer/i18n/en.json`, `de.json` and `ru.json` (English is the source and the
fallback for a missing text); `viewer/i18n.js` holds the language choice and the lookup. Numbers are written the same way
in every language (`20'000`), dates and plural forms (`1 игрок`, `2 игрока`, `5 игроков`) follow the language. The event's name
is translated: German (Allianz-Duell) is the game's own text; Russian (Дуэль альянсов) is not from the game, whose Russian texts
are not extracted, so correct it if the game words it differently.
A new language: its file in `viewer/i18n/`, an entry in `LANGUAGES` (`i18n.js`) and its plural forms in
`tests/test_i18n.py`; the test checks that every file has exactly the keys, placeholders and plural forms it needs, and that
the page uses no text that is not in the files.

**Colours**: the daily points and the Average are coloured by the Duel's 9 daily reward phases (`PHASES` in
`config.py`: 38'000, 145'000, 550'000, 650'000, 1'020'000, 2'280'000, 2'630'000, 3'620'000, 7'190'000). It is a scale, not
bands: **red** at phase 5 (1'020'000) and below, **amber** at phase 7 (2'630'000), **green** at phase 9 (7'190'000) and
above, blended in between (`COLOR_SCALE`; the legend in the header shows it). A cell's tooltip names the phase it
reaches. The Total is not coloured: it is not a day's points. If the game changes a phase's points, change `PHASES`.

## Publishing

`export.py` (`python export.py [--out DIR] [--hub]`, default `site/`, git-ignored) writes the viewer as a static site: the pages
(`index.html`, `details.html`, `bottom.html`) and their scripts, `api/weeks.json`, one `api/week/<week>.json` table per week and
`api/bottom.json`, with the corrections, aliases and member lists applied. It needs nothing but Python (no OpenCV, no OCR). The
page is the same as the local one: it fetches those files with relative URLs, which are also the routes of the local server.

The site is published by the hub (`../hub`, the one site of all web tools), at `/duel/` behind its view password: its build runs
`export.py --hub`, which adds the hub's top bar to the pages. `.github/workflows/deploy.yml` deploys the hub on every push to
`main` that touches `hub/` or this folder, so a new week is online once its data is pushed.

**The tables hold the names of the players of both alliances**, so the hub asks for the view password before it hands out
`/duel/api/`; the pages also carry `noindex`, which is a request to search engines and no protection.

## Tests

`.venv/Scripts/python -m pytest -q`: small inline data, a fake game that scrolls a virtual list, and two real screenshots
(`tests/fixtures`) for the OCR; no game or device needed. The OCR tests skip themselves when the models cannot be loaded.
