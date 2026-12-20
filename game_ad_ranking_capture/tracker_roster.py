"""The two alliances' rosters from the Last Asylum Tracker: the exact in-game names the OCR's names are snapped to.

`data/tracker/<year>-W<week>.json`, one file per calendar week like the other data: `{"week", "alliances": [{"tag",
"name", "server", "id", "fetched_at", "members": [name, ...]}]}`. Only names are kept. A name stays in the file when its
player leaves during the week (the rosters of a week are merged), and `namematch.NameBook` uses the names of every week
of an alliance, so a leaver's older cards still match.

An older file's entry of the own alliance also has `events`, who joined and left it and when (`{at, kind, name}`, the
name as it was then). They were read from the tracker's website, which can't be read any more (the key API has no such
route), so no new ones come in. The stored ones are pooled over all files and kept when a week is read again;
`Corrections.full_member` uses them so that a player who left is not given zero points for the days after, see there.

Which alliances: the own one (`my_tag` / `my_server` of the week file's `meta`) and the opponent (the other tag in the
week's rows, `opponent_server`), or the one given by hand (`SERVER:TAG`, or the tracker's alliance id). The rosters come from the
tracker's key API (`tracker_api/openapi.json`: `getAllianceByTag`, and `getAlliance` for an id an earlier week has; the
website's own routes answer a Cloudflare challenge), one request of the key per alliance. The key is `LAT_API_KEYS`
(`api_keys`). It is best effort: a failure costs a message, never a scan. Rosters are read once per week (a week that
has an alliance is left alone) unless `force`.
"""

from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from collections.abc import Callable
from datetime import date, datetime, timezone
from pathlib import Path

import config as C
import store
import weeks
from namematch import NameBook, fold
from store import spelling_key

API = "https://api.lastasylumtracker.com/v1"
USER_AGENT = "last-asylum-ranking-capture/1.0"  # the tracker wants one (a bare client gets a Cloudflare 403)
Get = Callable[[str], dict]


def api_keys() -> list[str]:
    """The tracker keys (one, or several separated by commas): the `LAT_API_KEYS` environment variable, else the line of
    that name in the hub's `.dev.vars` (`config.KEY_FILE`, git-ignored)."""
    text = os.environ.get("LAT_API_KEYS", "")
    if not text and C.KEY_FILE.exists():
        line = re.search(r"^[ \t]*LAT_API_KEYS[ \t]*=(.*)$", C.KEY_FILE.read_text(encoding="utf-8-sig"), re.MULTILINE)
        text = line.group(1).strip().strip("\"'") if line else ""
    return [key.strip() for key in text.split(",") if key.strip()]


def http_get(url: str) -> dict:
    """One GET of the key API. A key the tracker rejects (401) or finds used up (429) gives way to the next one."""
    keys = api_keys()
    if not keys:
        raise OSError(f"no tracker key: set LAT_API_KEYS, or add that line to {C.KEY_FILE}")
    for number, key in enumerate(keys, 1):
        request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
        request.add_unredirected_header("X-API-Key", key)  # never passed on to another address
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            if error.code not in (401, 429) or number == len(keys):
                raise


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
        events = alliance.get("events")
        lines.append("      ]" + ("," if events is not None else ""))
        if events is not None:
            lines.append('      "events": [')
            for number, event in enumerate(events):
                lines.append(f"        {json.dumps(event, ensure_ascii=False)}{',' if number < len(events) - 1 else ''}")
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


def game_day(at: str) -> date:
    return weeks.game_date(datetime.fromisoformat(at.replace("Z", "+00:00")))


def load_moves(directory: Path | None = None) -> dict[str, dict[str, list[tuple[date, str]]]]:
    """Who joined and left, from every file: alliance tag key -> player key (`fold`) -> [(game day, kind), ...] in time order."""
    directory = directory or C.TRACKER_DIR
    seen: dict[str, set[tuple[str, str, str]]] = {}
    for path in sorted(directory.glob("*-W*.json")) if directory.exists() else []:
        for alliance in json.loads(path.read_text(encoding="utf-8"))["alliances"]:
            events = seen.setdefault(spelling_key(alliance["tag"]), set())
            events.update((e["at"], e["kind"], e["name"]) for e in alliance.get("events", []))
    moves: dict[str, dict[str, list[tuple[date, str]]]] = {}
    for tag, events in seen.items():
        for at, kind, name in sorted(events):
            moves.setdefault(tag, {}).setdefault(fold(name), []).append((game_day(at), kind))
    return moves


def fetch_roster(alliance_id: int | None, server: int | None, tag: str | None, get: Get) -> dict:
    """The alliance by its id, else by server and tag (case-sensitive), looked up live (`fresh`), not from the cache."""
    path = str(alliance_id) if alliance_id is not None else f"{server}/{urllib.parse.quote(tag, safe='')}"
    data = get(f"{API}/alliances/{path}?fresh=1")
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


def known_id(server: int | None, tag: str, directory: Path | None = None) -> int | None:
    """The id an earlier week's file has for this alliance (`server` None: by the tag alone)."""
    directory = directory or C.TRACKER_DIR
    for path in sorted(directory.glob("*-W*.json"), reverse=True) if directory.exists() else []:
        for alliance in json.loads(path.read_text(encoding="utf-8"))["alliances"]:
            if server in (None, alliance["server"]) and spelling_key(alliance["tag"]) == spelling_key(tag):
                return alliance["id"]
    return None


def in_file(data: dict, server: int | None, tag: str | None) -> dict | None:
    """The week's entry of this alliance (`server` None: by the tag alone)."""
    return next(
        (a for a in data["alliances"] if server in (None, a["server"]) and spelling_key(a["tag"]) == spelling_key(tag or "")),
        None,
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
    for index, (server, tag, alliance_id) in enumerate(wanted(week, opponent, with_opponent)):
        if alliance_id is None and tag and (server or index == 0):  # the own tag is enough, an earlier week has its id
            alliance_id = known_id(server, tag, directory)
        if alliance_id is None and not (server and tag):
            which = "your own alliance" if index == 0 else f"the opponent {tag or ''}".rstrip()
            progress(f"Tracker roster: the server or tag of {which} is not in the week file (a scan reads it, not on a Sunday).")
            if index:
                progress("By hand: main.py tracker --opponent SERVER:TAG")
            complete = False
            continue
        if in_file(data, server, tag) and not force:
            continue
        try:
            roster = fetch_roster(alliance_id, server, tag, get)
        except (OSError, ValueError, KeyError) as error:  # no network, a changed answer: never stops a scan
            progress(f"Tracker roster of {tag or alliance_id} not read: {error}")
            if isinstance(error, urllib.error.HTTPError) and error.code == 404:
                progress("The tracker has no such alliance (the tag is case-sensitive). By hand: --opponent <alliance id>.")
            complete = False
            continue
        have = in_file(data, roster["server"], roster["tag"])
        if have and not force:
            continue  # given by id, and the file has it already
        roster["fetched_at"] = weeks.now_utc().strftime("%Y-%m-%dT%H:%M:%SZ")
        if have:  # the names of the week's earlier reading stay: a player who left is still on the week's cards
            roster["members"] = sorted({*have["members"], *roster["members"]}, key=str.lower)
            if "events" in have:
                roster["events"] = have["events"]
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
