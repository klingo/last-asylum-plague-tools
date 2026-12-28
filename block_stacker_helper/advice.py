"""What the advisor shows: the solver's plan for the tray as marks over the game, a status line, the drags for
auto-drag and a tip about the event items when the board is in trouble.

Marks are dicts in canonical px for `overlay.Overlay`: `rect`, `arrow` (a group's slot to its tile) and `text`; colours
are BGR. Move 1 is green, 2 amber, 3 light blue; the tile Destroy should clear is red.
"""

from __future__ import annotations

from dataclasses import dataclass

import game_profile as G
import rules as R
import solver as S
import track as T
import vision as V

MOVE_COLORS = ((132, 220, 61), (32, 176, 255), (255, 180, 108))  # BGR
DESTROY_COLOR = (90, 90, 255)
TROUBLE_FREE = 1  # free tiles left after the plan at or below which the board is in trouble


@dataclass
class Analysis:
    frame: V.Frame
    layout: R.Layout
    stacks: list[R.Stack]
    groups: tuple  # the tray: Group or None per slot
    plan: S.Plan
    tip: str = ""
    destroy: int | None = None  # tile the Destroy item should clear, if that is the tip


def tile_name(frame: V.Frame, cell: int) -> str:
    c = frame.cells[cell]
    return f"({c.col},{c.row})"


def group_name(prof: G.Profile, colors: tuple[str, ...]) -> str:
    return "".join(prof.letter(c) for c in colors)


def analyze(frame: V.Frame, tracker: T.Tracker, think: bool = True) -> Analysis | None:
    """The advice for a screen the tracker has taken in; None while it has no board at rest to go on."""
    if not tracker.rested or tracker.layout is None:
        return None
    prof, layout, stacks = tracker.prof, tracker.layout, tracker.stacks
    groups = tracker.tray
    plan = S.plan(layout, stacks, groups, prof.clear_size, tracker.policy)
    a = Analysis(frame, layout, list(stacks), groups, plan)
    if think:
        a.tip, a.destroy = item_tip(a, prof, tracker.policy)
    return a


def item_tip(a: Analysis, prof: G.Profile, policy: str | None) -> tuple[str, int | None]:
    """A tip about Destroy / Refresh when the plan cannot place every group or leaves the board nearly full."""
    n_groups = sum(1 for g in a.groups if g is not None and not g.locked)
    if n_groups == 0:
        return "", None
    free_after = len(R.free_cells(a.layout, a.plan.board))
    if len(a.plan.moves) == n_groups and free_after > TROUBLE_FREE:
        return "", None
    best = S.destroy_gain(a.layout, a.stacks, a.groups, prof.clear_size, policy)
    if best is not None:
        return f"board nearly full: use Destroy on {tile_name(a.frame, best[0])}", best[0]
    return "board nearly full: use Refresh (or Move)", None


def status_line(a: Analysis, prof: G.Profile) -> str:
    free = len(R.free_cells(a.layout, a.stacks))
    parts = [f"{free} free tiles"]
    for k, m in enumerate(a.plan.moves, start=1):
        g = a.groups[m.slot]
        gain = f" +{m.cleared}" if m.cleared else ""
        parts.append(f"{k}: {group_name(prof, g.colors)} -> {tile_name(a.frame, m.cell)}{gain}")
    if not a.plan.moves:
        parts.append("no group can be placed")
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
        x, y = a.frame.cells[m.cell].x, a.frame.cells[m.cell].y
        sx, sy = slot_point(prof, m.slot)
        marks.append({"type": "rect", "x0": x - 70, "y0": y - 60, "x1": x + 70, "y1": y + 60, "color": color, "width": 4})
        marks.append({"type": "arrow", "x0": sx, "y0": sy - 60, "x1": x, "y1": y + 20, "color": color, "width": 5})
        marks.append({"type": "text", "x": x - 16, "y": y - 30, "text": str(k + 1), "color": color, "big": True})
        marks.append({"type": "text", "x": sx - 10, "y": sy - 90, "text": str(k + 1), "color": color, "big": True})
    if a.destroy is not None:
        c = a.frame.cells[a.destroy]
        marks.append({"type": "rect", "x0": c.x - 75, "y0": c.y - 70, "x1": c.x + 75, "y1": c.y + 70, "color": DESTROY_COLOR,
                      "width": 5})
        marks.append({"type": "text", "x": c.x - 60, "y": c.y, "text": "DESTROY", "color": DESTROY_COLOR, "big": True})
    return marks


def drag_for(a: Analysis, prof: G.Profile, move: S.Move) -> tuple[int, int, int, int]:
    """(x0, y0, x1, y1) in canonical px of the drag that puts the move's group on its tile."""
    sx, sy = slot_point(prof, move.slot)
    c = a.frame.cells[move.cell]
    return sx, sy, c.x, c.y


def confidence(a: Analysis, tracker: T.Tracker) -> tuple[bool, str]:
    """May auto-drag act on this advice? (ok, why not)"""
    if not a.plan.moves:
        return False, "nothing to place"
    if tracker.guessed:
        return False, "the screen could not be read as a board at rest"
    if a.tip:
        return False, "the board is in trouble: decide about the event items yourself"
    if tracker.steps and tracker.steps[-1].mismatch > T.MAX_MISMATCH:
        return False, "the board memory did not match the screen"
    return True, ""
