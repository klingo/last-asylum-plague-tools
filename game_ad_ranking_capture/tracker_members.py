"""The own alliance's member list from the tracker, instead of a scan of the Alliance Members screen.

The tracker's alliance answer (`getAlliance`, read live) lists every member with `nick_name` and `rank_code` (101 = R1
.. 105 = R5, null for a stub that is no member), which is what `members.py` reads off the screen: who is in the
alliance and their rank. It is the same request that gives the name roster (`tracker_roster.refresh(..., live=...)`, the
own alliance is read on every capture): no request of its own. `update` stores it as a snapshot of `data/members/` (`"source": "tracker"`, valid from today's
game day, like a scan), but only when it says something new: a player joined or left, a rank changed, or there is no list
yet. A list read in the game on the same day is never replaced by it. A list that looks broken (under half of the last
one) is not stored, a wrong roster would put wrong zeros in the table. Best effort, like the rest of the tracker's data: a
failure costs a message. `main.py members` does this (no emulator); the scan of the screen (`members --scan`, slow, OCR)
stays for when the tracker is behind the game.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import date, datetime
from pathlib import Path

import corrections
import roster as roster_file
import store
import weeks

MIN_SHARE = 0.5  # of the last list's size: fewer members than that is a broken answer, not a mass exodus


def members_of(roster: dict) -> list[dict]:
    """`[{"name", "rank"}]` of a roster as `tracker_roster.fetch_roster` reads it: the members with a rank."""
    return [{"name": name, "rank": rank} for name, rank in roster.get("ranks", {}).items()]


def update(
    week: dict,
    roster: dict,
    progress: Callable[[str], None] = print,
    roster_directory: Path | None = None,
    moment: datetime | None = None,
    since: date | None = None,
) -> bool:
    """Stores the own alliance's current member list if it differs from the one that applies today. True if one was
    stored. `roster` is the own alliance as just read (`tracker_roster.refresh(..., live=...)`: the same request that gives
    the names), `week` says which alliance is the own one (its meta: `my_tag`)."""
    tag = week["meta"].get("my_tag") or roster.get("tag", "")
    members = members_of(roster)
    moment = moment or weeks.now_utc()
    today = since or weeks.game_date(moment)  # `since`: the list is valid from an earlier day (a change known to be older)
    fixes = corrections.load()
    members = roster_file.corrected(members, fixes, fixes.fix(tag))
    roster_list = roster_file.load(roster_directory)
    current = roster_list.members_on(today)
    if not members or (current and len(members) < MIN_SHARE * len(current)):
        progress(f"Member list from the tracker looks incomplete ({len(members)} members, the list before has {len(current)}): not stored.")
        return False
    same_day = next((s for s in roster_list.snapshots if s["since"] == today.isoformat()), None)
    if same_day and same_day.get("source") != "tracker":
        progress("Member list: the one read in the game today stays.")
        return False
    joined, left = roster_file.changes(current, members)
    ranks = lambda people: {store.spelling_key(m["name"]): m["rank"] for m in people}  # noqa: E731
    if current and not joined and not left and ranks(current) == ranks(members):
        progress(f"Member list from the tracker: {len(members)} members, no change.")
        return False
    roster_list.add(today, moment, members, len(members), source="tracker")
    roster_file.save(roster_list, roster_directory)
    if current:
        progress(f"Member list from the tracker: {len(members)} members, {len(joined)} joined ({', '.join(joined[:8])}), {len(left)} left ({', '.join(left[:8])}).")
    else:
        progress(f"Member list from the tracker: {len(members)} members (the first list).")
    return True
