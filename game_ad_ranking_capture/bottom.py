"""The alliance's weak members over the newest weeks, for the viewer's Bottom lists: the Bottom 10, P7 and P9.

The members are the own alliance's players of the newest week file (`aggregate.week_table`, so corrections, renames and
the zero days of the member list apply); a player who left or who plays for another alliance is not listed.
Only final days count: a preliminary day can still change. Saturday is final from the moment its game day ends
(`aggregate.closed_days`: the game shows no ranking after its reset, so its last scan is all there will be); points only
grow during a day, so such a scan can miss the last minutes of play, never invent any. `early` says how many days of a
window are final only for that reason.
A day counts for a member when they have a value for it (`None`: not a member yet); a 0 filled in for a member missing
from the ranking counts as a day.

Each day is measured against the Duel's phases: a day below `config.MINIMUM_PHASE` is a miss, a day below
`config.TARGET_PHASE` is short of the goal.

`players` is the Bottom 10, over the newest `config.BOTTOM_WEEKS` week files, whatever state they are in: a member who
reached the target on every day they have is never listed, even when they would be among the bottom ten. The rest are
ordered by the misses, then the days short of the target, then the lowest average, then the name, and cut at
`config.BOTTOM_SIZE`.

`full` is the window of the Bottom P7 (`minimum`) and Bottom P9 (`target`): the newest `config.BOTTOM_WEEKS` *complete*
weeks (every day of the Duel read and final, so the week in progress and a week with a day missing do not count and the
window reaches back past them). It lists every member whose daily average was below that phase (`config.MINIMUM_PHASE`,
`config.TARGET_PHASE`) in every one of those weeks they have counted days in (single days may reach it), the lowest
average of the window first, not cut: the page says how many of the `members` (those with a counted day in the window)
they are. A member's numbers (days, average, weeks) are those of the list's window.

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


def is_complete(table: dict) -> bool:
    """Every day of the Duel is read and final (a finished week with a day never read is not, for good)."""
    return all(day in table["days"] and table["final"][day] for day in C.DAYS)


def rate(tables: list[dict], members: dict[str, dict]) -> dict:
    """The members' numbers over these week tables (oldest first), final days only: the weeks, the finished `days`, the
    `early` Saturdays and one row per member with a counted day (`rated`)."""
    ids = [table["week"] for table in tables]
    counted = {key: {"points": [], "weeks": {}} for key in members}
    days = early = 0
    for table in tables:
        closed = [day for day in table["days"] if table["final"][day]]
        days += len(closed)
        early += len(table["early"])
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
    return {"weeks": ids, "days": days, "early": early, "rated": rated}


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
    every = store.list_weeks(directory)
    loaded: dict[str, dict] = {}

    def table_of(week: str) -> dict:
        if week not in loaded:
            loaded[week] = aggregate.week_table(store.load(week, directory), fixes, roster, now)
        return loaded[week]

    ids = every[-C.BOTTOM_WEEKS :]
    tables = [table_of(week) for week in ids]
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
        "players": [],
        "full": {"weeks": [], "days": 0, "early": 0, "members": 0, "minimum": [], "target": []},
    }
    if not tables:
        return result
    mine = (result["my_alliance"], result["my_tag"])
    members = {
        store.spelling_key(player["name"]): player
        for player in tables[-1]["players"]
        if (player["alliance"], player["tag"]) == mine and player["name"] != store.UNREADABLE  # nobody to match across days
    }
    recent = rate(tables, members)
    short = [p for p in recent["rated"] if p["below_target"]]
    short.sort(key=lambda p: (-p["below_minimum"], -p["below_target"], p["average"], p["name"].lower()))
    result.update(days=recent["days"], early=recent["early"], players=short[: C.BOTTOM_SIZE])
    complete: list[dict] = []
    for week in reversed(every):
        if len(complete) == C.BOTTOM_WEEKS:
            break
        if is_complete(table_of(week)):
            complete.insert(0, table_of(week))
    full = rate(complete, members)
    result["full"] = {
        "weeks": full["weeks"],
        "days": full["days"],
        "early": full["early"],
        "members": len(full["rated"]),
        "minimum": under_every_week(full["rated"], C.MINIMUM_PHASE),
        "target": under_every_week(full["rated"], C.TARGET_PHASE),
    }
    return result
