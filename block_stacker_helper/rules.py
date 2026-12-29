"""The game's rules as a pure model (no images, no device): what placing a group does to the board.

A stack is a tuple of colours, bottom to top; a board is a list of stacks, one per tile (an empty tile has `()`).
Placing a group on an empty tile starts a resolution that runs until nothing moves any more:

1. Merging: touching stacks with the same top colour gather: the whole run of that colour on top of each moves onto
   one of them (`MERGE_POLICY` says which). The stacks need not touch each other directly, a chain of touching ones
   is enough. What lies under a moved run is the new top, which may merge with other neighbours in turn. Merging
   always finishes completely before anything is cleared.
2. Clearing: a stack whose top run has `clear_size` (10) or more blocks loses the whole run; the points are the
   number of blocks cleared. What is under it is the new top: back to 1.

The direction of a merge was not told by the game's text; `evaluate` (`replay.py`) measures the candidates on the
recorded games and the best one is `MERGE_POLICY`.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache

Stack = tuple[str, ...]

MERGE_POLICY = "pure"  # which tile of a merging group receives the blocks, see `_receiver`


@dataclass(frozen=True)
class Layout:
    """The tiles of a stage: where they are and which touch (a tile touches the one above and below it and the
    four that sit half a tile higher or lower in the columns next to it). `locked` tiles take no group."""

    xy: tuple[tuple[int, int], ...]
    neighbors: tuple[tuple[int, ...], ...]
    locked: frozenset[int] = frozenset()
    edges: tuple[tuple[int, int], ...] = field(init=False, repr=False, compare=False)  # every touching pair once

    def __post_init__(self) -> None:
        object.__setattr__(self, "edges", tuple((i, j) for i, near in enumerate(self.neighbors) for j in near if j > i))

    @property
    def size(self) -> int:
        return len(self.xy)


NEAR = 20  # px: how far a tile's place may be from the lattice's for it to count as that neighbour


def make_layout(cells, pitch_x: float = 148.75, pitch_y: float = 149.75) -> Layout:
    """A `Layout` from vision's cells (anything with `x`, `y` and `kind`)."""
    xy = tuple((c.x, c.y) for c in cells)
    half = pitch_y / 2
    near = []
    for i, (x, y) in enumerate(xy):
        near.append(tuple(
            j for j, (a, b) in enumerate(xy)
            if j != i and ((abs(a - x) < NEAR and abs(abs(b - y) - pitch_y) < NEAR)
                           or (abs(abs(a - x) - pitch_x) < NEAR and abs(abs(b - y) - half) < NEAR))
        ))
    return Layout(xy, tuple(near), frozenset(i for i, c in enumerate(cells) if c.kind == "locked"))


@lru_cache(maxsize=None)  # (the search asks the same stacks over and over)
def top_run(stack: Stack) -> tuple[str | None, int]:
    """(colour, length) of the run of equal blocks on top of a stack; (None, 0) for an empty one."""
    if not stack:
        return None, 0
    color, n = stack[-1], 0
    for c in reversed(stack):
        if c != color:
            break
        n += 1
    return color, n


def _receiver(policy: str, group: list[int], stacks: list[Stack], layout: Layout, fresh: set[int]) -> int:
    """The tile of a group of touching same-top stacks that receives the others' blocks. `fresh` holds the tiles that
    were just placed on or received blocks."""
    if policy == "pure":  # the stack the colour makes up most of, then a fresh one, then the longest run, then the highest
        return min(group, key=lambda i: (-top_run(stacks[i])[1] / len(stacks[i]), i not in fresh, -top_run(stacks[i])[1],
                                         layout.xy[i][1]))
    if policy == "upper":  # the tile highest on the screen
        return min(group, key=lambda i: layout.xy[i][1])
    if policy == "few":  # the stack with the fewest blocks, then the highest tile
        return min(group, key=lambda i: (len(stacks[i]), layout.xy[i][1]))
    if policy == "run":  # the longest top run, then the highest tile
        return min(group, key=lambda i: (-top_run(stacks[i])[1], layout.xy[i][1]))
    if policy == "tall":  # the tallest stack, then the highest tile
        return min(group, key=lambda i: (-len(stacks[i]), layout.xy[i][1]))
    raise ValueError(f"unknown merge policy {policy!r}")


def _merge_group(layout: Layout, stacks: list[Stack]) -> list[int] | None:
    """A set of at least two touching stacks with the same top colour (the first one found), None if there is none."""
    tops = [stack[-1] if stack else None for stack in stacks]
    for i, j in layout.edges:  # (a plain loop: this is the search's hottest line)
        if tops[i] is not None and tops[i] == tops[j]:
            break
    else:
        return None
    for a in range(layout.size):
        color = tops[a]
        if color is None or not any(tops[j] == color for j in layout.neighbors[a]):
            continue
        group, todo = [a], [a]
        while todo:
            i = todo.pop()
            for j in layout.neighbors[i]:
                if j not in group and tops[j] == color:
                    group.append(j)
                    todo.append(j)
        return group
    return None


def resolve(layout: Layout, stacks: list[Stack], fresh: set[int], clear_size: int, policy: str | None = None) -> int:
    """Run merges and clears on `stacks` (changed in place) until the board is still; the blocks cleared."""
    policy = policy or MERGE_POLICY
    cleared = 0
    while True:
        while (group := _merge_group(layout, stacks)) is not None:
            to = _receiver(policy, group, stacks, layout, fresh)
            fresh.add(to)
            for i in group:
                if i != to:
                    n = top_run(stacks[i])[1]
                    stacks[to] = stacks[to] + stacks[i][-n:]
                    stacks[i] = stacks[i][:-n]
        any_clear = False
        for i in [i for i, stack in enumerate(stacks) if len(stack) >= clear_size]:  # (a shorter stack holds no clear)
            n = top_run(stacks[i])[1]
            if n >= clear_size:
                stacks[i] = stacks[i][:-n]
                cleared += n
                any_clear = True
        if not any_clear:
            return cleared


def place(layout: Layout, stacks: list[Stack] | tuple[Stack, ...], cell: int, group: Stack, clear_size: int,
          policy: str | None = None) -> tuple[list[Stack], int]:
    """The board after placing `group` on the empty tile `cell`, and the blocks cleared."""
    if stacks[cell] or cell in layout.locked:
        raise ValueError(f"tile {cell} is not free")
    out = list(stacks)
    out[cell] = tuple(group)
    return out, resolve(layout, out, {cell}, clear_size, policy)


def free_cells(layout: Layout, stacks) -> list[int]:
    return [i for i in range(layout.size) if not stacks[i] and i not in layout.locked]
