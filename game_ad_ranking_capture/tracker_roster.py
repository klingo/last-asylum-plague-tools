"""The two alliances' rosters from the Last Asylum Tracker: the exact in-game names the OCR's names are snapped to.

`data/tracker/<year>-W<week>.json`, one file per calendar week like the other data: `{"week", "alliances": [{"tag",
"name", "server", "id", "fetched_at", "member_count", "members": [name, ...]}]}`. Only names are kept. A name stays in
the file when its player leaves during the week (the rosters of a week are merged; `member_count` is the latest reading's,
which counts the other alliance's members that are in no ranking, `load_sizes`), and `namematch.NameBook` uses the names
of every week of an alliance, so a leaver's older cards still match.

An older file's entry of the own alliance also has `events`, who joined and left it and when (`{at, kind, name}`, the
name as it was then). They were read from the tracker's website, which can't be read any more (the key API has no such
route), so no new ones come in. The stored ones are pooled over all files and kept when a week is read again;
`Corrections.full_member` uses them so that a player who left is not given zero points for the days after, see there.

Which alliances: the own one (`my_tag` / `my_server` of the week file's `meta`) and the opponent (the other tag in the
week's rows, `opponent_server`), or the one given by hand (`SERVER:TAG`, or the tracker's alliance id). The rosters come from the
tracker's key API (`tracker_api/openapi.json`: `getAlliance` for an id an earlier week has, `getAllianceByTag`; the
website's own routes answer a Cloudflare challenge), one request of the key per alliance. Without a server, or when the
tracker has nothing under it, the alliance is looked up by its full name (`meta.alliances`, `getAllianceByName`);
several servers may share a name, so an alliance found that way only counts when it has the tag and the players of the
week's ranking (`find_by_name`, `is_the_one`). The server the tracker gives is written into the week's `meta`. The key is `LAT_API_KEYS` (`api_keys`).
It is best effort: a failure costs a message, never a scan. Rosters are read once per week (a week that has an alliance
is left alone) unless `force`.
"""

from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import date, datetime, timezone
from pathlib import Path

import config as C
import store
import weeks
from namematch import NameBook, fold
from store import opponent_tag, spelling_key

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
        for key in ("tag", "name", "server", "id", "fetched_at", "member_count"):
            if key not in alliance:
                continue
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


def load_sizes(directory: Path | None = None) -> dict[tuple[str, str], int]:
    """(week, tag key) -> the alliance's member count in that week."""
    directory = directory or C.TRACKER_DIR
    return {
        (path.stem, spelling_key(alliance["tag"])): alliance["member_count"]
        for path in (sorted(directory.glob("*-W*.json")) if directory.exists() else [])
        for alliance in json.loads(path.read_text(encoding="utf-8"))["alliances"]
        if "member_count" in alliance
    }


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


def fetch_roster(path: str, get: Get) -> dict:
    """The alliance at `path` (its id, `SERVER/TAG` with the tag case-sensitive, or `name/NAME`), looked up live
    (`fresh`), not from the cache."""
    data = get(f"{API}/alliances/{path}?fresh=1")
    return {
        "tag": data["abbr"],
        "name": data["name"],
        "server": data["sid"],
        "id": data["union_id"],
        "member_count": len(data["members"]),
        "members": sorted({member["nick_name"] for member in data["members"]}, key=str.lower),
        "ranks": ranks_of(data["members"]),
    }


def ranks_of(members: list[dict]) -> dict[str, str]:
    """name -> "R1" .. "R5" of the members that have an alliance rank (`rank_code` 101 .. 105; a stub has none). Not stored
    in the week's file (`dumps` writes names only): `tracker_members.py` makes the member list of it."""
    return {
        member["nick_name"]: f"R{member['rank_code'] - 100}"
        for member in members
        if isinstance(member.get("rank_code"), int) and 101 <= member["rank_code"] <= 105 and member.get("nick_name")
    }


def is_the_one(roster: dict, week: dict, tag: str) -> bool:
    """True if the roster has the tag and at least half of the players the week's ranking shows under it."""
    key = spelling_key(tag)
    ranked = {r["name"] for day in week["days"].values() for r in day["rows"] if spelling_key(r["tag"]) == key}
    book = NameBook({tag: roster["members"]})
    return spelling_key(roster["tag"]) == key and 2 * sum(book.find(name, tag) is not None for name in ranked) >= len(ranked)


def find_by_name(name: str, server: int | None, tag: str, week: dict, get: Get) -> dict:
    """The roster of the alliance called `name` that is the one of the ranking. Where several servers have one of that
    name the tracker answers 409 with them all: those with the tag are read by id (the one on `server` first, then the
    exact spelling of the tag) until one has the week's players."""
    try:
        found = [fetch_roster(f"name/{urllib.parse.quote(name, safe='')}", get)]
    except urllib.error.HTTPError as error:
        if error.code != 409:
            raise
        matches = json.loads(error.read().decode("utf-8"))["detail"]["matches"]
        tagged = sorted(
            (m for m in matches if spelling_key(m["tag"]) == spelling_key(tag)),
            key=lambda m: (m["server"] != server, m["tag"] != tag),
        )
        found = (fetch_roster(str(m["id"]), get) for m in tagged)  # one by one: the first that fits ends it
    for roster in found:
        if is_the_one(roster, week, tag):
            return roster
    raise ValueError(f"no alliance the tracker has as {name!r} is the one of the ranking")


def find_roster(alliance_id: int | None, server: int | None, tag: str | None, name: str | None, week: dict, get: Get) -> dict:
    """The roster by id or by server and tag, else (neither given, or nothing there) by the full name."""
    if alliance_id is not None or (server and tag):
        path = str(alliance_id) if alliance_id is not None else f"{server}/{urllib.parse.quote(tag, safe='')}"
        try:
            return fetch_roster(path, get)
        except urllib.error.HTTPError as error:
            if error.code != 404 or not name:
                raise
    return find_by_name(name, server, tag, week, get)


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
        result.append((meta.get("opponent_server"), opponent_tag(week), None))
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
    live: dict | None = None,
) -> bool:
    """Reads the rosters of the week's alliances into `<week_name>.json` (`week` says who they are: its meta and rows) and
    sets their servers in `week`'s meta. An alliance the file has already is left alone unless `force`. True if the file
    now has every alliance wanted. With `live` (a dict) the own alliance is read every time, its names merged into the
    week's (a joiner is on the cards from now on), and the roster as read, with its ranks, put in `live["own"]`: the one
    request gives the name roster and the member list (`tracker_members.py`)."""
    get = get or http_get  # looked up here, so a test can replace it
    data = load_week(week_name, directory)
    meta = week["meta"]
    names = {spelling_key(tag): name for tag, name in meta.get("alliances", {}).items()}
    complete = True
    for index, (server, tag, alliance_id) in enumerate(wanted(week, opponent, with_opponent)):
        if alliance_id is None and tag and (server or index == 0):  # the own tag is enough, an earlier week has its id
            alliance_id = known_id(server, tag, directory)
        name = None if index and opponent else names.get(spelling_key(tag or ""))
        if alliance_id is None and not (server and tag) and not name:
            which = "your own alliance" if index == 0 else f"the opponent {tag or ''}".rstrip()
            progress(f"Tracker roster: neither the server nor the name of {which} is in the week file (a scan reads them).")
            if index:
                progress("By hand: main.py tracker --opponent SERVER:TAG")
            complete = False
            continue
        server_key = ("my_server", "opponent_server")[index]
        kept = in_file(data, server, tag)
        again = force or (live is not None and index == 0)
        if kept and not again:
            meta[server_key] = kept["server"]
            continue
        try:
            roster = find_roster(alliance_id, server, tag, name, week, get)
        except (OSError, ValueError, KeyError) as error:  # no network, a changed answer: never stops a scan
            progress(f"Tracker roster of {tag or alliance_id} not read: {error}")
            if isinstance(error, urllib.error.HTTPError) and error.code == 404:
                progress("The tracker has no such alliance (the tag is case-sensitive). By hand: --opponent <alliance id>.")
            complete = False
            continue
        meta[server_key] = roster["server"]
        if live is not None and index == 0:
            live["own"] = roster
        have = in_file(data, roster["server"], roster["tag"])
        if have and not again:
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
    live: dict | None = None,
) -> bool:
    """Reads the rosters for this game week (the members scan, `main.py tracker`). The opponent is only known from this
    week's file, so a week that has none yet gets the own alliance from the newest week (and the opponent if given).
    This week's file is saved with the servers the tracker gave."""
    week_name = weeks.week_id(weeks.game_date(moment or weeks.now_utc()))
    source = store.load(week_name, data_directory or C.DATA_DIR)
    own_only = source is None and not opponent
    if source is None:
        newest = store.list_weeks(data_directory or C.DATA_DIR)
        source = store.load(newest[-1], data_directory or C.DATA_DIR) if newest else None
    if source is None:
        progress("Tracker roster: no week file yet, scan the ranking first.")
        return False
    before = dict(source["meta"])
    complete = refresh(week_name, source, progress, force, opponent, not own_only, directory, get, live)
    if source["week"] == week_name and source["meta"] != before:  # not the newest week borrowed for a new one
        store.save(source, data_directory or C.DATA_DIR)
    return complete
