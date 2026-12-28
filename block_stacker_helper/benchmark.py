"""Plays whole stages against random groups to measure the solver (`python benchmark.py [games]`).

The stage is Stage 4 of Joy Multiplied (21 tiles, three locks that open at 50, 100 and 200 points, 350 to win). The
groups that spawn are random, drawn like the ones seen in the first recording: 2 to 6 blocks in 1 to 3 colour
segments, neighbouring segments of different colours. A game ends when a group cannot be placed (the board is full)
or at the target. The solver is compared with putting every group on a random free tile.
"""

from __future__ import annotations

import random
import sys
import time
from types import SimpleNamespace

import rules as R
import solver as S

COLORS = ("blue", "cyan", "red", "yellow", "orange", "green")
SIZES, SIZE_WEIGHTS = (2, 3, 4, 5, 6), (7, 18, 22, 30, 22)
SEGMENTS, SEGMENT_WEIGHTS = (1, 2, 3), (25, 58, 17)
CLEAR = 10
TARGET = 350
STAGE_4 = {0: 4, 1: 4, 2: 5, 3: 4, 4: 4}  # tiles per lattice column
STAGE_4_LOCKS = {(1, 1): 50, (2, 3): 100, (3, 1): 200}  # (column, row) -> the score that opens it


def hex_layout(columns: dict[int, int], locks: dict[tuple[int, int], int] | None = None):
    """(layout, lock thresholds by tile index) of a board of `columns` (lattice column -> tiles in it) on the game's
    lattice (150 px pitch, every other column half a tile lower)."""
    cells = []
    for col, count in sorted(columns.items()):
        for row in range(count):
            cells.append(SimpleNamespace(col=col, row=row, x=240 + 150 * col, y=569 + 75 * (col % 2) + 150 * row,
                                         kind="locked" if (col, row) in (locks or {}) else "empty"))
    layout = R.make_layout(cells)
    need = {i: locks[(c.col, c.row)] for i, c in enumerate(cells) if (c.col, c.row) in (locks or {})}
    return layout, need


def random_group(rng: random.Random) -> tuple[str, ...]:
    n = rng.choices(SIZES, SIZE_WEIGHTS)[0]
    k = min(n, rng.choices(SEGMENTS, SEGMENT_WEIGHTS)[0])
    cuts = sorted(rng.sample(range(1, n), k - 1))
    lengths = [b - a for a, b in zip([0] + cuts, cuts + [n])]
    colors: list[str] = []
    for length in lengths:
        color = rng.choice([c for c in COLORS if not colors or c != colors[-1]])
        colors += [color] * length
    return tuple(colors)


def play(rng: random.Random, use_solver: bool = True, max_turns: int = 200):
    """(score, turns) of one game."""
    layout, need = hex_layout(STAGE_4, STAGE_4_LOCKS)
    stacks: list[R.Stack] = [() for _ in range(layout.size)]
    score = 0
    for turn in range(max_turns):
        open_layout = R.Layout(layout.xy, layout.neighbors, frozenset(i for i, s in need.items() if s > score))
        groups = [SimpleNamespace(colors=random_group(rng), locked=False) for _ in range(3)]
        if use_solver:
            moves = S.plan(open_layout, stacks, groups, CLEAR).moves
            if len(moves) < 3:
                return score, turn
            order = [(groups[m.slot].colors, m.cell) for m in moves]
        else:
            order = None
        for k in range(3):
            if order is not None:
                colors, cell = order[k]
            else:
                free = R.free_cells(open_layout, stacks)
                if not free:
                    return score, turn
                colors, cell = groups[k].colors, rng.choice(free)
            stacks, cleared = R.place(open_layout, stacks, cell, colors, CLEAR)
            score += cleared
            open_layout = R.Layout(layout.xy, layout.neighbors, frozenset(i for i, s in need.items() if s > score))
            if score >= TARGET:
                return score, turn + 1
    return score, max_turns


def main(games: int = 30) -> None:
    for name, use in (("random placement", False), ("solver", True)):
        rng = random.Random(1)
        started = time.monotonic()
        results = [play(rng, use) for _ in range(games)]
        wins = sum(score >= TARGET for score, _ in results)
        mean = sum(score for score, _ in results) / games
        print(f"{name:17s} wins {wins}/{games}  mean score {mean:6.1f}  mean turns {sum(t for _, t in results) / games:5.1f}"
              f"  ({time.monotonic() - started:.0f} s)")


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 30)
