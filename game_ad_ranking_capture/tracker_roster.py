"""The two alliances' rosters from the Last Asylum Tracker: the exact in-game names the OCR's names are snapped to.

`data/tracker/<year>-W<week>.json`, one file per calendar week like the other data: `{"week", "alliances": [{"tag",
"name", "server", "id", "fetched_at", "members": [name, ...]}]}`. Only names are kept. A name stays in the file when its
player leaves during the week (the rosters of a week are merged), and `namematch.NameBook` uses the names of every week
of an alliance, so a leaver's older cards still match.

Which alliances: the own one (`my_tag` / `my_server` of the week file's `meta`) and the opponent (the other tag in the
week's rows, `opponent_server`), or the one given by hand (`SERVER:TAG`, or the tracker's alliance id). Their ids come
from the server's alliance board (`/api/servers/catalog/<server>/ranks`, one request); an alliance seen before keeps its id.
Both routes are the website's own, without key and quota (`tracker_api/openapi.json`: `getSiteServerRanks`,
`getSiteAlliance`), so a fetch is two requests per alliance at most. It is best effort: a failure costs a message,
never a scan. Rosters are read once per week (a week that has an alliance is left alone) unless `force`.
"""

from __future__ import annotations

import json
import urllib.request
from collections import Counter
from collections.abc import Callable
from datetime import datetime
from pathlib import Path

import config as C
import store
import weeks
from namematch import NameBook
from store import spelling_key

SITE = "https://lastasylumtracker.com/api"
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
Get = Callable[[str], dict]


def http_get(url: str) -> dict:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=30) as response:  # the tracker wants a normal User-Agent
        return json.loads(response.read().decode("utf-8"))


def week_path(week: str, directory: Path | None = None) -> Path:
    return (directory or C.TRACKER_DIR) / f"{week}.json"


def load_week(week: str, directory: Path | None = None) -> dict:
    path = week_path(week, directory)
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"week": week, "alliances": []}


def dumps(data: dict) -> str:
    """A name on one line, so a diff shows who joined or left."""
    lines = ["{", f'  "week": {json.dumps(data["week"])},', '  "alliances": [']
    for index, alliance in enumerate(data["alliances"]):
        lines.append("    {")
        for key in ("tag", "name", "server", "id", "fetched_at"):
            lines.append(f'      "{key}": {json.dumps(alliance[key], ensure_ascii=False)},')
        lines.append('      "members": [')
        for number, name in enumerate(alliance["members"]):
            lines.append(f"        {json.dumps(name, ensure_ascii=False)}{',' if number < len(alliance['members']) - 1 else ''}")
        lines.append("      ]")
        lines.append("    }" + ("," if index < len(data["alliances"]) - 1 else ""))
    return "\n".join([*lines, "  ]", "}"]) + "\n"


def save_week(data: dict, directory: Path | None = None) -> Path:
    path = week_path(data["week"], directory)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(dumps(data), encoding="utf-8", newline="\n")
    temporary.replace(path)
    return path


def load_book(directory: Path | None = None) -> NameBook:
    """Every stored roster, the names of one alliance (by tag) over all weeks."""
    directory = directory or C.TRACKER_DIR
    names: dict[str, set[str]] = {}
    for path in sorted(directory.glob("*-W*.json")) if directory.exists() else []:
        for alliance in json.loads(path.read_text(encoding="utf-8"))["alliances"]:
            names.setdefault(alliance["tag"], set()).update(alliance["members"])
    return NameBook(names)


def find_alliance_id(server: int, tag: str, get: Get) -> int | None:
    """The tracker's id of the alliance with this tag on a server: its alliance boards list every alliance with id and tag."""
    boards = get(f"{SITE}/servers/catalog/{server}/ranks")["boards"]
    found = {
        row["id"]
        for board in boards
        if board.get("alliance")
        for row in board["rows"]
        if spelling_key(row.get("abbr") or "") == spelling_key(tag)
    }
    return found.pop() if len(found) == 1 else None


def fetch_roster(alliance_id: int, get: Get) -> dict:
    data = get(f"{SITE}/alliances/{alliance_id}")
    return {
        "tag": data["abbr"],
        "name": data["name"],
        "server": data["sid"],
        "id": data["union_id"],
        "members": sorted({member["nick_name"] for member in data["members"]}, key=str.lower),
    }


def parse_opponent(text: str) -> tuple[int | None, str | None, int | None]:
    """`--opponent` by hand: `SERVER:TAG` -> (server, tag, None); the tracker's alliance id -> (None, None, id)."""
    text = text.strip()
    if text.isdigit():
        return None, None, int(text)
    server, _, tag = text.partition(":")
    if not server.strip().isdigit() or not tag.strip():
        raise ValueError(f'"{text}" is not SERVER:TAG (e.g. 115:3DD) or an alliance id.')
    return int(server), tag.strip(), None


def wanted(week: dict, opponent: str | None = None, with_opponent: bool = True) -> list[tuple[int | None, str | None, int | None]]:
    """(server, tag, id) of the alliances to read: the own one, then the opponent (by hand, or the week's other tag)."""
    meta = week["meta"]
    result = [(meta.get("my_server"), meta.get("my_tag"), None)]
    if opponent:
        result.append(parse_opponent(opponent))
    elif with_opponent:
        mine = spelling_key(meta.get("my_tag") or "")  # the meta may hold the OCR's spelling of it (SolM)
        tags = Counter(r["tag"] for day in week["days"].values() for r in day["rows"] if spelling_key(r["tag"]) != mine)
        result.append((meta.get("opponent_server"), tags.most_common(1)[0][0] if tags else None, None))
    return result


def known_id(server: int, tag: str, directory: Path | None = None) -> int | None:
    """The id an earlier week's file has for this alliance."""
    directory = directory or C.TRACKER_DIR
    for path in sorted(directory.glob("*-W*.json"), reverse=True) if directory.exists() else []:
        for alliance in json.loads(path.read_text(encoding="utf-8"))["alliances"]:
            if alliance["server"] == server and spelling_key(alliance["tag"]) == spelling_key(tag):
                return alliance["id"]
    return None


def in_file(data: dict, server: int | None, tag: str | None) -> dict | None:
    return next(
        (a for a in data["alliances"] if a["server"] == server and spelling_key(a["tag"]) == spelling_key(tag or "")), None
    )


def refresh(
    week_name: str,
    week: dict,
    progress: Callable[[str], None] = print,
    force: bool = False,
    opponent: str | None = None,
    with_opponent: bool = True,
    directory: Path | None = None,
    get: Get | None = None,
) -> bool:
    """Reads the rosters of the week's alliances into `<week_name>.json` (`week` says who they are: its meta and rows).
    An alliance the file has already is left alone unless `force`. True if the file now has every alliance wanted."""
    get = get or http_get  # looked up here, so a test can replace it
    data = load_week(week_name, directory)
    complete = True
    for server, tag, alliance_id in wanted(week, opponent, with_opponent):
        if alliance_id is None and (not server or not tag):
            progress("Tracker roster: an alliance's server or tag is not known yet (it is in the week file after a scan).")
            complete = False
            continue
        have = in_file(data, server, tag)
        if have and not force:
            continue
        try:
            alliance_id = alliance_id or known_id(server, tag, directory) or find_alliance_id(server, tag, get)
            if alliance_id is None:
                progress(f"Tracker roster: {tag} on #{server} is not on the server's board. Give it by hand: --opponent <alliance id>.")
                complete = False
                continue
            roster = fetch_roster(alliance_id, get)
        except (OSError, ValueError, KeyError) as error:  # no network, a changed answer: never stops a scan
            progress(f"Tracker roster of {tag or alliance_id} not read: {error}")
            complete = False
            continue
        have = in_file(data, roster["server"], roster["tag"])
        if have and not force:
            continue  # given by id, and the file has it already
        roster["fetched_at"] = weeks.now_utc().strftime("%Y-%m-%dT%H:%M:%SZ")
        if have:  # the names of the week's earlier reading stay: a player who left is still on the week's cards
            roster["members"] = sorted({*have["members"], *roster["members"]}, key=str.lower)
            data["alliances"].remove(have)
        data["alliances"].append(roster)
        progress(f"Tracker roster: {roster['name']} [{roster['tag']}] #{roster['server']}, {len(roster['members'])} names.")
    data["alliances"].sort(key=lambda a: a["tag"].lower())
    if data["alliances"]:
        save_week(data, directory)
    return complete


def refresh_now(
    progress: Callable[[str], None] = print,
    force: bool = False,
    opponent: str | None = None,
    directory: Path | None = None,
    data_directory: Path | None = None,
    get: Get | None = None,
    moment: datetime | None = None,
) -> bool:
    """Reads the rosters for this game week (the members scan, `main.py tracker`). The opponent is only known from this
    week's file, so a week that has none yet gets the own alliance from the newest week (and the opponent if given)."""
    week_name = weeks.week_id(weeks.game_date(moment or weeks.now_utc()))
    source = store.load(week_name, data_directory or C.DATA_DIR)
    own_only = source is None and not opponent
    if source is None:
        newest = store.list_weeks(data_directory or C.DATA_DIR)
        source = store.load(newest[-1], data_directory or C.DATA_DIR) if newest else None
    if source is None:
        progress("Tracker roster: no week file yet, scan the ranking first.")
        return False
    return refresh(week_name, source, progress, force, opponent, not own_only, directory, get)
