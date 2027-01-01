"""One day's whole ranking list: scroll to the top, read a page, swipe, repeat until the list ends.

Pages are merged by rank. Far down the list the game shows no rank numbers ("Not ranked"): a card is then placed by
one the earlier pages read (same name as the OCR read it, and points; failing that, points that only one known card
has), so a swipe must always leave a card of the old page on the new one. The list's end counts as seen only when
every page has been placed: a day whose end could not be verified is not complete, so not final, and is read again.
How far a swipe really moves the list is measured from where the same cards sit on two pages and the next swipe is sized
by it. A swipe that skipped cards (the next page starts after the last known rank + 1) is undone by a swipe back to just
above them, a page that cannot be placed is looked at again from the last page that could (and the swipes get shorter from
then on, so that a known card stays on the next page). A single card the OCR missed within a page leaves a hole in the
ranks: the list is moved so that the card sits elsewhere on the screen and read again, then once more a card the other
way (the first move has no room at the list's top or end); a rank still missing then is warned about. So the list is read without gaps. The end
is reached when two swipes in a row bring no new rank on pages that could be read, or at `MAX_ROWS`; a list that
ends while a skipped page has not been followed by new ranks is not complete (the end was not seen). Rows the OCR was
unsure about (or had to read with the second engine) are returned with a picture of their card, so they can be looked
at. A card whose name might be misread (`needs_copy`: the tracker's roster does not prove it, or without a roster the
OCR's signs doubt it) is opened once, when it is first read, and its exact name copied from the game (`copy_name.py`,
if the scanner has a copier; a failed copy is tried again up to `COPY_TRIES` times); then the list is as it was. Apart from that nothing here taps anything but the list
itself. A Stop ends the scan at its next action (`device.Stopped`), with the rows read so far.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass, field

import numpy as np

import config as C
import rows as R
import symbols
from device import STABLE, Stopped, difference
from store import UNREADABLE

MAX_UP_BATCHES = 20  # from the bottom of a 200 row list, four rows a swipe, is about 50 swipes: 13 batches
READ_TRIES = 3  # times a page without readable ranks is looked at before it is given up
MAX_UNREADABLE = 4  # such pages per day before the scan stops as incomplete
MAX_RECOVERIES = 8  # swipes back per day after a skipped card (the first swipe is a guess, the rest are measured)
COPY_TRIES = 3  # times a card's name is copied from the game before the OCR's reading stays (a screen that is none of the expected ones is no retry: it stops the scan)
MIN_STEP = 1.5  # cards a swipe moves at the least: after a page that could not be placed the swipes get shorter


@dataclass
class Review:
    rank: int
    name: str  # as read
    alliance: str
    flags: list[str]
    crop: np.ndarray


@dataclass
class DayScan:
    rows: list[dict]
    me: dict | None
    complete: bool
    warnings: list[str] = field(default_factory=list)
    review: list[Review] = field(default_factory=list)
    unreadable: list[np.ndarray] = field(default_factory=list)  # whole frames of pages whose ranks could not be read


class Scanner:
    def __init__(
        self,
        device,
        primary,
        secondary,
        progress: Callable[[str], None] = print,
        should_stop: Callable[[], bool] = lambda: False,
        copier=None,
        roster: Callable[[str, str], bool | None] = lambda name, tag: None,
    ):
        self.device, self.primary, self.secondary = device, primary, secondary
        self.progress, self.should_stop = progress, should_stop
        self.copier = copier  # a `NameCopier`: without one the OCR's reading of a name is final
        self.roster = roster  # (name, tag) -> whether the tracker's roster proves the name right; None: it has no roster

    # -- reading
    def read_page(self, frame: np.ndarray) -> R.Page:
        height, width = frame.shape[:2]
        words = self.primary.read(frame, (0, R.LOOKUP[0], 1, R.LOOKUP[1]))
        page = R.parse_page(words, width, height)
        again = lambda region: self.secondary.read(frame, region)  # noqa: E731
        second = ("no name", "no alliance")  # what the second engine (Cyrillic) is asked about, besides a weak reading
        page.rows = [
            R.refine(row, again, width, height)
            if any(flag in row.flags for flag in second) or row.confidence < C.MIN_CONFIDENCE
            else row
            for row in page.rows
        ]
        for row in page.rows:
            if "no name" in row.flags and (squares := symbols.read_squares(frame, row.cy)):
                row.name = squares  # a name made of square symbols: no OCR model sees those as text
                row.flags.remove("no name")
        return page

    def read_numbered(
        self, frame: np.ndarray, found: dict[int, dict], seen_as: dict[int, str] | None = None
    ) -> tuple[R.Page, np.ndarray]:
        """A page whose cards have ranks. A page without readable ranks is read again (the list may still have been
        moving) a couple of times; if it stays so, its rows come back without ranks."""
        for attempt in range(READ_TRIES):
            page = self.read_page(frame)
            if not page.rows or page.rows[0].rank is not None:
                return page, frame
            if R.number_from_overlap(page.rows, found, C.ROW_PITCH * frame.shape[0], seen_as):
                return page, frame
            if attempt < READ_TRIES - 1:
                frame = self.device.settled()
        return page, frame

    def needs_copy(self, row: R.Row) -> bool:
        """Whether the name has any chance of being misread. Where the alliance has a roster, only a name it proves
        (the same text, or the same but for what the OCR cannot see) is trusted, whatever the OCR's confidence; the rest
        is copied. Without a roster the OCR's own signs decide (`Row.name_unsure`)."""
        proven = self.roster(row.name, row.tag)
        return row.name_unsure if proven is None else not proven

    def copy_name(self, row: R.Row, frame: np.ndarray) -> None:
        """A name that might be misread, from the game's own Copy button (the own card is left out: its overlay
        differs, and its name is known). The overlays are closed again, the list stays where it was. On failure the
        OCR's reading stays, and the row goes to the review as before. A copy that fails (a tap that opened nothing, a
        Copy the clipboard did not answer) is tried again up to `COPY_TRIES` times: the overlays are closed and the list
        has not moved, so the same card is simply opened again."""
        for attempt in range(1, COPY_TRIES + 1):
            if self.should_stop():
                break
            name = self.copier.copy(frame, row.cy)
            if name:
                row.accept_name(name)
                self.progress(f"rank {row.rank}: name copied from the game" + (f" (try {attempt})" if attempt > 1 else ""))
                return
            if attempt < COPY_TRIES:
                self.progress(f"rank {row.rank}: the name could not be copied, trying again")
        self.progress(f"rank {row.rank}: the name could not be copied, the OCR's reading stays")

    # -- moving
    def swipe(self, frame: np.ndarray, rows: float, ms: int = C.SWIPE_MS) -> None:
        """Moves the list by about `rows` cards (negative: back towards the top)."""
        height, width = frame.shape[:2]
        start = (C.LIST_BOTTOM - 0.05) * height if rows > 0 else (C.LIST_TOP + 0.05) * height
        self.device.swipe(width / 2, start, width / 2, start - rows * C.ROW_PITCH * height, ms)

    def to_top(self) -> np.ndarray:
        """Fast swipes, several between two looks at the screen: the way up needs no reading, only the top."""
        previous = self.device.settled()
        for _ in range(MAX_UP_BATCHES):
            for _ in range(C.FLING_BATCH):
                self.swipe(previous, -(C.SWIPE_ROWS + 1), C.FLING_MS)
            frame = self.device.settled()
            if difference(previous, frame) < STABLE:
                return frame
            previous = frame
        return previous

    # -- the day
    def scan_day(self, known: list[dict] | None = None) -> DayScan:
        """The day's list. `known` are the rows an earlier, incomplete scan of the same (ended) day stored: the list
        has not changed since, so they are taken as read (their cards are not opened again, and they place the cards
        without a rank number), except the ones whose name could not be read, which are read and copied again. The
        scan still goes down from the top, but only what is new costs more than a look at the page."""
        found: dict[int, dict] = {row["rank"]: dict(row) for row in known or []}
        redo = {rank for rank, row in found.items() if row["name"] in (UNREADABLE, "")}
        seen_as: dict[int, str] = {}  # rank -> the OCR's reading of the name (the stored one may be copied)
        review: dict[int, Review] = {}
        warnings: list[str] = []
        me: dict | None = None
        stalled = recoveries = 0
        # missed rank -> the first move made to read it after all, 0 once both were made (and for the holes of an
        # earlier scan, which are not chased: the scan reads them where it passes them)
        sought: dict[int, int] = {rank: 0 for rank in missing_ranks(found.values())}
        gain = 1.0  # cards the list really moves per card asked for, measured from where the same cards are
        step = C.SWIPE_ROWS  # cards a swipe asks for; shorter after a page that could not be placed
        drift = 0.0  # cards asked for since the last page that could be placed (negative: back towards the top)
        unverified = False  # a page was skipped and no new rank has been read since
        returning = False  # the last swipe went back: its page shows old cards, which says nothing about the end
        asked: float | None = None  # what the last swipe asked for
        previous_at: dict[int, float] = {}  # rank -> y of its card on the previous page
        previous_lowest: int | None = None
        unreadable: list[np.ndarray] = []
        last_frame: np.ndarray | None = None  # the page before, to see that a swipe did not move the list
        complete = False
        try:
            frame = self.to_top()
            while not self.should_stop():
                page, frame = self.read_numbered(frame, found, seen_as)
                height = frame.shape[0]
                if page.me:
                    me = page.me.as_dict()
                if page.rows and page.rows[0].rank is None:
                    # a page that cannot be read says nothing about the list's end: keep its picture, move on
                    unreadable.append(frame)
                    unverified = True
                    warnings.append(f"a page without a readable rank was skipped (after rank {max(found, default=0)})")
                    if len(unreadable) > MAX_UNREADABLE:
                        break  # incomplete: something is wrong with the screen
                    # back to the last page that could be placed (a card read before is on it again), then in shorter steps
                    back = drift if drift > 0 else 2 / gain
                    step = max(step - 1, MIN_STEP)
                    drift -= back
                    self.swipe(frame, -back)
                    returning = True
                    asked = None  # the page after a swipe back says nothing about how far the forward swipe went
                    frame = self.device.settled()
                    continue
                drift = 0.0
                lowest = min((row.rank for row in page.rows), default=None)
                at = {row.rank: row.cy for row in page.rows}
                pitch = C.ROW_PITCH * height
                moved = [(previous_at[rank] - cy) / pitch for rank, cy in at.items() if rank in previous_at]
                if asked and moved and sum(moved) / len(moved) >= 0.5:
                    gain = sum(moved) / len(moved) / asked  # the same cards, a few pixels apart: the swipe's real length
                elif asked and lowest is not None and previous_lowest is not None and lowest > previous_lowest:
                    gain = (lowest - previous_lowest) / asked  # no card in common: only the ranks tell, to a card
                previous_at = at or previous_at
                previous_lowest = lowest if lowest is not None else previous_lowest
                asked = None
                if found and lowest is not None and lowest > max(found) + 1 and recoveries < MAX_RECOVERIES:
                    recoveries += 1  # cards were skipped: back to just above them and read again
                    back = (lowest - max(found) - 1 + 1.5) / gain
                    drift -= back
                    self.swipe(frame, -back)
                    returning = True
                    frame = self.device.settled()
                    continue
                new = 0
                for row in page.rows:
                    if row.rank is None or (row.rank in found and row.rank not in redo):
                        continue
                    redo.discard(row.rank)
                    if self.copier and self.needs_copy(row) and not (me and row.rank == me["rank"]):
                        self.copy_name(row, frame)
                    found[row.rank] = row.as_dict()
                    seen_as[row.rank] = row.seen_as
                    new += 1
                    if row.flags:
                        half = round(C.ROW_PITCH * height / 2)
                        crop = frame[max(round(row.cy) - half, 0) : round(row.cy) + half]
                        review[row.rank] = Review(row.rank, row.name, row.alliance, row.flags, crop.copy())
                self.progress(f"{len(found)} rows, up to rank {max(found, default=0)}")
                unverified = unverified and not (new and not returning)
                # no new rank counts towards the list's end only at its front (the cards of an earlier scan are no
                # news on the way down), or where the screen has not moved at all
                front = not page.rows or max(row.rank for row in page.rows) >= max(found, default=0)
                unmoved = last_frame is not None and last_frame.shape == frame.shape and difference(last_frame, frame) < STABLE
                stalled = 0 if new else stalled + (not returning and (front or unmoved))
                last_frame = frame
                returning = False
                hole = next((rank for rank in missing_ranks(found.values()) if sought.get(rank) != 0), None)
                if hole is not None and lowest is not None:
                    self.progress(f"rank {hole} was not read: looking again")
                    first = sought.get(hole)
                    if first is None:  # to the third card of the screen (a card further, if it is there already)
                        back = sought[hole] = lowest - hole + 2 or 1
                    else:
                        back, sought[hole] = (-1 if first > 0 else 1), 0
                    back = max(min(back, C.SWIPE_ROWS + 1), -C.SWIPE_ROWS - 1) / gain
                    drift -= back
                    self.swipe(frame, -back)
                    returning = True
                    frame = self.device.settled()
                    continue
                if found and max(found) >= C.MAX_ROWS:
                    complete = True
                    break
                if stalled >= 2:
                    complete = not unverified
                    break
                asked = step / gain
                drift += asked
                self.swipe(frame, asked)
                frame = self.device.settled()
        except Stopped:
            pass  # Stop: what has been read stays, the list is not complete
        rows = [found[rank] for rank in sorted(found)]
        if me and me["rank"] not in found and me["rank"] and me["rank"] <= C.MAX_ROWS:
            warnings.append(f"the own row (rank {me['rank']}) was not read in the list")
        warnings += check(rows)
        return DayScan(rows, me, complete, warnings, [review[rank] for rank in sorted(review)], unreadable)


def missing_ranks(rows: Iterable[dict]) -> list[int]:
    """The ranks up to the last one that no row has."""
    ranks = {row["rank"] for row in rows}
    return sorted(set(range(1, max(ranks, default=0) + 1)) - ranks)


def ranks_text(ranks: list[int]) -> str:
    return ", ".join(map(str, ranks[:20])) + (" ..." if len(ranks) > 20 else "")


def check(rows: list[dict]) -> list[str]:
    """Problems a clean list does not have: a missing rank, points that go up further down."""
    warnings = []
    missing = missing_ranks(rows)
    if missing:
        warnings.append(f"missing ranks: {ranks_text(missing)}")
    if rows and rows[0]["rank"] != 1:
        warnings.append(f"the list starts at rank {rows[0]['rank']}")
    for above, below in zip(rows, rows[1:]):
        if below["points"] > above["points"]:
            warnings.append(f"rank {below['rank']} has more points than rank {above['rank']}: a misread number?")
    return warnings
