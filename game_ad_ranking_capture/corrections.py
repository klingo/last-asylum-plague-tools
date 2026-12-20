"""`corrections.json`: what the OCR got wrong, and players who changed their names. Written into the data files.

    {"corrections": {"SolM": "SoIM", "2026-W47/mon/18": "Name"}, "aliases": {"OldName": "NewName"}, "known": ["Leaver"]}

- `corrections`: a misread text is replaced wherever it is a name, an alliance or a tag; `<week>/<day>/<rank>` sets the
  name of that one card (for a name the OCR cannot read at all, stored as `?`; the crop is in `review/<week>/<day>/`).
- `aliases`: a player who renamed. `"OldName": "NewName"` makes every card named OldName, in every week, a card of
  NewName, so the days before and after the rename are one player. A name is matched like the table matches players
  (look-alike characters merged), and renames can be chained (A to B, B to C).

- `known`: names that are right although the alliance's roster does not have them (a player who left, a name the tracker
  spells differently). Every other name that is not in its alliance's roster is flagged (`unlisted`).
- the tracker's rosters (`tracker_roster.py`, `namematch.py`): after all of that, a name is snapped to the exact name its
  alliance has in the game when it is the same name apart from what the OCR cannot see, or nearly the same; a name the
  OCR cut short (`72` for `Марри72`) is completed from the roster (`namematch.NameBook.complete`, per day).

The corrections are applied *before* a name goes into a data file: a scan writes corrected names, and `apply_week`
(`main.py apply`, the window's "Apply corrections") brings the files in line after `corrections.json` or a roster changed,
also for days that are final and never scanned again. The files therefore hold no misspelling that the corrections know.
The table applies them once more when it is built (a no-op on a corrected file), so an edit of this file shows in the
viewer at once, before the files are rewritten.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

import config as C
import tracker_roster
from datetime import date

from namematch import NameBook, fold
from store import spelling_key

MAX_CHAIN = 5  # renames followed one after the other


@dataclass
class Corrections:
    fixes: dict[str, str] = field(default_factory=dict)
    aliases: dict[str, str] = field(default_factory=dict)  # spelling key of the old name -> the name to use
    names: NameBook = field(default_factory=NameBook)  # the exact names of the alliances' players (the tracker)
    known: set[str] = field(default_factory=set)  # spelling keys of the names accepted though not in a roster
    moves: dict = field(default_factory=dict)  # the own alliance's joins and leaves (the tracker): `full_member`
    sizes: dict = field(default_factory=dict)  # (week, tag key) -> the alliance's member count (the tracker)

    def fix(self, text: str) -> str:
        return self.fixes.get(text, text)

    def rename(self, name: str) -> str:
        for _ in range(MAX_CHAIN):
            new = self.aliases.get(spelling_key(name))
            if not new or new == name:
                break
            name = new
        return name

    def person(self, name: str, tag: str) -> str:
        """A player's name as it is meant: renamed, then the exact name the tracker has for it in the alliance `tag`."""
        return self.names.snap(self.rename(name), tag)

    def day(self, rows: list[dict], week: str, day: str) -> list[dict]:
        """A day's rows as they are meant: each `row`, then the names the OCR cut short completed (`namematch`)."""
        return self.names.complete([self.row(row, week, day) for row in rows], self.known)

    def full_member(self, name: str, tag: str, day: date, listed: date | None = None) -> bool:
        """False when the tracker's joins and leaves say the player was not a member for the whole of that game day: before
        the join, after the leave, and on the day of either (a member for a part of the day is given no zero: it is not
        known how much of it they could have played). No event for the player says True (the member list decides), and so
        does a member list that has the player and was read after the leave (`listed`, the day it is valid from): the
        player is back, which the events don't say (no new ones come in, see `tracker_roster`)."""
        events = self.moves.get(spelling_key(tag), {}).get(fold(name))
        if not events:
            return True
        past = [event for event in events if event[0] <= day]
        if past:
            moved, kind = past[-1]
            if kind == "join":
                return moved < day
            return listed is not None and moved < listed <= day
        return events[0][1] != "join"  # the first event still to come: a join says the player was not a member yet

    def unlisted(self, name: str, tag: str) -> bool:
        """A name that is not in its alliance's roster and has not been accepted (`known`): to be checked."""
        return self.names.is_unknown(name, tag) and spelling_key(name) not in self.known

    def row(self, row: dict, week: str, day: str) -> dict:
        """The row as it is meant: OCR fixes on name and tag, a card-specific name, renames, the tracker's name."""
        name = self.fixes.get(f"{week}/{day}/{row['rank']}") or self.fix(row["name"])
        tag = self.fix(row["tag"])
        return {**row, "name": self.person(name, tag), "tag": tag}


def apply_week(week: dict, fixes: Corrections) -> int:
    """Writes the corrections into a week file's rows and meta (in place); returns how many texts changed."""
    changed = 0
    for day, entry in week["days"].items():
        for row, fixed in zip(entry["rows"], fixes.day(entry["rows"], week["week"], day)):
            for key in ("name", "tag"):
                if fixed[key] != row[key]:
                    row[key], changed = fixed[key], changed + 1
    meta = week["meta"]
    tag = fixes.fix(meta.get("my_tag", ""))
    for key, fixed in (
        ("alliances", {fixes.fix(t): fixes.fix(name) for t, name in meta.get("alliances", {}).items()}),
        ("my_tag", tag),
        ("my_name", fixes.person(fixes.fix(meta.get("my_name", "")), tag)),
    ):
        if key in meta and meta[key] != fixed:
            meta[key], changed = fixed, changed + 1
    return changed


def unlisted_cards(week: dict, fixes: Corrections) -> dict[tuple[str, str], list[tuple[str, int, set[str]]]]:
    """The cards of a week file whose name is not in its alliance's roster: (tag, name) -> [(day, rank, the roster
    names the day's other cards have), ...]."""
    found: dict[tuple[str, str], list[tuple[str, int, set[str]]]] = {}
    for day, entry in week["days"].items():
        corrected_rows = fixes.day(entry["rows"], week["week"], day)
        for row, corrected in zip(entry["rows"], corrected_rows):
            if fixes.unlisted(corrected["name"], corrected["tag"]):
                taken = fixes.names.claimed(corrected_rows, corrected["tag"])
                found.setdefault((corrected["tag"], corrected["name"]), []).append((day, row["rank"], taken))
    return found


def load(path: Path | None = None, tracker_directory: Path | None = None) -> Corrections:
    tracker = {
        "names": tracker_roster.load_book(tracker_directory),
        "moves": tracker_roster.load_moves(tracker_directory),
        "sizes": tracker_roster.load_sizes(tracker_directory),
    }
    path = path or C.CORRECTIONS
    if not path.exists():
        return Corrections(**tracker)
    raw = json.loads(path.read_text(encoding="utf-8"))
    aliases = {spelling_key(old): new for old, new in raw.get("aliases", {}).items()}
    known = {spelling_key(name) for name in raw.get("known", [])}
    return Corrections(dict(raw.get("corrections", {})), aliases, known=known, **tracker)
