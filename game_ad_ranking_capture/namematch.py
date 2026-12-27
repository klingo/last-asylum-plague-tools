"""Snapping a name the OCR read to the name the game really has: the alliance's roster from the tracker.

The roster (`tracker_roster.py`) holds each alliance's exact in-game names. A scanned name is compared with the names of
its own alliance (by tag), in three steps, and the first that finds exactly one name wins:

1. the same text: the name is right;
2. the same *key* (`fold`): the OCR cannot see what the key ignores, i.e. case, spaces, decoration (`꧁Kittycats꧂`,
   invisible fillers), accents (`İ` / `i`), Cyrillic letters that look Latin (`Sаurоn` with `а` and `о` from Cyrillic) and the
   characters the font makes alike (`I l | 1`, `O 0`);
3. a name that is nearly the same (`CLOSE`) and clearly closer than any other, for a letter or two the OCR got wrong.

4. a *dropped* name, decided for a whole day (`NameBook.complete`): the OCR reads Latin letters and digits but loses the
   others, so `Марри72` comes out as `72`. A name that is a part of exactly one roster name which has such characters
   (non-ASCII) and which no other card of that day already has (a player is in a day's list once) is that player;
5. the same for a name the OCR *scrambled* (`иффЛц` for `Лyффи`: the letters in another order, one of them misread): at
   least 80 % of its letters are the roster name's, and no other free roster name comes within 0.2 of that;
6. and for a name of symbols only (`-•-` for `-•Анна•-`): the symbols are, in that order, in exactly one free roster name.
   Both look only at roster names that no card of the day has and that have characters the OCR cannot read.

Anything else, a tie included, stays as the OCR read it: a leaver is not in today's roster, and a wrong snap would merge
two players. Such a name is *flagged* (`NameBook.is_unknown`, with `suggest` for the roster names it may be: the OCR
can drop letters, so `72` may be `Марри72`; a roster name another card of that day already has is left out), never guessed. The result of a name is remembered, as the table asks for
every row of every week.
"""

from __future__ import annotations

import unicodedata
from collections import Counter
from collections.abc import Iterable
from difflib import SequenceMatcher

from store import CONFUSABLE, UNREADABLE, spelling_key

CLOSE = 0.85  # how alike (0 to 1) two keys must be for step 3
MARGIN = 0.08  # how much closer the best name must be than the second best
SCRAMBLED = 0.8  # the share of a scrambled name's letters that are the roster name's (step 5), and the lead it needs
SUGGEST = 0.6  # how alike a roster name must be to be suggested for a name that is not in the roster
MIN_KEY = 5  # shorter keys are never matched loosely: one wrong letter is too much of the name
BLANKS = "ᅟᅠㅤﾠ⠀"  # letters and symbols the game shows as empty space (Hangul fillers, braille blank)
LOOK_ALIKES = str.maketrans(dict(zip("аеорсхукмтнвіјѕ", "aeopcxykmthbijs")))  # Cyrillic lower case that looks Latin


def fold(text: str) -> str:
    """The text as the OCR can see it: letters and digits only, without case, accents and look-alike differences."""
    plain = unicodedata.normalize("NFKD", text).casefold().translate(LOOK_ALIKES).translate(CONFUSABLE)
    return "".join(c for c in plain if unicodedata.category(c)[0] in "LN" and c not in BLANKS)


def overlap(a: str, b: str) -> float:
    """The share of the letters two keys have in common, whatever their order."""
    return sum((Counter(a) & Counter(b)).values()) / max(len(a), len(b))


def is_subsequence(small: str, big: str) -> bool:
    letters = iter(big)
    return all(c in letters for c in small)


def meant(name: str, key: str, free: list[tuple[str, str]]) -> list[str]:
    """The free roster names a name the OCR damaged may be (steps 4 to 6): one is a decision, none or several no guess."""
    if len(key) >= 2:
        found = [full for other, full in free if key in other]
        if found or len(key) < 4:
            return found
    if len(key) >= 4:
        scored = sorted(((overlap(key, other), full) for other, full in free), reverse=True)
        if scored and scored[0][0] >= SCRAMBLED and (len(scored) == 1 or scored[0][0] - scored[1][0] >= 1 - SCRAMBLED):
            return [scored[0][1]]
        return []
    if not key and len(name) >= 3:
        return [full for _, full in free if is_subsequence(name, full)]
    return []


class Names:
    """The names of one alliance, found by their key."""

    def __init__(self, names: Iterable[str]) -> None:
        self.names = set(names)
        self.by_key: dict[str, list[str]] = {}
        for name in sorted(self.names):
            self.by_key.setdefault(fold(name), []).append(name)

    def sure(self, name: str) -> bool:
        """Whether the roster proves `name` is read right: it is a roster name, or differs from exactly one only by what
        the OCR cannot see (step 1 and 2 of `snap`; a loose match, a tie or no match prove nothing)."""
        key = fold(name)
        return name in self.names or (bool(key) and len(self.by_key.get(key, ())) == 1)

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


    def suggest(self, name: str, limit: int = 3, taken: Iterable[str] = ()) -> list[str]:
        """The roster names `name` may be: names that contain it or are contained in it (the OCR dropped letters), then
        the loosely similar ones, best first. A name in `taken` is not offered."""
        key = fold(name)
        scored = []
        for other, names in self.by_key.items():
            if not key or not other or names[0] in taken:
                continue
            if len(key) >= 2 and (key in other or other in key):
                scored.append((1 + min(len(key), len(other)) / max(len(key), len(other)), names[0]))
            elif (ratio := SequenceMatcher(None, key, other).ratio()) >= SUGGEST:
                scored.append((ratio, names[0]))
        return [name for _, name in sorted(scored, reverse=True)[:limit]]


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

    def sure(self, name: str, tag: str) -> bool | None:
        """Whether the alliance's roster proves the OCR read `name` right (`Names.sure`); None if it has no roster."""
        names = self.alliances.get(spelling_key(tag)) if tag and name != UNREADABLE else None
        return None if names is None else names.sure(name)

    def has(self, name: str, tag: str) -> bool:
        """True if the alliance has a roster and `name` is one of its names."""
        names = self.alliances.get(spelling_key(tag))
        return names is not None and name in names.names

    def complete(self, rows: list[dict], known: set[str] = frozenset()) -> list[dict]:
        """A day's rows (corrected, with a name and a tag) with the names the OCR cut short filled in (step 4 above).
        A name in `known` is accepted as it is; two cards that want the same player get neither."""
        result = list(rows)
        by_tag: dict[str, list[int]] = {}
        for index, row in enumerate(rows):
            by_tag.setdefault(spelling_key(row["tag"]), []).append(index)
        for tag, indexes in by_tag.items():
            names = self.alliances.get(tag)
            if names is None:
                continue
            claimed = self.claimed(rows, tag)
            free = [(fold(name), name) for name in sorted(names.names - claimed) if any(ord(c) > 127 for c in name)]
            wanted = {}
            for index in indexes:
                name = rows[index]["name"]
                key = fold(name)
                if name in names.names or name == UNREADABLE or spelling_key(name) in known:
                    continue
                hits = meant(name, key, free)
                if len(hits) == 1:
                    wanted[index] = hits[0]
            taken = Counter(wanted.values())
            for index, name in wanted.items():
                if taken[name] == 1:
                    result[index] = {**rows[index], "name": name}
        return result

    def is_unknown(self, name: str, tag: str) -> bool:
        """True if the alliance has a roster and `name` is not one of its names (a `?` is the review's business)."""
        names = self.alliances.get(spelling_key(tag))
        return names is not None and name != UNREADABLE and name not in names.names

    def claimed(self, rows: list[dict], tag: str) -> set[str]:
        """The roster names of the alliance `tag` that a card of this day's `rows` has: those players are found."""
        names = self.alliances.get(spelling_key(tag))
        if names is None:
            return set()
        return {row["name"] for row in rows if spelling_key(row["tag"]) == spelling_key(tag) and row["name"] in names.names}

    def suggest(self, name: str, tag: str, taken: Iterable[str] = ()) -> list[str]:
        """The roster names `name` may be, but for the `taken` ones (`claimed`: a player is in a day's list once)."""
        names = self.alliances.get(spelling_key(tag))
        return names.suggest(name, taken=taken) if names else []

    def snap(self, name: str, tag: str) -> str:
        return self.find(name, tag) or name
