"""Snapping a name the OCR read to the name the game really has: the alliance's roster from the tracker.

The roster (`tracker_roster.py`) holds each alliance's exact in-game names. A scanned name is compared with the names of
its own alliance (by tag), in three steps, and the first that finds exactly one name wins:

1. the same text: the name is right;
2. the same *key* (`fold`): the OCR cannot see what the key ignores, i.e. case, spaces, decoration (`꧁Kittycats꧂`,
   invisible fillers), accents (`İ` / `i`), Cyrillic letters that look Latin (`Sаurоn` with `а` and `о` from Cyrillic) and the
   characters the font makes alike (`I l | 1`, `O 0`);
3. a name that is nearly the same (`CLOSE`) and clearly closer than any other, for a letter or two the OCR got wrong.

Anything else, a tie included, stays as the OCR read it: a leaver is not in today's roster, and a wrong snap would merge
two players. The result of a name is remembered, as the table asks for every row of every week.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Iterable
from difflib import SequenceMatcher

from store import CONFUSABLE, UNREADABLE, spelling_key

CLOSE = 0.85  # how alike (0 to 1) two keys must be for step 3
MARGIN = 0.08  # how much closer the best name must be than the second best
MIN_KEY = 5  # shorter keys are never matched loosely: one wrong letter is too much of the name
BLANKS = "ᅟᅠㅤﾠ⠀"  # letters and symbols the game shows as empty space (Hangul fillers, braille blank)
LOOK_ALIKES = str.maketrans(dict(zip("аеорсхукмтнвіјѕ", "aeopcxykmthbijs")))  # Cyrillic lower case that looks Latin


def fold(text: str) -> str:
    """The text as the OCR can see it: letters and digits only, without case, accents and look-alike differences."""
    plain = unicodedata.normalize("NFKD", text).casefold().translate(LOOK_ALIKES).translate(CONFUSABLE)
    return "".join(c for c in plain if unicodedata.category(c)[0] in "LN" and c not in BLANKS)


class Names:
    """The names of one alliance, found by their key."""

    def __init__(self, names: Iterable[str]) -> None:
        self.names = set(names)
        self.by_key: dict[str, list[str]] = {}
        for name in sorted(self.names):
            self.by_key.setdefault(fold(name), []).append(name)

    def snap(self, name: str) -> str | None:
        """The roster's name for `name`, or None when there is not exactly one."""
        if name in self.names:
            return name
        key = fold(name)
        if not key:
            return None
        if key in self.by_key:
            return self.by_key[key][0] if len(self.by_key[key]) == 1 else None
        if len(key) < MIN_KEY:
            return None
        scored = sorted(
            ((SequenceMatcher(None, key, other).ratio(), other) for other in self.by_key if len(other) >= MIN_KEY),
            reverse=True,
        )
        if not scored or scored[0][0] < CLOSE or (len(scored) > 1 and scored[0][0] - scored[1][0] < MARGIN):
            return None
        names = self.by_key[scored[0][1]]
        return names[0] if len(names) == 1 else None


class NameBook:
    """The names of every alliance that has a roster, by its tag (look-alike spellings of a tag are one tag)."""

    def __init__(self, rosters: dict[str, Iterable[str]] | None = None) -> None:
        self.alliances = {spelling_key(tag): Names(names) for tag, names in (rosters or {}).items()}
        self.remembered: dict[tuple[str, str], str | None] = {}

    def __eq__(self, other: object) -> bool:
        return isinstance(other, NameBook) and {k: v.names for k, v in self.alliances.items()} == {
            k: v.names for k, v in other.alliances.items()
        }

    def find(self, name: str, tag: str) -> str | None:
        """The roster's name for `name` of the alliance `tag`; None if the alliance has no roster or no single match."""
        if name == UNREADABLE or tag == "":
            return None
        names = self.alliances.get(spelling_key(tag))
        if names is None:
            return None
        key = (spelling_key(tag), name)
        if key not in self.remembered:
            self.remembered[key] = names.snap(name)
        return self.remembered[key]

    def snap(self, name: str, tag: str) -> str:
        return self.find(name, tag) or name
