"""One frame of the Rank screen -> its ranking rows.

Every row card shows the rank (a medal picture for 1-3), the player's name above the alliance (`[tag]AllianceName`) and
the day's points on the right. The points are the most reliable text, so a row is anchored on them and the rest is
looked for around them. Only cards that are entirely inside the list are used; a card cut off by the column heads or by
the pinned own row (green, below the list) is read on the next page. The pinned row is returned separately as `me`.
Ranks come from the numbers shown, corrected by the cards' regular spacing (a card the OCR missed does not shift the
ranks below it); the medal rows 1-3 get theirs from the card that follows. Far down the list (about rank 105 on) the
game shows "Not ranked" instead of a number: those cards are placed by a card the earlier pages already read.
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass, field

import config as C
from ocr import Word

POINTS = re.compile(r"^\d{1,3}(?:[,.' ]\d{3})*$")
ALLIANCE = re.compile(r"^\[(.*?)\]\s*(.*)$")
SAFE_NAME = re.compile(r"(?!.*(?:[Il1O0]|rn|vv|cl))[A-Za-z0-9]+")  # a name no OCR reading of it can be doubted
NAME_ABOVE, NAME_BELOW = 0.040, 0.006  # name's centre is this far (of height) above the points', alliance's below
TOLERANCE = 0.004  # of height: how far a card may reach out of the list area and still count as inside
LOOKUP = (0.2, 0.91)  # the part of the frame (of height) the OCR reads: the list and the pinned row


@dataclass
class Row:
    rank: int | None
    name: str
    alliance: str
    tag: str
    points: int
    cy: float  # the card's centre line in the frame
    confidence: float
    rank_read: int | None = None  # what the OCR saw, before the spacing corrected it
    flags: list[str] = field(default_factory=list)
    anchor: Word | None = field(default=None, repr=False)  # the points word the row hangs on
    name_score: float = 1.0  # the lowest score of the name's words (0: no name, also for a name read from symbols)
    rest_score: float = 1.0  # the same for the points and the alliance
    read_name: str | None = None  # the OCR's reading, kept when a copied name replaces `name` (`seen_as`)

    @property
    def name_unsure(self) -> bool:
        """The name could be misread, going by the OCR alone: none was read (or it was made out of square symbols, the
        game's stand-in for any character its font lacks), a word of it scored below `NAME_CONFIDENCE`, or it is not
        made of plain letters and digits the OCR cannot confuse (`I l 1 | O 0`, `rn`, `vv`, `cl`; anything else, like
        a Cyrillic look-alike or a decoration, is not even ASCII)."""
        return self.name_score < C.NAME_CONFIDENCE or not SAFE_NAME.fullmatch(self.name)

    def accept_name(self, name: str) -> None:
        """The name as the game itself gives it (its Copy button): nothing is unsure about it any more, and the flags
        that were about the name go (what is still unsure about the points or the alliance stays)."""
        if self.read_name is None:
            self.read_name = self.name
        self.name, self.name_score = name, 1.0
        self.flags = [flag for flag in self.flags if flag != "no name" and not flag.startswith("low confidence")]
        if self.rest_score < C.MIN_CONFIDENCE:
            self.flags.append(f"low confidence {self.rest_score:.2f}")

    @property
    def seen_as(self) -> str:
        """The name as the OCR reads it off the card: what the same card looks like on another page, whatever name
        it was given afterwards (a copied name is exact, the OCR's reading of the card is not)."""
        return self.name if self.read_name is None else self.read_name

    def as_dict(self) -> dict:
        return {"rank": self.rank, "name": self.name, "alliance": self.alliance, "tag": self.tag, "points": self.points}


@dataclass
class Page:
    rows: list[Row]
    me: Row | None


def parse_points(text: str) -> int | None:
    text = text.strip()
    return int(re.sub(r"\D", "", text)) if POINTS.match(text) else None


def join(words: list[Word]) -> str:
    return " ".join(word.text for word in sorted(words, key=lambda word: word.x0)).strip()


def build_row(anchor: Word, points: int, words: list[Word], width: int, height: int) -> Row:
    near_name = [w for w in words if w.cx < C.POINTS_COLUMN[0] * width and w.cx > C.NAME_COLUMN[0] * width]
    name = [w for w in near_name if anchor.cy - NAME_ABOVE * height <= w.cy < anchor.cy - NAME_BELOW * height]
    alliance = [w for w in near_name if anchor.cy + NAME_BELOW * height < w.cy <= anchor.cy + NAME_ABOVE * height]
    rank = [w for w in words if w.cx < C.RANK_COLUMN[1] * width and abs(w.cy - anchor.cy) < 0.02 * height]
    rank_read = int(rank[0].text) if rank and rank[0].text.isdigit() else None
    split = ALLIANCE.match(join(alliance))
    tag, alliance_name = (split.group(1), split.group(2)) if split else ("", join(alliance))
    used = [anchor, *name, *alliance]
    flags = []
    if not name:
        flags.append("no name")
    if not alliance_name:
        flags.append("no alliance")
    confidence = min(word.score for word in used)
    if confidence < C.MIN_CONFIDENCE:
        flags.append(f"low confidence {confidence:.2f}")
    return Row(
        None,
        join(name),
        alliance_name,
        tag,
        points,
        anchor.cy,
        confidence,
        rank_read,
        flags,
        anchor,
        min((word.score for word in name), default=0.0),
        min(word.score for word in [anchor, *alliance]),
    )


def refine(row: Row, read, width: int, height: int) -> Row:
    """A row the first engine could not read well, read again by `read(region)` (the second engine) from its card.

    The better reading of name and alliance wins; the rank and the points stay as they were. An alliance the first
    engine did not read at all (it drops Cyrillic text and sees `[]`) is taken from the second one whatever wins."""
    half = C.ROW_PITCH * height / 2
    region = (C.NAME_COLUMN[0], (row.cy - half) / height, C.NAME_COLUMN[1], (row.cy + half) / height)
    again = build_row(row.anchor, row.points, read(region), width, height)
    kept = row
    if again.name and (not row.name or again.confidence > row.confidence):
        again.rank, again.rank_read = row.rank, row.rank_read
        again.flags += [flag for flag in row.flags if flag.startswith("rank read")]
        kept = again
    if not kept.alliance and again.alliance:
        kept.alliance, kept.tag, kept.rest_score = again.alliance, again.tag, again.rest_score
        kept.flags = [flag for flag in kept.flags if flag != "no alliance"]
    return kept


def parse_page(words: list[Word], width: int, height: int) -> Page:
    """The rows of a frame, top to bottom, with their ranks worked out where the numbers allow."""
    half = C.CARD_HALF * height
    top = C.LIST_TOP * height + half - TOLERANCE * height
    bottom = C.LIST_BOTTOM * height - half + TOLERANCE * height
    rows: list[Row] = []
    me: Row | None = None
    for anchor in words:
        points = parse_points(anchor.text) if anchor.cx > C.POINTS_COLUMN[0] * width else None
        if points is None:
            continue
        row = build_row(anchor, points, words, width, height)
        if anchor.cy > C.LIST_BOTTOM * height:
            me = row
            me.rank = me.rank_read
        elif top <= anchor.cy <= bottom:
            rows.append(row)
    rows.sort(key=lambda row: row.cy)
    assign_ranks(rows, C.ROW_PITCH * height)
    return Page(rows, me)


def assign_ranks(rows: list[Row], pitch: float) -> bool:
    """Ranks from the numbers the OCR read and the cards' spacing. False if no number was read on the page."""
    if not rows:
        return False
    steps = [round((row.cy - rows[0].cy) / pitch) for row in rows]
    votes = Counter(row.rank_read - step for row, step in zip(rows, steps) if row.rank_read is not None)
    if not votes:
        return False
    offset = votes.most_common(1)[0][0]
    for row, step in zip(rows, steps):
        row.rank = offset + step
        if row.rank_read is not None and row.rank_read != row.rank:
            row.flags.append(f"rank read as {row.rank_read}")
    return True


def number_from_overlap(
    rows: list[Row], known: dict[int, dict], pitch: float, seen_as: dict[int, str] | None = None
) -> bool:
    """Ranks for a page without a readable number: an earlier page's row with the same name and points sets them.
    The name compared is what the OCR read (`seen_as`: rank -> `Row.seen_as`, else the stored name): a name copied
    from the game is exact and differs from the OCR's reading of the same card, notably for Hangul and symbols, so
    comparing it would never find the card again (and a list's end, all such cards, stayed unnumbered)."""
    steps = [round((row.cy - rows[0].cy) / pitch) for row in rows]
    seen_as = seen_as or {}
    for row, step in zip(rows, steps):
        for rank, earlier in known.items():
            if seen_as.get(rank, earlier["name"]) == row.seen_as and earlier["points"] == row.points:
                for other, other_step in zip(rows, steps):
                    other.rank = rank + other_step - step
                return True
    return _number_by_points(rows, steps, known)


def _number_by_points(rows: list[Row], steps: list[int], known: dict[int, dict]) -> bool:
    """The fallback when no name matches (a name the OCR reads differently every time, or not at all): a row whose
    points belong to exactly one known card sets the ranks, if every such row agrees on them and no row then lands on
    a known rank with other points. The points are the most reliable text of a card."""
    owners: dict[int, list[int]] = {}
    for rank, earlier in known.items():
        owners.setdefault(earlier["points"], []).append(rank)
    offsets = {
        owners[row.points][0] - step for row, step in zip(rows, steps) if len(owners.get(row.points, ())) == 1
    }
    if len(offsets) != 1:
        return False
    (offset,) = offsets
    if any(offset + step in known and known[offset + step]["points"] != row.points for row, step in zip(rows, steps)):
        return False
    for row, step in zip(rows, steps):
        row.rank = offset + step
    return True
