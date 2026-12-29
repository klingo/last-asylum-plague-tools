"""Keeps the advisor's picture of the board across screens.

Vision reads a board only partly: the top colour and (roughly) the height of every stack, never the layers under it
(the stack in front hides them). The tray's groups are read exactly. So the advisor remembers what it placed: when a
group leaves the tray it was put on some free tile, and `rules.place` says what that did to the board. Which tile is
found by trying them all: the one whose result fits what the next screen shows is taken. Where the memory and the
screen disagree and nothing explains it, the memory is replaced by what the screen shows (a stack is then taken as
one colour all through, the layers under its top are unknown).

`Tracker.update` is called with every frame; it only changes the board on a screen that shows a board at rest (a
screen in the middle of a merge or a clear is read as a half-merged board). A screen that stays the same for seconds
without ever looking at rest is a misreading, not an animation: the caller then passes `force` and the screen is
taken as it is (`guessed`), so the advisor never waits for a board it cannot read.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from itertools import combinations, permutations

import game_profile as G
import rules as R
import vision as V

MAX_GROUPS = 3  # groups placed between two screens that are searched (the tray holds three)
MAX_MISMATCH = 2  # tiles that may still differ after a placement for it to be believed
MAX_STRAYS = 1  # stacks off the stage's tiles a screen may show without being another stage (a block flying over the board is read as one)


@dataclass
class Step:
    """One placement found by the tracker."""

    group: tuple  # colours of the group
    cell: int  # tile index in the layout
    cleared: int  # blocks cleared by all placements found on that screen
    mismatch: int  # tiles whose (top colour, blocks) differ from what was seen
    seen: int  # tiles that were compared


def unreadable(frame: V.Frame) -> list[V.Cell]:
    """The stacks whose height could not be read."""
    return [c for c in frame.cells if c.kind == "stack" and c.n <= 0]


def touching(frame: V.Frame) -> list[tuple[V.Cell, V.Cell]]:
    """Pairs of touching stacks with the same top colour (they merge: a merge is under way)."""
    layout = R.make_layout(frame.cells)
    tops = [(c.top if c.kind == "stack" else None) for c in frame.cells]
    return [(c, frame.cells[j]) for i, c in enumerate(frame.cells) for j in layout.neighbors[i] if i < j and tops[i] is not None and tops[j] == tops[i]]


def rest_problems(frame: V.Frame) -> list[str]:
    """What keeps the board from looking like one the game is waiting on (empty: it does). Mid-merge and mid-clear screens
    do not: a stack whose height could not be read, or two touching stacks with the same top colour. (A stack of ten or
    more blocks is no sign of a clear: its colours are mixed as often as not, only the top colour and the height are seen.)"""
    return ([f"{c.top} stack at ({c.col},{c.row}) of unreadable height" for c in unreadable(frame)]
            + [f"touching {a.top} stacks at ({a.col},{a.row}) and ({b.col},{b.row})" for a, b in touching(frame)])


def at_rest(frame: V.Frame) -> bool:
    return not rest_problems(frame)


def observed(frame: V.Frame, index: dict[tuple[int, int], int], n: int) -> list[tuple[str | None, int]]:
    """(top colour, blocks) per tile of the layout as the screen shows it; (None, 0) for a tile without a stack."""
    seen: list[tuple[str | None, int]] = [(None, 0)] * n
    for c in frame.cells:
        i = index.get((c.col, c.row))
        if i is not None:
            seen[i] = (c.top, c.n) if c.kind == "stack" else (None, 0)
    return seen


def same_hue(a: str | None, b: str | None) -> bool:
    """The same colour, for a stack of unreadable height: blue and cyan are not told apart there (the face is not measured)."""
    return a == b or {a, b} == {"blue", "cyan"}


def _differs(stack: R.Stack, seen: tuple[str | None, int]) -> bool:
    top, n = seen
    pred = (stack[-1], len(stack)) if stack else (None, 0)
    if n == 0 and top is not None:  # a stack was seen but not how high: compare the colour only
        return not same_hue(pred[0], top)
    return pred[0] != top or abs(pred[1] - n) > 1  # a block count read from the picture may be one off


def mismatch(stacks, seen) -> int:
    return sum(_differs(s, o) for s, o in zip(stacks, seen))


def left_the_tray(before: tuple, after: tuple) -> list[V.Group]:
    """The groups that were in the tray (`before`) and no longer are in `after`. A new set may arrive at the same
    moment, so slots do not tell: the groups are compared as multisets."""
    rest = [g for g in after if g is not None]
    gone = []
    for g in before:
        if g is None or g.locked:
            continue
        if g in rest:
            rest.remove(g)
        else:
            gone.append(g)
    return gone


def _place_all(layout, stacks, order, seen, clear_size, policy):
    """Best way to place the groups of `order` one after the other: (mismatch, [(group, tile)], stacks, cleared).
    Up to two groups try every tile, three are placed greedily (21 * 20 * 19 sequences would be too many)."""
    if len(order) <= 2:
        best = None

        def search(now, left, chosen, cleared):
            nonlocal best
            if not left:
                bad = mismatch(now, seen)
                if best is None or bad < best[0]:
                    best = (bad, chosen, now, cleared)
                return
            for cell in R.free_cells(layout, now):
                after, n = R.place(layout, now, cell, left[0].colors, clear_size, policy)
                search(after, left[1:], chosen + [(left[0], cell)], cleared + n)

        search(stacks, list(order), [], 0)
        return best
    now, chosen, cleared = stacks, [], 0
    for g in order:
        options = []
        for cell in R.free_cells(layout, now):
            after, n = R.place(layout, now, cell, g.colors, clear_size, policy)
            options.append((mismatch(after, seen), cell, after, n))
        if not options:  # no free tile left
            return None
        _, cell, now, n = min(options, key=lambda o: o[0])
        chosen.append((g, cell))
        cleared += n
    return mismatch(now, seen), chosen, now, cleared


def best_placement(layout, stacks, gone, seen, clear_size, policy):
    """(mismatch, [(group, tile)], stacks, cleared) for the placement of some of the groups in `gone` whose result fits
    `seen` best. A group drawn half-way while it slid in also shows up as one that left, so fewer groups win a tie."""
    gone = gone[:MAX_GROUPS]
    best = None
    for r in range(1, len(gone) + 1):
        for subset in combinations(gone, r):
            for order in permutations(subset):
                found = _place_all(layout, stacks, order, seen, clear_size, policy)
                if found is not None and (best is None or found[0] < best[0]):
                    best = found
    return best


class Tracker:
    """The advisor's memory of one stage's board (see the module doc)."""

    def __init__(self, prof: G.Profile, policy: str | None = None, resync: bool = True):
        """`resync` False keeps the memory whatever the screen shows once the stage's first board at rest is taken in (`replay`
        measures the rules that way)."""
        self.prof = prof
        self.policy = policy
        self.resync = resync
        self.steps: list[Step] = []  # every placement found (kept across stages)
        self.reset()

    def reset(self) -> None:
        """Forget the stage (a new one starts: the next frame is read afresh)."""
        self.base: R.Layout | None = None
        self.keys: tuple[tuple[int, int], ...] = ()  # (column, row) of every tile of the layout, by tile index
        self.layout: R.Layout | None = None
        self.index: dict[tuple[int, int], int] = {}
        self.stacks: list[R.Stack] = []
        self.tray: tuple = ()
        self.pending: list[V.Group] = []
        self.rested = False  # has a screen at rest been taken in since the last reset?
        self.guessed = False  # was the last screen taken in by force, though it did not look at rest?

    def _start(self, frame: V.Frame) -> None:
        self.base = R.make_layout(frame.cells)
        self.index = {(c.col, c.row): i for i, c in enumerate(frame.cells)}
        self.keys = tuple((c.col, c.row) for c in frame.cells)
        self.stacks = [() for _ in range(self.base.size)]
        self.tray = frame.tray
        self.pending = []

    def update(self, frame: V.Frame, force: bool = False) -> bool:
        """Take a screen in. True when it showed a board at rest (or `force`: take it in as it is) and `stacks` now
        describe it."""
        known = {(c.col, c.row) for c in frame.cells}
        strays = [c for c in frame.cells if (c.col, c.row) not in self.index]
        if (self.base is None or len(strays) > MAX_STRAYS or any(c.kind != "stack" for c in strays)
                or len(known) < 0.7 * len(self.index)):
            self.reset()  # another board: a new stage (a tile missed by vision now and then is no reason, nor a block in flight)
            self._start(frame)
        # (a tile that is not on this screen, hidden by a stack in front of it, is no place to put a group either)
        locked = frozenset(self.index[(c.col, c.row)] for c in frame.cells if c.kind == "locked") | frozenset(
            i for i, key in enumerate(self.keys) if key not in {(c.col, c.row) for c in frame.cells})
        here = {(c.col, c.row): (c.x, c.y) for c in frame.cells}  # where the tiles are on this screen
        xy = tuple(here.get(key, self.base.xy[i]) for i, key in enumerate(self.keys))
        self.layout = replace(self.base, xy=xy, locked=locked)  # tiles open up as the score rises
        self.pending += left_the_tray(self.tray, frame.tray)
        self.tray = frame.tray
        resting = at_rest(frame)
        # a board whose only fault is a stack of unreadable height is taken in too, when the memory (after the placement)
        # has a stack there with the same top colour: the picture does not give that one up, the board is not moving
        tolerant = not resting and self.rested and not touching(frame)
        if not resting and not tolerant and not force:
            return False
        seen = observed(frame, self.index, self.layout.size)
        found = None
        if self.pending:
            found = best_placement(self.layout, self.stacks, self.pending, seen, self.prof.clear_size, self.policy)
            if found is not None and self.resync and found[0] > MAX_MISMATCH and found[0] >= mismatch(self.stacks, seen):
                found = None  # (no better than leaving the memory as it is)
        if tolerant and not force:
            after = found[2] if found is not None else self.stacks
            for c in unreadable(frame):
                i = self.index.get((c.col, c.row))
                if i is None or not after[i] or not same_hue(after[i][-1], c.top):
                    return False  # (the pending groups stay for the next screen)
            resting = True
        self.guessed = not resting
        if self.pending:
            self.pending = []
            if found is not None:
                bad, chosen, self.stacks, cleared = found
                self.steps += [Step(g.colors, cell, cleared, bad, len(seen)) for g, cell in chosen]
        if self.resync or not self.rested:  # (the first board at rest is the starting position, whatever `resync` says)
            self._resync(seen)
        self.rested = True
        return True

    def _resync(self, seen) -> None:
        """Where the memory disagrees with the screen, the screen wins (as a stack of one colour all through)."""
        for i, (top, n) in enumerate(seen):
            if _differs(self.stacks[i], (top, n)):
                self.stacks[i] = (top,) * max(n, 1) if top is not None else ()
