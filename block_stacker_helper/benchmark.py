"""Plays whole stages against random groups to measure the solver (`python benchmark.py [games]`, or `main.py benchmark`).

The stages are Stages 4 to 7 of Joy Multiplied (`STAGES`: their tiles, locks, colours and target; Stage 5 starts empty
here, the game puts three stacks on it). The groups that spawn are random, drawn like the ones seen in the recordings
(`solver.sample_group`) from the colours of the stage. A game ends when a group cannot be placed (the board is full) or at
the target. Three players are compared on the same spawns: every group on a random free tile, the solver with the
formula of `solver.board_value` (looking one turn ahead), and the solver as the advisor uses it: the learned network
(`value_net.npy`, see `train_value.py`) and the same lookahead. The games run in compiled code (`solver_fast.play_game`),
one game per processor at a time.
"""

from __future__ import annotations

import json
import math
import sys
import time
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import numpy as np

import game_profile as G
import rules as R
import solver as S
import solver_fast as F

RESULT_FILE = Path(__file__).resolve().parent / "benchmark_result.json"  # the last run of the solver (git-ignored)
CLEAR = 10
MAX_TURNS = 200


@dataclass(frozen=True)
class Stage:
    cells: tuple[tuple[int, int], ...]  # (lattice column, row) of every tile (the game's tile grid: every other column half a tile lower)
    locks: dict  # (column, row) -> the score that opens the tile
    colors: int  # colours the groups are made of
    target: int  # score that wins


def _columns(rows_of: dict) -> tuple[tuple[int, int], ...]:
    return tuple((col, row) for col, rows in rows_of.items() for row in rows)


STAGES = {
    "Stage 4": Stage(_columns({0: range(4), 1: range(4), 2: range(5), 3: range(4), 4: range(4)}),
                     {(1, 1): 50, (2, 3): 100, (3, 1): 200}, 6, 350),
    "Stage 5": Stage(_columns({0: range(4), 1: range(4), 2: (0, 1, 3, 4), 3: range(4), 4: range(1, 4)}), {}, 6, 400),
    "Stage 6": Stage(_columns({0: range(4), 1: range(-1, 4), 2: (0, 1, 3, 4), 3: range(5), 4: range(1, 5)}),
                     {(1, 2): 200, (3, 1): 350}, 8, 400),
    "Stage 7": Stage(_columns({0: range(1, 5), 1: range(4), 2: (0, 1, 3, 4), 3: range(4), 4: range(1, 5)}),
                     {(0, 4): 200, (4, 4): 350}, 8, 450),
}
PLAYERS = {"random": "random placement", "formula": "solver with the formula", "solver": "solver as the advisor plays"}


def layout_of(cells, locks: dict | None = None):
    """(layout, lock thresholds by tile index) of tiles at (column, row) on the game's lattice (150 px pitch, every
    other column half a tile lower)."""
    locks = locks or {}
    items = [SimpleNamespace(col=c, row=r, x=240 + 150 * c, y=569 + 75 * (c % 2) + 150 * r, kind="locked" if (c, r) in locks else "empty")
             for c, r in cells]
    need = {i: locks[(c.col, c.row)] for i, c in enumerate(items) if (c.col, c.row) in locks}
    return R.make_layout(items), need


def hex_layout(columns: dict[int, int], locks: dict[tuple[int, int], int] | None = None):
    """`layout_of` for a board of `columns` (lattice column -> tiles in it, from row 0)."""
    return layout_of(_columns({col: range(count) for col, count in columns.items()}), locks)


def win_interval(wins: int, games: int) -> tuple[float, float]:
    """The 95 % (Wilson) interval of a win rate: how far a number from `games` games can be trusted."""
    p, z = wins / games, 1.96
    centre = (p + z * z / (2 * games)) / (1 + z * z / games)
    half = z * math.sqrt(p * (1 - p) / games + z * z / (4 * games * games)) / (1 + z * z / games)
    return max(0.0, centre - half), min(1.0, centre + half)


def stage_arrays(stage: Stage):
    """(nb, ny, need, palette) of a stage for the compiled simulator; `need[i]` is the score that opens tile i (0: open)."""
    layout, need = layout_of(stage.cells, stage.locks)
    nb, ny, _ = F.layout_arrays(layout)
    needs = np.zeros(layout.size, np.int32)
    for i, score in need.items():
        needs[i] = score
    return nb, ny, needs, np.arange(1, stage.colors + 1, dtype=np.int8)


def play(stage: Stage, player: str, seed: int, net: np.ndarray | None = None) -> tuple[int, int]:
    """(score, turns) of one game of `player` (a key of PLAYERS; "solver" uses the learned `net`)."""
    nb, ny, needs, palette = stage_arrays(stage)
    params = F.params(net if player == "solver" else None)
    return F.play_game(seed, nb, ny, needs, stage.target, palette, 0 if player == "random" else 2, params, S.BEAM, S.LOOK_BOARDS,
                       S.LOOK_TRAYS, S.LOOK_BEAM, CLEAR, MAX_TURNS, np.zeros((0, F.NF)), np.zeros(0, np.int64))


def summary() -> str:
    """The last benchmark's win rate of the solver per stage as text (for the launcher), or how to get one."""
    try:
        r = json.loads(RESULT_FILE.read_text(encoding="utf-8"))
        games, won = r["games"], r["won"]
    except (OSError, ValueError, KeyError):
        return "The solver was not tested yet: click Test the solver."
    parts = []
    for name, wins in won.items():
        low, high = win_interval(wins, games)
        parts.append(f"{name}: {wins / games:.0%} won (95 % sure: {low:.0%} to {high:.0%})")
    return f"Solver on simulated stages, {games} games each, tested {r.get('date', '?')}:\n" + "\n".join(parts)


def main(games: int = 200, stages=tuple(STAGES), players=tuple(PLAYERS)) -> dict[str, dict[str, int]]:
    """Plays `games` games per stage and player (the same spawns for all players), prints the table; wins[stage][player]."""
    net = F.load_net(G.load().dir)
    if net is None:
        print(f"(no {F.NET_FILE} in the profile: the solver plays with the formula)")
    wins: dict[str, dict[str, int]] = {}
    for name in stages:
        stage = STAGES[name]
        print(f"{name} ({len(stage.cells)} tiles, {stage.colors} colours, target {stage.target}):", flush=True)
        wins[name] = {}
        for player in players:
            started = time.monotonic()
            results = F.run_threads(lambda seed: play(stage, player, seed, net), range(1, games + 1))
            wins[name][player] = sum(score >= stage.target for score, _ in results)
            low, high = win_interval(wins[name][player], games)
            print(f"  {PLAYERS[player]:28s} won {wins[name][player]:4d}/{games} = {wins[name][player] / games:4.0%} (95 %: {low:.0%} to {high:.0%})"
                  f"  mean score {sum(score for score, _ in results) / games:5.1f}"
                  f"  mean turns {sum(t for _, t in results) / games:4.1f}  ({time.monotonic() - started:.0f} s)", flush=True)
    if "solver" in players and set(stages) == set(STAGES):
        RESULT_FILE.write_text(json.dumps({"games": games, "date": date.today().isoformat(),
                                           "won": {name: wins[name]["solver"] for name in stages}}), encoding="utf-8")
    return wins


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 200)
