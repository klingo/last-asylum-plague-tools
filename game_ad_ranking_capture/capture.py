"""The whole capture: read the two servers once a week, open the Duel's Rank screen, check each day, scan what has
data, write the week file.

For every wanted day, in order: a day that is already final in the week file is left alone (`force` reads it again), a
day tab the game does not switch to has no data yet, anything else is scanned. A list that is still changing is
preliminary: today's, and any day not read completely after its game day ended, so it is read again on the next run.
A day becomes final when a complete scan of it *started* after its game day ended (a scan that runs across the reset
is not trusted). The file is written after every day, so a stopped or failed run keeps what it already read. Crops of
the rows the OCR was unsure about go to `review/` and are listed in the report (name as read, reason, card key).
The servers of the two alliances (`#127`) are read from the Duel's Details tab once per week and kept in the week's
`meta`; that is best effort (a screen that cannot be read only costs a message).
The two alliances' rosters are read from the tracker (`tracker_roster.py`), unless the week has them already, as soon as
the first scanned day says who the opponent is and before that day is reported, so no report is made with last week's names.
Names are corrected before they are written (`corrections.json`, renames, the OCR's names snapped to the rosters): a stored
day is corrected with what is known, and when the run ends, with the rosters it has just read, every week file and member
list is corrected again (`apply_files`, also `main.py apply`), so the data files hold no misspelling. A card whose name
the roster settles (also a name it completes) is not in the review; a card whose name the roster did not prove has been
opened during the scan and its name copied from the game (`copy_name.py`), so it is not in the review either; a name that is *not* in its alliance's roster is flagged in the report
(`roster_lines`, and in the list `apply_files` prints), unless `corrections.json` lists it under `known`.
"""

from __future__ import annotations

import shutil
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import cv2

import config as C
import corrections
import roster as roster_file
import store
import tracker_members
import tracker_roster
import weeks
from copy_name import NameCopier
from device import AdbDevice, Stopped
from ocr import Ocr
from members import MemberScan, MemberScanner
from scan import Scanner, missing_ranks, ranks_text
from screens import NavigationError, Navigator, day_tabs, server_numbers


@dataclass
class DayResult:
    day: str
    status: str  # "scanned", "final" (already had it), "no data yet", "empty", "kept" (a worse scan was dropped)
    rows: int = 0
    complete: bool = False
    warnings: list[str] = field(default_factory=list)
    review: list[str] = field(default_factory=list)  # one line per suspect card, see `review_lines`
    missing: list[int] = field(default_factory=list)  # ranks the stored day has no row for

    def line(self) -> str:
        label = C.DAY_LABELS[self.day]
        gap = f", !! MISSING RANKS: {ranks_text(self.missing)}" if self.missing else ""
        if self.status != "scanned":
            return f"{label}: {self.status}{gap}"
        text = f"{label}: {self.rows} rows" + ("" if self.complete else " (list not complete)") + gap
        extra = ([f"{len(self.warnings)} warnings"] if self.warnings else []) + (
            [f"{len(self.review)} to review"] if self.review else []
        )
        return text + (f", {', '.join(extra)}" if extra else "")


def write_review(week: str, day: str, review: list, unreadable: list, directory: Path = C.REVIEW_DIR) -> None:
    """The cards to check (`rank-<n>.png`) and the whole frames of pages that could not be read (`page-<n>.png`)."""
    target = directory / week / day
    shutil.rmtree(target, ignore_errors=True)
    if review or unreadable:
        target.mkdir(parents=True)
    for item in review:
        cv2.imwrite(str(target / f"rank-{item.rank:04d}.png"), item.crop)
    for number, frame in enumerate(unreadable, 1):
        cv2.imwrite(str(target / f"page-{number}.png"), frame)


def quoted(names: list[str]) -> str:
    return ", ".join(f'"{name}"' for name in names)


def roster_lines(week: str, day: str, rows: list[dict], fixes: corrections.Corrections) -> dict[int, str]:
    """rank -> a line for each stored card whose name is not in its alliance's roster: what the roster may mean (not a
    name another card of the day has), and the card key that sets the name in `corrections.json` (or the name goes
    under `known` when it is right)."""
    lines = {}
    corrected = fixes.day(rows, week, day)
    for row in corrected:
        if fixes.unlisted(row["name"], row["tag"]):
            maybe = fixes.names.suggest(row["name"], row["tag"], fixes.names.claimed(corrected, row["tag"]))
            hint = f", maybe {quoted(maybe)}" if maybe else ""
            lines[row["rank"]] = (
                f'rank {row["rank"]}: "{row["name"]}" ({row["tag"]}): not in the tracker\'s roster{hint}'
                f'   [card key "{week}/{day}/{row["rank"]}"]'
            )
    return lines


def report_since(today: date | None = None) -> str:
    """The oldest week the list of unknown names covers (`config.REPORT_WEEKS_BACK`): older ones are settled or given up."""
    return weeks.week_id((today or weeks.game_date(weeks.now_utc())) - timedelta(weeks=C.REPORT_WEEKS_BACK))


def unlisted_report(directory: Path, fixes: corrections.Corrections, since: str) -> list[str]:
    """One line per name of the week files from `since` on that is not in its alliance's roster (see
    `corrections.unlisted_cards`)."""
    found: dict[tuple[str, str], list[str]] = {}
    taken: dict[tuple[str, str], set[str]] = {}  # the roster names every one of the text's days already has
    for name in [week for week in store.list_weeks(directory) if week >= since]:
        for (tag, text), cards in corrections.unlisted_cards(store.load(name, directory), fixes).items():
            found.setdefault((tag, text), []).extend(f"{name} {day}" for day, _, _ in cards)
            for _, _, claimed in cards:
                taken[(tag, text)] = taken.get((tag, text), claimed) & claimed
    lines = []
    for (tag, text), where in sorted(found.items()):
        maybe = fixes.names.suggest(text, tag, taken[(tag, text)])
        hint = f" -> maybe {quoted(maybe)}" if maybe else ""
        lines.append(f'{tag} "{text}": {len(where)} cards ({where[0]}{", ..." if len(where) > 1 else ""}){hint}')
    return lines


def review_lines(review: list, week: str, day: str, fixes: corrections.Corrections, rows: list[dict] = ()) -> list[str]:
    """The suspect cards as text: the name as read, why it is suspect, and the key that sets that card's name in
    `corrections.json`. Cards the corrections already cover are left out: the card itself, that misread name, or a name
    the file already gives as the right one (read correctly, just not confidently); so are the cards of the day's
    stored `rows` whose name the tracker's roster settles (the same name, a close one with no rival, a completed one)."""
    known = {*fixes.fixes.values(), *fixes.aliases.values()}
    settled = {row["rank"] for row in fixes.day(rows, week, day) if fixes.names.has(row["name"], row["tag"])}
    lines = []
    for item in review:
        key = f"{week}/{day}/{item.rank}"
        if key in fixes.fixes or item.name in fixes.fixes or item.name in known:
            continue
        if item.rank in settled:
            continue
        lines.append(
            f'rank {item.rank}: "{item.name or "?"}" ({item.alliance or "no alliance"}): {", ".join(item.flags)}'
            f'   [card key "{key}", crop rank-{item.rank:04d}.png]'
        )
    return lines


def read_servers(
    navigator: Navigator,
    week: dict,
    force: bool,
    progress: Callable[[str], None],
    directory: Path,
) -> None:
    """Reads the servers of the two alliances (own first) into the week's `meta` unless the week has them already
    (`force` reads them again). A week file that exists is saved right away; for a new one the first stored day writes
    them with it, so a week is never a file with no day in it."""
    meta = week["meta"]
    if meta.get("my_server") and meta.get("opponent_server") and not force:
        return
    try:
        frame, words = navigator.open_details()
    except NavigationError as error:
        progress(f"Servers not read: {error}")
        return
    servers = server_numbers(words, frame.shape[1], frame.shape[0])
    if servers is None:
        progress("Servers not read: the two server numbers were not found on the Details tab.")
        return
    meta.update(my_server=servers[0], opponent_server=servers[1])
    progress(f"Servers: #{servers[0]} (own) against #{servers[1]}.")
    if store.week_path(week["week"], directory).exists():
        store.save(week, directory)


def run_capture(
    device: AdbDevice,
    days: tuple[str, ...] = C.DAYS,
    force: bool = False,
    progress: Callable[[str], None] = print,
    should_stop: Callable[[], bool] = lambda: False,
    directory: Path = C.DATA_DIR,
    review_directory: Path = C.REVIEW_DIR,
    roster_directory: Path | None = None,
    primary: Ocr | None = None,
    secondary: Ocr | None = None,
) -> list[DayResult]:
    primary, secondary = primary or Ocr(), secondary or Ocr(cyrillic=True)
    moment = weeks.now_utc()
    today = weeks.game_date(moment)
    monday, week_name = weeks.week_monday(today), weeks.week_id(today)
    week = store.load(week_name, directory) or store.new_week(week_name, monday)
    progress(f"Week {week_name} (game day {today.isoformat()}).")

    navigator = Navigator(device, primary, progress)
    scanner = Scanner(
        device,
        primary,
        secondary,
        progress,
        should_stop,
        NameCopier(device, primary, progress, secondary),
        lambda name, tag: corrections.load().names.sure(name, tag),  # with the rosters as they are now
    )
    rosters_asked = False

    def read_rosters() -> None:  # once, when the own tag is known: the opponent's is the other one in the rows
        nonlocal rosters_asked
        if not rosters_asked and not should_stop() and week["meta"].get("my_tag"):
            rosters_asked = True
            live: dict = {}  # the own alliance as read now: its names and ranks, one request for both
            tracker_roster.refresh(week_name, week, progress, live=live)
            if "own" in live:  # who joined or left: no scan of the game's list
                tracker_members.update(week, live["own"], progress, roster_directory)

    results: list[DayResult] = []
    try:
        read_servers(navigator, week, force, progress, directory)
        frame, words = navigator.open_rank()
        tabs = day_tabs(words, frame.shape[0])
        if len(tabs) < len(C.DAYS):
            raise RuntimeError(f"Only {len(tabs)} of the {len(C.DAYS)} day tabs were found on the Rank screen.")
        daily = [word for word in words if word.text.strip().lower() == "daily"]
        if daily:  # the Weekly tab has no day tabs: make sure the Daily one is showing
            device.tap(daily[0].cx, daily[0].cy)
        for day in days:
            if should_stop():
                break
            if store.is_final(week, day) and not force:
                results.append(DayResult(day, "final", missing=missing_ranks(week["days"][day]["rows"])))
            elif navigator.select_day(day, tabs) is None:
                results.append(DayResult(day, "no data yet"))
            else:
                progress(f"{C.DAY_LABELS[day]}: reading the list ...")
                if earlier_rows(week, day, monday):
                    progress(f"{C.DAY_LABELS[day]}: going on from the earlier scan ({len(week['days'][day]['rows'])} rows known).")
                started = weeks.now_utc()  # a day is final only if the scan began after its game day ended
                results.append(
                    store_day(
                        week,
                        day,
                        monday,
                        scanner.scan_day(earlier_rows(week, day, monday)),
                        week_name,
                        directory,
                        started,
                        review_directory,
                        roster_directory,
                        read_rosters,
                    )
                )
            progress(results[-1].line())
        navigator.go_home()
    except Stopped:
        pass  # Stop: whatever was stored stays; the game is left where it is
    if week["days"]:
        if not should_stop():  # no network after a Stop
            tracker_roster.refresh(week_name, week, progress)  # what the week has already is left alone
        store.save(week, directory)  # with the servers the tracker knows, if the Details tab gave none
    apply_files(progress, directory, roster_directory)  # with the rosters just read
    return results


def members_from_tracker(
    progress: Callable[[str], None] = print, since: date | None = None, opponent: str | None = None
) -> bool:
    """The own alliance's member list from the tracker (no emulator, no OCR): one read of the alliance gives the names
    of the week's roster and the member list. True if the tracker's answer could be used (whether or not it changed
    anything)."""
    live: dict = {}
    tracker_roster.refresh_now(progress, force=True, opponent=opponent, live=live)
    stored = store.list_weeks()
    if "own" not in live or not stored:
        progress("Member list from the tracker not read (see above). `members --scan` reads the game's screen instead.")
        return False
    tracker_members.update(store.load(stored[-1]), live["own"], progress, since=since)
    return True


def earlier_rows(week: dict, day: str, monday: date) -> list[dict] | None:
    """The rows of an earlier scan of the day to go on from: one that was not complete but was made after the game day
    ended (the list is frozen then, so its rows are still right). None for a day not stored, stored complete, or read
    before its end (a list that is still changing)."""
    kept = week["days"].get(day)
    if not kept or kept["complete"] or not kept["rows"]:
        return None
    at = datetime.strptime(kept["captured_at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    return kept["rows"] if weeks.is_final(weeks.day_date(monday, day), at) else None


def apply_files(
    progress: Callable[[str], None] = print, directory: Path = C.DATA_DIR, roster_directory: Path | None = None
) -> int:
    """Writes the corrections (`corrections.json`, renames, the tracker's names) into every week file and member list;
    returns how many texts changed. Safe to repeat: a corrected file stays as it is."""
    fixes = corrections.load()
    changed = 0
    for name in store.list_weeks(directory):
        week = store.load(name, directory)
        count = corrections.apply_week(week, fixes)
        if count:
            store.save(week, directory)
            progress(f"{name}: {count} names corrected.")
            changed += count
    weeks_left = store.list_weeks(directory)
    tag = fixes.fix(store.load(weeks_left[-1], directory)["meta"].get("my_tag", "")) if weeks_left else ""
    members = roster_file.load(roster_directory)
    count = roster_file.apply(members, fixes, tag)
    if count:
        roster_file.save(members, roster_directory)
        progress(f"Member lists: {count} names corrected.")
        changed += count
    if not changed:
        progress("Nothing to correct: the files are as the corrections want them.")
    since = report_since()
    unknown = unlisted_report(directory, fixes, since)
    if unknown:
        progress(f"{len(unknown)} names since {since} are not in their alliance's roster (check each: a card key or a rename in")
        progress('corrections.json, or "known" when the name is right, e.g. a player who left):')
        for line in unknown:
            progress(f"    ? {line}")
    return changed


def store_day(
    week: dict,
    day: str,
    monday,
    scan,
    week_name: str,
    directory: Path,
    started,
    review_directory: Path,
    roster_directory: Path | None = None,
    read_rosters: Callable[[], None] = lambda: None,
) -> DayResult:
    if not scan.rows:
        return DayResult(day, "empty")
    write_review(week_name, day, scan.review, scan.unreadable, review_directory)  # this scan's pictures, stored or not
    kept = week["days"].get(day)
    if kept and kept["complete"] and not scan.complete:
        warnings = ["an incomplete scan did not replace a complete one", *scan.warnings]
        return DayResult(day, "kept", warnings=warnings, missing=missing_ranks(kept["rows"]))
    final = scan.complete and weeks.is_final(weeks.day_date(monday, day), started)
    store.put_day(week, day, monday, scan.rows, started, final, scan.complete)
    fixes = corrections.load()
    corrections.apply_week(week, fixes)  # what is written is corrected: no misspelling goes into the file
    if scan.me:  # the own row as it was stored (corrected, spelled like the rest of the alliance)
        stored = next((r for r in week["days"][day]["rows"] if r["rank"] == scan.me["rank"]), scan.me)
        week["meta"].update(my_name=stored["name"], my_tag=stored["tag"])  # keeps what was added by hand
    read_rosters()
    fixes = corrections.load()  # with this week's rosters, so the day is stored and reported with their names
    corrections.apply_week(week, fixes)
    store.save(week, directory)
    members = roster_file.load(roster_directory).members_on(weeks.day_date(monday, day))
    mine = fixes.fix(week["meta"].get("my_tag", ""))
    hints = roster_file.hints(week["days"][day]["rows"], members, week_name, day, fixes, mine)
    unknown = roster_lines(week_name, day, week["days"][day]["rows"], fixes)
    suspects = [
        line
        for line in review_lines(scan.review, week_name, day, fixes, week["days"][day]["rows"])
        if int(line.split(":", 1)[0].removeprefix("rank ")) not in unknown
    ]
    return DayResult(
        day,
        "scanned",
        len(scan.rows),
        scan.complete,
        [*scan.warnings, *hints],
        [*unknown.values(), *suspects],
        missing_ranks(week["days"][day]["rows"]),
    )


def run_members(
    device: AdbDevice,
    since: date | None = None,
    progress: Callable[[str], None] = print,
    should_stop: Callable[[], bool] = lambda: False,
    roster_directory: Path | None = None,
    primary: Ocr | None = None,
    secondary: Ocr | None = None,
) -> tuple[MemberScan, bool]:
    """Reads the alliance's member list (folded rank groups are opened) and stores it in the week file of `since`, the
    day it is valid from (default: today's game day). Returns the scan, with who joined or left since the list that
    applied before, and whether it was stored: a list that does not add up to the member count the screen shows is not
    stored, a wrong roster would put wrong zeros in the table."""
    primary, secondary = primary or Ocr(), secondary or Ocr(cyrillic=True)
    navigator = Navigator(device, primary, progress)
    try:
        navigator.open_members()
        scan = MemberScanner(device, primary, secondary, progress, should_stop).scan()
        if should_stop():  # Stop: nothing is stored, the game is left where it is
            return scan, False
        navigator.go_home()
    except Stopped:
        return MemberScan([], None, False), False
    tracker_roster.refresh_now(progress, force=True)  # someone joined or left: the tracker's names are read again too
    fixes = corrections.load()
    weeks_stored = store.list_weeks()
    tag = fixes.fix(store.load(weeks_stored[-1])["meta"].get("my_tag", "")) if weeks_stored else ""
    scan.members = roster_file.corrected(scan.members, fixes, tag)  # stored corrected, and compared with the list before
    roster = roster_file.load(roster_directory)
    reliable = scan.complete and scan.total is not None and len(scan.members) == scan.total
    if reliable:
        valid_from = since or weeks.game_date(weeks.now_utc())
        scan.joined, scan.left = roster_file.changes(roster.members_on(valid_from), scan.members)
        if not roster.members_on(valid_from):
            scan.joined = scan.left = []  # the first list: nothing to compare with
        roster.add(valid_from, weeks.now_utc(), scan.members, scan.total)
        roster_file.save(roster, roster_directory)
    apply_files(progress, roster_directory=roster_directory)  # the rosters just read may settle older names too
    return scan, reliable
