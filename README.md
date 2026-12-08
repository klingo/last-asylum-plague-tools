# Last Asylum: Plague - tools

Local helper tools for the [Klingo's Companion](https://github.com/klingo/last-asylum-plague) webapp. They are not part
of the webapp and never deployed with it.

| Folder                    | What it is                                                                                          |
| ------------------------- | --------------------------------------------------------------------------------------------------- |
| `game_asset_extractor/`   | Takes the game's pictures from BlueStacks (ADB) and makes the webapp's images from them.            |
| `mahjong_minigame_helper/`| Reads the Halloween Ball (mahjong) minigame's board and suggests the next move.                      |
| `game_ad_ranking_capture/`| Reads the Alliance Duel's daily ranking from the game (ADB + OCR) into weekly files and shows it.     |
| `unshield_watch/`         | A Cloudflare Worker (Last Asylum Tracker API) that posts to Discord when watched players drop their shield. |
| `squad_ranking/`          | A GitHub Action, started twice a day by a Cloudflare Worker (Last Asylum Tracker API), that snapshots the alliance's squads and publishes a ranking page. |
| `plunder_watch/`          | A Cloudflare Worker and page: a watchlist of plunder targets whose coordinates are refreshed daily, sorted by distance. |
| `caravan_finder/`         | A Cloudflare Worker with two pages: the Pumpkin Caravans (top-tier caravans) nobody has plundered yet on a server (the tracker's map data), soonest first, and the "#127 Visitor Finder": the players from other servers on our own server's map, with alliance hives. |
| `arena_compare/`          | A Cloudflare Worker and page: my arena teams (hero skill and gear levels) and Raven against chosen players, read daily from the tracker website, 30 days of history. |
| `hub/`                    | One site for every web tool (Cloudflare Worker + D1): it takes over from the five below it and `landing/`. See its README. |
| `tracker_api/`            | Our own OpenAPI reference of the Last Asylum Tracker (key API and website routes, every field explained) and a probe that finds drift. |
| `landing/`                | The GitHub Pages site's neutral root page: a card to the Alliance Duel page (`/duel/`), one to the squad ranking (`/squads/`) and one to the Plunder Watch, one to the Pumpkin Caravan & Visitor Finder and one to the Arena Compare. |

Each Python tool has its own `requirements.txt` and `.venv`; see its README (or the top of `main.py`). `unshield_watch/`, `plunder_watch/`, `caravan_finder/` and `arena_compare/` are
JavaScript (Node 22+, deployed with `npx wrangler`): see their READMEs. `squad_ranking/` is JavaScript too (Node 22+, no
dependencies) and runs in GitHub Actions: see its README. `tracker_api/` is not a tool but the reference of the tracker's API (an OpenAPI file and a
probe, Node 22+, no dependencies): see its README.

## Layout

The Game Asset Extractor reads and writes the webapp's pictures (`webapp/public/assets`), so the webapp's repository must be
checked out **next to this one**, as `last-asylum-pack-solver`:

```
Projects/
  last-asylum-pack-solver/    the webapp  (github.com/klingo/last-asylum-plague)
  last-asylum-plague-tools/   this repository
```

Another place: set the environment variable `LAST_ASYLUM_WEBAPP` to the webapp's folder. Its `mapping.json` (which game
picture each webapp image is made from) is committed here; the images it writes are committed in the webapp's repository.
