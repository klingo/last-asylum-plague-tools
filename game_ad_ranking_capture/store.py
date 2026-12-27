"""The weekly files: `data/<year>-W<week>.json`, one per calendar week, written so a git diff shows what changed.

A week is `{"week", "start", "meta": {"my_name", "my_tag", "alliances": {tag: name}}, "days": {"mon": {"date",
"captured_at", "final", "complete", "rows": [{"rank", "name", "tag", "points"}]}}}`. A row has only its alliance's tag,
the full names are in `meta.alliances`. A capture adds `"my_server"` and `"opponent_server"`, the two alliances' server
numbers, once per week: from the Duel's Details tab, else from the tracker (`tracker_roster.py`). Files before the tracker's
rosters may have `"opponent_members"`, entered by hand: the other alliance's member count (`aggregate.py` uses it for a week
without a roster). Rows are kept sorted by rank, one per line. The names are corrected before they are written
(`corrections.py`, `capture.apply_files`); `canonicalize` makes every spelling of one tag (the OCR reads `SoIM` as `SolM`
now and then) the one that was read most often.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from datetime import date, datetime
from pathlib import Path

import config as C
from weeks import day_date

ROW_KEYS = ("rank", "name", "tag", "points")
UNREADABLE = "?"  # the name of a card whose name the OCR could not read (a name made of symbols)
CONFUSABLE = str.maketrans({"l": "i", "|": "i", "1": "i", "0": "o"})  # applied to the lower-cased text (I -> i, O -> o)
LOOK_ALIKES = str.maketrans(dict(zip("аеорсхукмтнвіјѕ", "aeopcxykmthbijs")))  # Cyrillic lower case that looks Latin


def spelling_key(text: str) -> str:
    """The text without spaces or case, with look-alike characters (I l | 1, 0 O, Cyrillic letters that look Latin) merged:
    one key is one name. The tracker spells the tag `Pус` with a Latin P where the OCR reads a Cyrillic Р."""
    return re.sub(r"\s+", "", text).lower().translate(LOOK_ALIKES).translate(CONFUSABLE)


def week_path(week: str, directory: Path = C.DATA_DIR) -> Path:
    return directory / f"{week}.json"


def new_week(week: str, monday: date) -> dict:
    return {"week": week, "start": monday.isoformat(), "meta": {}, "days": {}}


def list_weeks(directory: Path = C.DATA_DIR) -> list[str]:
    return sorted(path.stem for path in directory.glob("*-W*.json")) if directory.exists() else []


def load(week: str, directory: Path = C.DATA_DIR) -> dict | None:
    """The week's file, found among the files that exist: `week` is only compared with their names, never made into
    a path (the viewer server passes it on from a request)."""
    for path in sorted(directory.glob("*-W*.json")) if directory.exists() else []:
        if path.stem == week:
            return json.loads(path.read_text(encoding="utf-8"))
    return None


def dumps(week: dict) -> str:
    """The file's text: indented, but a row on one line (a day has up to 200 of them)."""
    lines = ["{", f'  "week": {json.dumps(week["week"])},', f'  "start": {json.dumps(week["start"])},']
    lines.append(f'  "meta": {json.dumps(week["meta"], ensure_ascii=False)},')
    lines.append('  "days": {')
    days = [day for day in C.DAYS if day in week["days"]]
    for index, day in enumerate(days):
        entry = week["days"][day]
        lines.append(f'    "{day}": {{')
        for key in ("date", "captured_at", "final", "complete"):
            lines.append(f'      "{key}": {json.dumps(entry[key])},')
        lines.append('      "rows": [')
        rows = sorted(entry["rows"], key=lambda row: row["rank"])
        for number, row in enumerate(rows):
            text = json.dumps({key: row[key] for key in ROW_KEYS}, ensure_ascii=False)
            lines.append(f"        {text}{',' if number < len(rows) - 1 else ''}")
        lines.append("      ]")
        lines.append("    }" + ("," if index < len(days) - 1 else ""))
    lines += ["  }", "}"]
    return "\n".join(lines) + "\n"


def save(week: dict, directory: Path = C.DATA_DIR) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    path = week_path(week["week"], directory)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(dumps(week), encoding="utf-8", newline="\n")
    temporary.replace(path)  # a half-written file never replaces the good one
    return path


def canonicalize(
    rows: list[dict], alliances: dict[str, str], known: list[str] = ()
) -> tuple[list[dict], dict[str, str]]:
    """Scanned rows as they are stored, and the week's alliances (tag -> name) with theirs added. Every spelling of a tag
    becomes the most frequent one (`known`, the tags of the stored days, count too); a row's alliance name moves to the
    alliances, the most frequent one per tag. A card whose `[tag]` was not read gets the tag of the alliance whose name
    its text holds."""
    votes: dict[str, Counter] = {}
    for tag in [*alliances, *known, *(row["tag"] for row in rows)]:
        if tag:
            votes.setdefault(spelling_key(tag), Counter())[tag] += 1
    tags = {key: counter.most_common(1)[0][0] for key, counter in votes.items()}
    read: dict[str, Counter] = {}
    for row in rows:
        if row["tag"] and row.get("alliance"):
            read.setdefault(spelling_key(row["tag"]), Counter())[row["alliance"]] += 1
    names = {spelling_key(tag): name for tag, name in alliances.items()}
    names.update({key: counter.most_common(1)[0][0] for key, counter in read.items()})
    result = []
    for row in rows:
        text = spelling_key(row.get("alliance", ""))
        key = spelling_key(row["tag"]) or next((k for k, name in names.items() if spelling_key(name) in text), "")
        result.append({**{k: row[k] for k in ROW_KEYS}, "tag": tags.get(key, "")})
    return result, {tags[key]: name for key, name in names.items()}


def opponent_tag(week: dict) -> str | None:
    """The other alliance's tag: the most frequent one in the rows that is not the own one."""
    mine = spelling_key(week["meta"].get("my_tag", ""))  # it may still be the OCR's spelling of it (SolM)
    tags = Counter(r["tag"] for day in week["days"].values() for r in day["rows"] if spelling_key(r["tag"]) not in (mine, ""))
    return tags.most_common(1)[0][0] if tags else None


def is_final(week: dict, day: str) -> bool:
    return bool(week["days"].get(day, {}).get("final"))


def put_day(
    week: dict, day: str, monday: date, rows: list[dict], captured_at: datetime, final: bool, complete: bool
) -> None:
    """Stores a scanned day, replacing an earlier scan of it (a name the OCR could not read is stored as `?`)."""
    rows = [{**row, "name": row["name"] or UNREADABLE} for row in rows]
    known = [r["tag"] for entry in week["days"].values() for r in entry["rows"]]
    rows, week["meta"]["alliances"] = canonicalize(rows, week["meta"].get("alliances", {}), known)
    week["days"][day] = {
        "date": day_date(monday, day).isoformat(),
        "captured_at": captured_at.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "final": final,
        "complete": complete,
        "rows": sorted(rows, key=lambda row: row["rank"]),
    }
