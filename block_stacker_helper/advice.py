"""What the advisor shows: the solver's plan for the tray as marks over the game, a status line, the drags for
auto-drag and a tip about the event items when the board is in trouble.

Marks are dicts in canonical px for `overlay.Overlay`: `rect`, `arrow` (a group's slot to its tile) and `text`; colours
are BGR. Move 1 is green, 2 amber, 3 light blue; the tile the Clear item should empty is red.
"""

from __future__ import annotations

from dataclasses import dataclass

import game_profile as G
import rules as R
import solver as S
import track as T
import vision as V

MOVE_COLORS = ((132, 220, 61), (32, 176, 255), (255, 180, 108))  # BGR
CLEAR_COLOR = (90, 90, 255)
TROUBLE_FREE = 1  # free tiles left after the plan at or below which the board is in trouble
# tiles the memory may have got wrong for the last placement for auto-drag to go on: the screen wins anyway, and three groups
# merging in a chain are not always predicted; many more tiles mean a misread board
DRAG_MISMATCH = 4


@dataclass
class Analysis:
    frame: V.Frame
    layout: R.Layout
    stacks: list[R.Stack]
    groups: tuple  # the tray: Group or None per slot
    plan: S.Plan
    tip: str = ""
    clear_tile: int | None = None  # tile the Clear item should empty, if that is the tip
    policy: str | None = None  # the merge rule the plan was made with
    keys: tuple | None = None  # (column, row) of every tile of the layout, by tile index (the plan's tile numbers)
    left: int = 0  # points the stage still needs (0: not known)

    def __post_init__(self):
        if self.keys is None:  # a layout made from this screen's cells, in their order
            self.keys = tuple((c.col, c.row) for c in self.frame.cells)


def freed_by(a: Analysis, prof: G.Profile, k: int) -> int | None:
    """For the k-th move (0-based) of the plan: the number (1-based) of the move after which its tile is empty, when the tile
    is still taken on the screen (the plan expects a merge to empty it, and the game takes no drag onto a taken tile before);
    None when the tile is free now."""
    move = a.plan.moves[k]
    if not a.stacks[move.cell]:
        return None
    board = list(a.stacks)
    for j, m in enumerate(a.plan.moves[:k], start=1):
        board, _ = R.place(a.layout, board, m.cell, a.groups[m.slot].colors, prof.clear_size, a.policy)
        if not board[move.cell]:
            return j
    return k  # (the plan was made on the same rules: it cannot get here; the move before is the sensible answer)


def tile_name(a: Analysis, cell: int) -> str:
    """The tile as (column,row). The plan's tile numbers are those of the layout (the tracker's board), not positions in
    this screen's list of cells: a screen may miss a tile that is hidden by a stack."""
    return "({},{})".format(*a.keys[cell])


def group_name(prof: G.Profile, colors: tuple[str, ...]) -> str:
    return "".join(prof.letter(c) for c in colors)


def analyze(frame: V.Frame, tracker: T.Tracker, think: bool = True) -> Analysis | None:
    """The advice for a screen the tracker has taken in; None while it has no board at rest to go on."""
    if not tracker.rested or tracker.layout is None:
        return None
    prof, layout, stacks = tracker.prof, tracker.layout, tracker.stacks
    groups = tracker.tray
    policy = tracker.policy or R.MERGE_POLICY
    score, target = frame.progress or (0, 0)
    left = max(target - score, 0)
    if policy == "pure":  # (the compiled search knows this merge rule only; the others are for `evaluate`)
        import solver_fast as SF  # (the commands that analyse checked that numba is installed)

        plan = SF.plan(layout, stacks, groups, prof.clear_size, SF.load_net(prof.dir), left=left)
    else:
        plan = S.plan(layout, stacks, groups, prof.clear_size, policy)
    a = Analysis(frame, layout, list(stacks), groups, plan, policy=tracker.policy, keys=tracker.keys, left=left)
    if think:
        a.tip, a.clear_tile = item_tip(a, prof, tracker.policy)
    return a


def item_tip(a: Analysis, prof: G.Profile, policy: str | None) -> tuple[str, int | None]:
    """A tip about the items, only for a board that is about to be lost (the plan cannot place every group or leaves it nearly
    full): Clear when emptying a stack lets every group in with room to spare, else Refresh (or Move). Never an item for
    points."""
    n_groups = sum(1 for g in a.groups if g is not None and not g.locked)
    if n_groups == 0:
        return "", None
    free_after = len(R.free_cells(a.layout, a.plan.board))
    if len(a.plan.moves) == n_groups and free_after > TROUBLE_FREE:
        return "", None
    best = S.clear_gain(a.layout, a.stacks, a.groups, prof.clear_size, policy, TROUBLE_FREE)
    if best is not None:
        return f"board nearly full: use Clear on {tile_name(a, best[0])}", best[0]
    return "board nearly full: use Refresh (or Move)", None


def status_line(a: Analysis, prof: G.Profile) -> str:
    free = len(R.free_cells(a.layout, a.stacks))
    parts = [f"{free} free tiles"]
    for k, m in enumerate(a.plan.moves, start=1):
        g = a.groups[m.slot]
        gain = f" +{m.cleared}" if m.cleared else ""
        first = freed_by(a, prof, k - 1)
        later = f" once the merge of move {first} has freed it" if first else ""
        parts.append(f"{k}: {group_name(prof, g.colors)} -> {tile_name(a, m.cell)}{later}{gain}")
    if not a.plan.moves:
        waiting = all(g is None for g in a.groups)  # (an empty tray: the next groups are on their way; a locked group is not that)
        parts.append("waiting for the next groups" if waiting else "no group can be placed")
    if a.left and a.plan.cleared >= a.left:
        parts.append(f"THIS TURN WINS THE STAGE ({a.plan.cleared} cleared, {a.left} needed)")
    if a.tip:
        parts.append(a.tip)
    return " | ".join(parts)


def slot_point(prof: G.Profile, slot: int) -> tuple[int, int]:
    """Where a group of the tray is grabbed (canonical px)."""
    return prof.tray["slots"][slot], prof.tray["base_y"] - 100


def build_marks(a: Analysis, prof: G.Profile) -> list[dict]:
    marks: list[dict] = []
    for k, m in enumerate(a.plan.moves):
        color = MOVE_COLORS[min(k, len(MOVE_COLORS) - 1)]
        x, y = a.layout.xy[m.cell]
        sx, sy = slot_point(prof, m.slot)
        first = freed_by(a, prof, k)  # a tile that is taken now: thin lines (the status line says which move it waits for)
        width = 2 if first else 4
        marks.append({"type": "rect", "x0": x - 70, "y0": y - 60, "x1": x + 70, "y1": y + 60, "color": color, "width": width})
        marks.append({"type": "arrow", "x0": sx, "y0": sy - 60, "x1": x, "y1": y + 20, "color": color, "width": 2 if first else 5})
        marks.append({"type": "text", "x": x - 16, "y": y - 30, "text": str(k + 1), "color": color, "big": True})
        marks.append({"type": "text", "x": sx - 10, "y": sy - 90, "text": str(k + 1), "color": color, "big": True})
    if a.clear_tile is not None:
        x, y = a.layout.xy[a.clear_tile]
        marks.append({"type": "rect", "x0": x - 75, "y0": y - 70, "x1": x + 75, "y1": y + 70, "color": CLEAR_COLOR, "width": 5})
        marks.append({"type": "text", "x": x - 60, "y": y, "text": "CLEAR", "color": CLEAR_COLOR, "big": True})
    return marks


def drag_for(a: Analysis, prof: G.Profile, move: S.Move) -> tuple[int, int, int, int]:
    """(x0, y0, x1, y1) in canonical px of the drag that puts the move's group on its tile."""
    sx, sy = slot_point(prof, move.slot)
    x, y = a.layout.xy[move.cell]
    return sx, sy, x, y


def confidence(a: Analysis, tracker: T.Tracker) -> tuple[bool, str]:
    """May auto-drag act on this advice? (ok, why not)"""
    if not a.plan.moves:
        return False, "nothing to place"
    if tracker.guessed:
        return False, "the screen could not be read as a board at rest"
    if a.tip:
        return False, "the board is in trouble: decide about the event items yourself"
    if tracker.steps and tracker.steps[-1].mismatch > DRAG_MISMATCH:
        return False, "the board memory did not match the screen"
    return True, ""
