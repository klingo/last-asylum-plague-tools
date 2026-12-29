"""Chooses where to put the tray's groups.

The three groups of a turn are placed one after the other on free tiles. The search is a beam over the placements:
every group on every free tile, keep the `BEAM` best boards, go on with the next group. A board is scored by the
blocks cleared on the way (the stage is won by points) plus how healthy it is (`board_value`): free tiles to put the
next groups on, long runs of one colour on top (they are close to the 10 that clear), few layers of mixed colours
(they hide what is under them).

The groups of the next turn are not known, but the board decides how well they can be used, so `plan` also looks one
turn ahead: the best few boards of the search are each tried against a few random trays drawn like the game's spawns
(`sample_group`, the colours are the ones in play) and the plan whose boards cope best wins.

This is the readable model of the solver, and the reference the compiled one (`solver_fast.py`, what the advisor runs, with
a learned `board_value`) is tested against. With this formula and lookahead the 8-colour Stage 6 is won in 14 % of the
simulated games (`benchmark.py`), the 6-colour Stages 4 and 5 in 91 % and 100 %.
"""

from __future__ import annotations

import random
from dataclasses import dataclass, field
from functools import lru_cache
from types import SimpleNamespace

import rules as R

BEAM = 40  # boards kept per step of the search
W_CLEAR = 3.0  # per block cleared (it also shows in the board: runs and free tiles)
W_FREE = 6.0  # per free tile left
W_RUN = 0.1  # per (top run length) squared
W_MIX = 1.5  # per change of colour inside a stack
DEAD = -400.0  # no free tile and nothing to merge: the stage is lost without an item
LOOK_BOARDS = 8  # boards of this turn's search that the lookahead tries (the search's best first)
LOOK_TRAYS = 6  # random trays of the next turn each of them is tried against
LOOK_BEAM = 4  # boards kept per step of the search for the next turn

SIZES, SIZE_WEIGHTS = (2, 3, 4, 5, 6), (7, 21, 25, 29, 18)  # blocks in a group, as 441 groups of the recordings showed them (nothing longer than 6)
SEGMENTS, SEGMENT_WEIGHTS = (1, 2, 3), (42, 45, 13)  # colour segments in a group, same count


@dataclass(frozen=True)
class Move:
    slot: int  # index of the group in the list given to `plan` (the tray slot)
    cell: int  # tile index in the layout
    cleared: int  # blocks this placement cleared (with everything it set off)


@dataclass
class Plan:
    moves: list[Move] = field(default_factory=list)
    value: float = 0.0
    board: list[R.Stack] = field(default_factory=list)  # the board after all the moves
    cleared: int = 0  # blocks cleared by all the moves


@lru_cache(maxsize=None)
def _shape(stack: R.Stack) -> tuple[int, int]:
    """(top run length, changes of colour inside) of a stack: what `board_value` weighs."""
    return R.top_run(stack)[1], sum(a != b for a, b in zip(stack, stack[1:]))


def board_value(layout: R.Layout, stacks, clear_size: int) -> float:
    """How good a board at rest is for what comes next (higher is better)."""
    free = len(R.free_cells(layout, stacks))
    value = W_FREE * free
    for stack in stacks:
        if stack:
            run, changes = _shape(stack)
            value += W_RUN * run * run
            value -= W_MIX * changes
    if free == 0:
        value += DEAD
    return value


def _search(layout: R.Layout, stacks, groups, clear_size: int, policy: str | None, beam: int | None) -> list[tuple]:
    """The beam search: the boards kept after the last round, best first, as (value, board, moves, groups used,
    cleared); empty when no group could be placed."""
    beam = beam or BEAM
    avail = [i for i, g in enumerate(groups) if g is not None and not g.locked and g.colors]
    states = [(0.0, list(stacks), [], frozenset(), 0)]
    last: list[tuple] = []
    for _ in avail:
        grown = []
        for _, board, moves, used, cleared in states:
            free = R.free_cells(layout, board)
            for slot in avail:
                if slot in used:
                    continue
                for cell in free:
                    after, n = R.place(layout, board, cell, groups[slot].colors, clear_size, policy)
                    total = cleared + n
                    value = W_CLEAR * total + board_value(layout, after, clear_size)
                    grown.append((value, after, moves + [Move(slot, cell, n)], used | {slot}, total))
        if not grown:
            break  # no free tile for the groups that are left
        grown.sort(key=lambda state: -state[0])
        states = last = grown[:beam]  # every round places one more group
    return last


def sample_group(rng: random.Random, colors) -> tuple[str, ...]:
    """A random group drawn like the game's spawns: 2 to 6 blocks in 1 to 3 colour segments, neighbouring segments of
    different colours (`colors` needs two or more)."""
    n = rng.choices(SIZES, SIZE_WEIGHTS)[0]
    k = min(n, rng.choices(SEGMENTS, SEGMENT_WEIGHTS)[0])
    cuts = sorted(rng.sample(range(1, n), k - 1))
    lengths = [b - a for a, b in zip([0] + cuts, cuts + [n])]
    out: list[str] = []
    for length in lengths:
        color = rng.choice([c for c in colors if not out or c != out[-1]])
        out += [color] * length
    return tuple(out)


def _next_turn(layout: R.Layout, stacks, trays, clear_size: int, policy: str | None) -> float:
    """How well a board copes with the next turn: the mean value of the best one-turn plan against each tray."""
    total = 0.0
    for tray in trays:
        best = _search(layout, stacks, tray, clear_size, policy, LOOK_BEAM)
        total += best[0][0] if best else DEAD
    return total / len(trays)


def plan(layout: R.Layout, stacks, groups, clear_size: int, policy: str | None = None, beam: int | None = None,
         lookahead: bool = True) -> Plan:
    """The best placement of `groups` (a list; None or locked entries are skipped): which group goes on which tile,
    in which order. The tray slot of a group is its index in `groups`. `lookahead` also weighs how each of the best
    boards copes with a random next tray (several times slower; `value` stays the one-turn value either way)."""
    last = _search(layout, stacks, groups, clear_size, policy, beam)
    if not last:
        return Plan(value=board_value(layout, stacks, clear_size), board=list(stacks))
    best = last[0]
    colors = sorted({c for stack in stacks for c in stack} | {c for g in groups if g is not None for c in g.colors})
    if lookahead and len(last) > 1 and len(colors) >= 2:
        rng = random.Random(0)  # the same trays for every candidate, and the same advice for the same board
        trays = [[SimpleNamespace(colors=sample_group(rng, colors), locked=False) for _ in range(3)] for _ in range(LOOK_TRAYS)]
        best = max(last[:LOOK_BOARDS], key=lambda state: state[0] + _next_turn(layout, state[1], trays, clear_size, policy))
    value, board, moves, _, cleared = best
    return Plan(moves, value, board, cleared)


def clear_gain(layout: R.Layout, stacks, groups, clear_size: int, policy: str | None = None, min_free: int = 1) -> tuple[int, float] | None:
    """The tile whose stack the Clear item should remove to rescue the board, with how much better the plan gets:
    (tile, gain). Only a tile after which every group of the tray can be placed and more than `min_free` tiles stay free
    counts (a good chance of recovering); None when no tile does. The caller decides that the board is in trouble."""
    base = plan(layout, stacks, groups, clear_size, policy, lookahead=False).value
    n_groups = sum(1 for g in groups if g is not None and not g.locked)
    best = None
    for i, stack in enumerate(stacks):
        if not stack:
            continue
        after = list(stacks)
        after[i] = ()
        rescue = plan(layout, after, groups, clear_size, policy, beam=12, lookahead=False)
        if len(rescue.moves) < n_groups or len(R.free_cells(layout, rescue.board)) <= min_free:
            continue
        gain = rescue.value - base
        if gain > 0 and (best is None or gain > best[1]):
            best = (i, gain)
    return best
