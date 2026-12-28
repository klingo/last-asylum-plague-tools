"""Chooses where to put the tray's groups.

The three groups of a turn are placed one after the other on free tiles. The search is a beam over the placements:
every group on every free tile, keep the `BEAM` best boards, go on with the next group. A board is scored by the
blocks cleared on the way (the stage is won by points) plus how healthy it is (`board_value`): free tiles to put the
next groups on, long runs of one colour on top (they are close to the 10 that clear), few layers of mixed colours
(they hide what is under them). The groups that come after the current three are not known, so nothing is assumed
about them. The weights were tuned by `benchmark.py` (a random-spawn stage 4: about 58 % won, random placement none).
"""

from __future__ import annotations

from dataclasses import dataclass, field

import rules as R

BEAM = 40  # boards kept per step of the search
W_CLEAR = 3.0  # per block cleared (it also shows in the board: runs and free tiles)
W_FREE = 6.0  # per free tile left
W_RUN = 0.1  # per (top run length) squared
W_MIX = 1.5  # per change of colour inside a stack
DEAD = -400.0  # no free tile and nothing to merge: the stage is lost without an item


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


def board_value(layout: R.Layout, stacks, clear_size: int) -> float:
    """How good a board at rest is for what comes next (higher is better)."""
    free = len(R.free_cells(layout, stacks))
    value = W_FREE * free
    for stack in stacks:
        if stack:
            run = R.top_run(stack)[1]
            value += W_RUN * run * run
            value -= W_MIX * sum(a != b for a, b in zip(stack, stack[1:]))
    if free == 0:
        value += DEAD
    return value


def plan(layout: R.Layout, stacks, groups, clear_size: int, policy: str | None = None, beam: int = BEAM) -> Plan:
    """The best placement of `groups` (a list; None or locked entries are skipped): which group goes on which tile,
    in which order. The tray slot of a group is its index in `groups`."""
    avail = [i for i, g in enumerate(groups) if g is not None and not g.locked and g.colors]
    states = [(0.0, list(stacks), [], frozenset(), 0)]  # (value, board, moves, groups used, cleared)
    result = Plan(value=board_value(layout, stacks, clear_size), board=list(stacks))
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
        states = grown[:beam]
        value, board, moves, _, cleared = states[0]
        result = Plan(moves, value, board, cleared)  # every round places one more group
    return result


def destroy_gain(layout: R.Layout, stacks, groups, clear_size: int, policy: str | None = None) -> tuple[int, float] | None:
    """The tile whose stack the Destroy item should remove, with how much better the plan gets: (tile, gain), None
    when no tile helps. Only worth it when the board is in trouble (the caller decides)."""
    base = plan(layout, stacks, groups, clear_size, policy).value
    best = None
    for i, stack in enumerate(stacks):
        if not stack:
            continue
        after = list(stacks)
        after[i] = ()
        gain = plan(layout, after, groups, clear_size, policy, beam=12).value - base
        if gain > 0 and (best is None or gain > best[1]):
            best = (i, gain)
    return best
