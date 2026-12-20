"""A week file -> the table the viewer shows: points per day, total and average per player.

A player is one `spelling_key` of the name (the OCR may read the same name with an `I` one day and an `l` another),
shown with the spelling read most often, after `corrections.py` has fixed the OCR's misreadings and joined a player's
old and new names (a rename). A player who is not in a day's list has no points for that day (`None`, shown
as a dash): such a day is left out of the average, not counted as 0. The alliance is the one of the
player's latest day, its full name from the week's `meta.alliances`.

`final` says which days can no longer change: those stored as final, and Saturday once its week has closed. A week's
ranking can still be read on its Sunday and is gone with the next reset (Monday 02:00 UTC, whatever the clock in Europe
says), so from then on Saturday's last scan is taken as final, whenever it was made (`closed_days`; `early` lists such a
day). `over` says the week has closed: a week that is over but has a day missing or not final is incomplete for good, not
in progress.

The daily points and the average are put on a colour scale from the Duel's daily reward phases
(`config.PHASES`, `config.COLOR_SCALE`): `heat` is 0 (red) at the first anchor's points, 0.5 (amber) at the second's, 1
(green) at the third's and above, blended in between; `phase` is how many of the 9 phases the points reach. The total
has none: it is not a day's points.

A member's alliance rank (R5 .. R1) comes from the member list (the latest day's list that has them); players the
lists do not know, such as those of other alliances, have none.

An alliance member (`roster.py`) who is not in a day's ranking made 0 points that day: the ranking only lists players
with points. Such a member gets 0 for the day, counted in the average (`filled` lists those days);
members of an older roster snapshot are only counted from the day it was valid. Other alliances' players stay as
they are. A player of the own alliance who is in a day's ranking but not in that day's roster joined after the list was
read: from the first such day on (not before: they were no member yet) they count as a member too, so their later
zero days are filled in as well, until the list is read again and has them.
"""

from __future__ import annotations

import statistics
from collections import Counter
from datetime import date, datetime, timedelta

import config as C
import corrections
import roster as roster_file
import weeks
from store import UNREADABLE, opponent_tag, spelling_key


def phase(points: int | None) -> int | None:
    """How many of the daily reward phases the points reach (0 to 9)."""
    return None if points is None else sum(points >= needed for needed in C.PHASES)


def heat(points: int | None) -> float | None:
    """Where the points are on the colour scale: 0 = red, 0.5 = amber, 1 = green (below / above the ends: clamped)."""
    if points is None:
        return None
    anchors = [C.PHASES[number - 1] for _, number in C.COLOR_SCALE]
    if points <= anchors[0]:
        return 0.0
    for index in range(1, len(anchors)):
        if points <= anchors[index]:
            low, high = anchors[index - 1], anchors[index]
            return round((index - 1 + (points - low) / (high - low)) / (len(anchors) - 1), 4)
    return 1.0


def closes(week: dict) -> datetime:
    """When the week's ranking is gone: at the end of its Sunday."""
    return weeks.day_end(date.fromisoformat(week["start"]) + timedelta(days=6))


def closed_days(week: dict, days: list[str], now: datetime) -> tuple[dict[str, bool], list[str]]:
    """(final, early): which days are final, and which of them only by the closing rule. A day is final once a complete
    scan of it started after its game day ended; once the week has closed, nothing can be read any more, so the last
    scan of its last day (Saturday) is taken as final."""
    final = {day: week["days"][day]["final"] for day in days}
    early = []
    last = C.DAYS[-1]
    if last in final and not final[last] and now >= closes(week):
        final[last] = True
        early.append(last)
    return final, early


def week_table(
    week: dict,
    fixes: corrections.Corrections | None = None,
    roster: roster_file.Roster | None = None,
    now: datetime | None = None,
) -> dict:
    fixes = fixes or corrections.load()
    now = now or weeks.now_utc()
    roster = roster if roster is not None else roster_file.load()
    days = [day for day in C.DAYS if day in week["days"] and week["days"][day]["rows"]]
    players: dict[str, dict] = {}
    names = {spelling_key(fixes.fix(t)): fixes.fix(name) for t, name in week["meta"].get("alliances", {}).items()}

    def alliance_name(tag: str) -> str:
        return names.get(spelling_key(tag), tag)
    for day in days:
        for row in fixes.day(week["days"][day]["rows"], week["week"], day):
            # a name the OCR could not read says nothing about who it is: such a card is a player of its own that day
            key = f"?{day}{row['rank']}" if row["name"] == UNREADABLE else spelling_key(row["name"])
            player = players.setdefault(
                key,
                {
                    "spellings": Counter(),
                    "tag": "",
                    "points": dict.fromkeys(days),
                    "filled": [],
                    "rank": "",
                },
            )
            player["spellings"][row["name"]] += 1
            player["tag"] = row["tag"]
            player["points"][day] = row["points"]
    mine = fixes.fix(week["meta"].get("my_tag", ""))
    joined: set[str] = set()  # players of the own alliance seen in a ranking but not in the list that applies
    for day in days:
        today = date.fromisoformat(week["days"][day]["date"])
        snapshot = roster.snapshot_for(today)
        members = snapshot["members"] if snapshot else []
        new, _ = roster_file.unlisted(week["days"][day]["rows"], members, week["week"], day, fixes, mine)
        joined |= {spelling_key(name) for name in new}
        for key in joined:
            if players[key]["points"][day] is None and fixes.full_member(
                players[key]["spellings"].most_common(1)[0][0], mine, today
            ):
                players[key]["points"][day] = 0
                players[key]["filled"].append(day)
        for member in members:
            name = fixes.person(fixes.fix(member["name"]), mine)
            if name == UNREADABLE:
                continue  # a member whose name could not be read cannot be matched with anyone
            player = players.setdefault(
                spelling_key(name),
                {
                    "spellings": Counter({name: 1}),
                    "tag": mine,
                    "points": dict.fromkeys(days),
                    "filled": [],
                    "rank": "",
                },
            )
            player["rank"] = member["rank"]  # the days run in order: the latest list that has the member decides
            listed = date.fromisoformat(snapshot["since"])
            if player["points"][day] is None and fixes.full_member(name, mine, today, listed):
                player["points"][day] = 0
                player["filled"].append(day)
    table = []
    for player in players.values():
        values = [points for points in player["points"].values() if points is not None]
        if not values:
            continue  # on a member list, but on no card and a member on none of the days (`full_member`)
        table.append(
            {
                "name": player["spellings"].most_common(1)[0][0],
                "alliance": alliance_name(player["tag"]),
                "tag": player["tag"],
                "alliance_rank": player["rank"],
                "points": player["points"],
                "total": sum(values),
                "average": round(statistics.mean(values)),
                "days": len(values),
                "filled": player["filled"],
            }
        )
        shown = {**table[-1]["points"], "average": table[-1]["average"]}
        table[-1]["heat"] = {key: heat(value) for key, value in shown.items()}
        table[-1]["phase"] = {key: phase(value) for key, value in shown.items()}
    table.sort(key=lambda entry: (-entry["total"], entry["name"].lower()))
    final, early = closed_days(week, days, now)
    opponent = spelling_key(opponent_tag(week) or "")
    return {
        "week": week["week"],
        "start": week["start"],
        "my_alliance": alliance_name(mine),
        "my_tag": mine,
        # an old week's count entered by hand, else the size of the tracker's roster
        "opponent_members": week["meta"].get("opponent_members") or fixes.sizes.get((week["week"], opponent)),
        "my_server": week["meta"].get("my_server"),
        "opponent_server": week["meta"].get("opponent_server"),
        "days": days,
        "dates": {day: week["days"][day]["date"] for day in days},
        "final": final,
        "early": early,
        "over": now >= closes(week),
        "captured_at": {day: week["days"][day]["captured_at"] for day in days},
        "phases": list(C.PHASES),
        "scale": [{"color": color, "phase": number, "points": C.PHASES[number - 1]} for color, number in C.COLOR_SCALE],
        "players": table,
    }
