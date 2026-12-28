"""Plays whole stages against random groups to measure the solver (`python benchmark.py [games]`, or `main.py benchmark`).

The stage is Stage 4 of Joy Multiplied (21 tiles, three locks that open at 50, 100 and 200 points, 350 to win). The
groups that spawn are random, drawn like the ones seen in the first recording (`solver.sample_group`). A game ends when a
group cannot be placed (the board is full) or at the target. Three players are compared on the same spawns: every group
on a random free tile, the solver looking at this turn only, and the solver as the advisor uses it (with its lookahead).
The games run in parallel, one per processor.
"""

from __future__ import annotations

import json
import math
import random
import sys
import time
from datetime import date
from multiprocessing import Pool
from pathlib import Path
from types import SimpleNamespace

import rules as R
import solver as S

RESULT_FILE = Path(__file__).resolve().parent / "benchmark_result.json"  # the last run of the solver (git-ignored)
COLORS = ("blue", "cyan", "red", "yellow", "orange", "green")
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


PLAYERS = {"random": "random placement", "quick": "solver, this turn only", "solver": "solver with lookahead"}


def play(rng: random.Random, player: str = "solver", max_turns: int = 200):
    """(score, turns) of one game of `player` (a key of PLAYERS)."""
    layout, need = hex_layout(STAGE_4, STAGE_4_LOCKS)
    stacks: list[R.Stack] = [() for _ in range(layout.size)]
    score = 0
    for turn in range(max_turns):
        open_layout = R.Layout(layout.xy, layout.neighbors, frozenset(i for i, s in need.items() if s > score))
        groups = [SimpleNamespace(colors=S.sample_group(rng, COLORS), locked=False) for _ in range(3)]
        if player != "random":
            moves = S.plan(open_layout, stacks, groups, CLEAR, lookahead=player == "solver").moves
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


def win_interval(wins: int, games: int) -> tuple[float, float]:
    """The 95 % (Wilson) interval of a win rate: how far a number from `games` games can be trusted."""
    p, z = wins / games, 1.96
    centre = (p + z * z / (2 * games)) / (1 + z * z / games)
    half = z * math.sqrt(p * (1 - p) / games + z * z / (4 * games * games)) / (1 + z * z / games)
    return max(0.0, centre - half), min(1.0, centre + half)


def summary() -> str:
    """The last benchmark's win rate of the solver as a sentence (for the launcher), or how to get one."""
    try:
        r = json.loads(RESULT_FILE.read_text(encoding="utf-8"))
        won, games = r["won"], r["games"]
    except (OSError, ValueError, KeyError):
        return "The solver was not tested yet: click Test the solver."
    low, high = win_interval(won, games)
    return (f"Solver on simulated Stage 4 games: {won / games:.0%} won ({won} of {games}, 95 % sure it is {low:.0%} to {high:.0%}), "
            f"tested {r.get('date', '?')}.")


def _play(job: tuple[str, int]) -> tuple[int, int]:
    player, seed = job
    return play(random.Random(seed), player)


def main(games: int = 100, players=tuple(PLAYERS)) -> dict[str, int]:
    """Plays `games` games for each player (the same spawns for all), prints the table; the wins by player."""
    wins = {}
    with Pool() as pool:
        for player in players:
            started = time.monotonic()
            results = pool.map(_play, [(player, seed) for seed in range(1, games + 1)])
            wins[player] = sum(score >= TARGET for score, _ in results)
            low, high = win_interval(wins[player], games)
            print(f"{PLAYERS[player]:24s} won {wins[player]}/{games} = {wins[player] / games:4.0%} (95 %: {low:.0%} to {high:.0%})"
                  f"  mean score {sum(score for score, _ in results) / games:5.1f} of {TARGET}"
                  f"  mean turns {sum(t for _, t in results) / games:4.1f}  ({time.monotonic() - started:.0f} s)", flush=True)
    if "solver" in wins:
        RESULT_FILE.write_text(json.dumps({"won": wins["solver"], "games": games, "date": date.today().isoformat()}), encoding="utf-8")
    return wins


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 100)
