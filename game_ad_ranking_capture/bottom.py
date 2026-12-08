"""The alliance's weak members over the newest weeks, for the viewer's Bottom lists: the Bottom 10, P7 and P9.

The members are the own alliance's players of the newest week in the window (`aggregate.week_table`, so corrections,
renames and the zero days of the member list apply); a player who left or who plays for another alliance is not listed.
The window is the newest `config.BOTTOM_WEEKS` week files, final days only: a preliminary day can still change.
Saturday is final from the moment its game day ends (`aggregate.closed_days`: the game shows no ranking after its reset,
so its last scan is all there will be); points only grow during a day, so such a scan can miss the last minutes of play,
never invent any. `early` says how many days of the window are final only for that reason.
A day counts for a member when they have a value for it (`None`: not a member yet); a 0 filled in for a member missing
from the ranking counts as a day.

Each day is measured against the Duel's phases: a day below `config.MINIMUM_PHASE` is a miss, a day below
`config.TARGET_PHASE` is short of the goal.

`players` is the Bottom 10: a member who reached the target on every day they have is never listed, even when they would
be among the bottom ten. The rest are ordered by the misses, then the days short of the target, then the lowest average,
then the name, and cut at `config.BOTTOM_SIZE`.
`under_minimum` is the Bottom P7 and `under_target` the Bottom P9: every member whose daily average was below that phase
(`config.MINIMUM_PHASE`, `config.TARGET_PHASE`) in every week they have counted days in (single days may reach it), the
lowest average of the window first, not cut: the page says how many of the `members` (those with a counted day) they are.

A member's alliance rank is shown, not used: R2 (the flag for a vacation) ranks like everybody else, and so does R1.
"""

from __future__ import annotations

import statistics
from datetime import datetime
from pathlib import Path

import aggregate
import config as C
import corrections
import roster as roster_file
import store


def under_every_week(rated: list[dict], phase: int) -> list[dict]:
    """The members whose weekly daily average never reached `phase`, the lowest average first."""
    found = [p for p in rated if all(reached < phase for reached in p["week_phase"].values() if reached is not None)]
    return sorted(found, key=lambda p: (p["average"], p["name"].lower()))


def bottom_table(
    directory: Path | None = None,
    fixes: corrections.Corrections | None = None,
    roster: roster_file.Roster | None = None,
    now: datetime | None = None,
) -> dict:
    directory = directory or C.DATA_DIR
    fixes = fixes or corrections.load()
    roster = roster if roster is not None else roster_file.load()
    ids = store.list_weeks(directory)[-C.BOTTOM_WEEKS :]
    tables = [aggregate.week_table(store.load(week, directory), fixes, roster, now) for week in ids]
    result = {
        "weeks": ids,
        "from": tables[0]["start"] if tables else None,
        "to": tables[-1]["start"] if tables else None,
        "days": 0,
        "early": 0,
        "minimum": C.MINIMUM_PHASE,
        "target": C.TARGET_PHASE,
        "phases": list(C.PHASES),
        "my_alliance": tables[-1]["my_alliance"] if tables else "",
        "my_tag": tables[-1]["my_tag"] if tables else "",
        "members": 0,
        "players": [],
        "under_minimum": [],
        "under_target": [],
    }
    if not tables:
        return result
    mine = (result["my_alliance"], result["my_tag"])
    members = {
        store.spelling_key(player["name"]): player
        for player in tables[-1]["players"]
        if (player["alliance"], player["tag"]) == mine and player["name"] != store.UNREADABLE  # nobody to match across days
    }
    counted = {key: {"points": [], "weeks": {}} for key in members}
    for table in tables:
        closed = [day for day in table["days"] if table["final"][day]]
        result["days"] += len(closed)
        result["early"] += len(table["early"])
        for player in table["players"]:
            entry = counted.get(store.spelling_key(player["name"]))
            if entry is None:
                continue
            values = [player["points"][day] for day in closed if player["points"][day] is not None]
            entry["points"] += values
            entry["weeks"][table["week"]] = round(statistics.mean(values)) if values else None
    rated = []
    for key, player in members.items():
        points = counted[key]["points"]
        if not points:
            continue
        average = round(statistics.mean(points))
        averages = counted[key]["weeks"]
        rated.append(
            {
                "name": player["name"],
                "alliance_rank": player["alliance_rank"],
                "on_leave": player["alliance_rank"] == "R2",
                "days": len(points),
                "below_minimum": sum(aggregate.phase(value) < C.MINIMUM_PHASE for value in points),
                "below_target": sum(aggregate.phase(value) < C.TARGET_PHASE for value in points),
                "average": average,
                "heat": aggregate.heat(average),
                "phase": aggregate.phase(average),
                "weeks": {week: averages.get(week) for week in ids},
                "week_heat": {week: aggregate.heat(averages.get(week)) for week in ids},
                "week_phase": {week: aggregate.phase(averages.get(week)) for week in ids},
            }
        )
    short = [p for p in rated if p["below_target"]]
    short.sort(key=lambda p: (-p["below_minimum"], -p["below_target"], p["average"], p["name"].lower()))
    result.update(
        members=len(rated),
        players=short[: C.BOTTOM_SIZE],
        under_minimum=under_every_week(rated, C.MINIMUM_PHASE),
        under_target=under_every_week(rated, C.TARGET_PHASE),
    )
    return result
