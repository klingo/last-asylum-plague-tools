"""The own alliance's member list from the tracker, instead of a scan of the Alliance Members screen.

The tracker's alliance answer (`getAlliance`, read live) lists every member with `nick_name` and `rank_code` (101 = R1
.. 105 = R5, null for a stub that is no member), which is what `members.py` reads off the screen: who is in the
alliance and their rank. `update` stores it as a snapshot of `data/members/` (`"source": "tracker"`, valid from today's
game day, like a scan), but only when it says something new: a player joined or left, a rank changed, or there is no list
yet. A list read in the game on the same day is never replaced by it. A list that looks broken (under half of the last
one) is not stored, a wrong roster would put wrong zeros in the table. Best effort, like the rest of the tracker's data: a
failure costs a message. The scan of the screen (`main.py members`) stays, for when the tracker is behind.
"""

from __future__ import annotations

import urllib.error
import urllib.parse
from collections.abc import Callable
from datetime import date, datetime
from pathlib import Path

import corrections
import roster as roster_file
import store
import tracker_roster
import weeks

MIN_SHARE = 0.5  # of the last list's size: fewer members than that is a broken answer, not a mass exodus


def members_of(data: dict) -> list[dict]:
    """`[{"name", "rank"}]` of an alliance answer: the members with a rank (a stub has none)."""
    return [
        {"name": member["nick_name"], "rank": f"R{member['rank_code'] - 100}"}
        for member in data.get("members", [])
        if isinstance(member.get("rank_code"), int) and 101 <= member["rank_code"] <= 105 and member.get("nick_name")
    ]


def update(
    week: dict,
    progress: Callable[[str], None] = print,
    roster_directory: Path | None = None,
    tracker_directory: Path | None = None,
    get: tracker_roster.Get | None = None,
    moment: datetime | None = None,
) -> bool:
    """Stores the own alliance's current member list if it differs from the one that applies today. True if one was
    stored. `week` says which alliance is the own one (its meta: `my_tag`, `my_server`)."""
    get = get or tracker_roster.http_get
    meta = week["meta"]
    server, tag = meta.get("my_server"), meta.get("my_tag")
    alliance_id = tracker_roster.known_id(server, tag, tracker_directory) if tag else None
    if alliance_id is None and not (server and tag):
        return False
    path = str(alliance_id) if alliance_id is not None else f"{server}/{urllib.parse.quote(tag, safe='')}"
    try:
        members = members_of(get(f"{tracker_roster.API}/alliances/{path}?fresh=1"))
    except (OSError, ValueError, KeyError, urllib.error.URLError) as error:
        progress(f"Member list from the tracker not read: {error}")
        return False
    moment = moment or weeks.now_utc()
    today = weeks.game_date(moment)
    fixes = corrections.load()
    members = roster_file.corrected(members, fixes, fixes.fix(tag))
    roster = roster_file.load(roster_directory)
    current = roster.members_on(today)
    if not members or (current and len(members) < MIN_SHARE * len(current)):
        progress(f"Member list from the tracker looks incomplete ({len(members)} members, the list before has {len(current)}): not stored.")
        return False
    same_day = next((s for s in roster.snapshots if s["since"] == today.isoformat()), None)
    if same_day and same_day.get("source") != "tracker":
        return False  # read in the game today: that one stays
    joined, left = roster_file.changes(current, members)
    ranks = lambda people: {store.spelling_key(m["name"]): m["rank"] for m in people}  # noqa: E731
    if current and not joined and not left and ranks(current) == ranks(members):
        return False
    roster.add(today, moment, members, len(members), source="tracker")
    roster_file.save(roster, roster_directory)
    if current:
        progress(f"Member list from the tracker: {len(members)} members, {len(joined)} joined ({', '.join(joined[:8])}), {len(left)} left ({', '.join(left[:8])}).")
    else:
        progress(f"Member list from the tracker: {len(members)} members (the first list).")
    return True
