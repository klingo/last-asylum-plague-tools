"""The advice a screen gets: marks, status line, drag, tips (the recorded stage skips without `recordings/`)."""

import advice as A
import rules as R
import solver as S
import track as T
import vision as V


def test_the_advice_for_a_recorded_board(prof, recorded):
    frame = V.read_frame(recorded(19), prof)
    tracker = T.Tracker(prof)
    assert tracker.update(frame)
    a = A.analyze(frame, tracker)
    assert len(a.plan.moves) == 3
    status = A.status_line(a, prof)
    assert "free tiles" in status and "BBB" in status
    marks = A.build_marks(a, prof)
    assert {m["type"] for m in marks} == {"rect", "arrow", "text"}
    x0, y0, x1, y1 = A.drag_for(a, prof, a.plan.moves[0])
    assert (x0, y0) == A.slot_point(prof, a.plan.moves[0].slot)
    cell = frame.cells[a.plan.moves[0].cell]
    assert (x1, y1) == (cell.x, cell.y)
    assert A.confidence(a, tracker) == (True, "")


def test_nothing_to_advise_before_a_board_is_at_rest(prof, recorded):
    tracker = T.Tracker(prof)
    assert A.analyze(V.read_frame(recorded(19), prof), tracker) is None


def _crowded(prof):
    """Four tiles, three of them taken: a group of three cannot all be placed."""
    cells = tuple(V.Cell(0, r, 240, 569 + 150 * r, "empty") for r in range(4))
    frame = V.Frame(None, cells, (V.Group(("red",)), V.Group(("blue",)), V.Group(("green",))))
    layout = R.make_layout(cells)
    stacks = [("yellow",), ("orange",), ("cyan",), ()]
    return A.Analysis(frame, layout, stacks, frame.tray, S.plan(layout, stacks, frame.tray, prof.clear_size))


def test_a_nearly_full_board_gets_an_item_tip(prof):
    a = _crowded(prof)
    tip, destroy = A.item_tip(a, prof, None)
    assert "nearly full" in tip
    assert destroy is None or 0 <= destroy < 4


def test_auto_drag_is_not_confident_when_the_board_is_in_trouble(prof):
    a = _crowded(prof)
    a.tip = "board nearly full"
    ok, why = A.confidence(a, T.Tracker(prof))
    assert not ok and "event items" in why


def test_auto_drag_does_not_act_on_a_guessed_board(prof, recorded):
    frame = V.read_frame(recorded(19), prof)
    tracker = T.Tracker(prof)
    tracker.update(frame)
    a = A.analyze(frame, tracker)
    tracker.guessed = True
    ok, why = A.confidence(a, tracker)
    assert not ok and "at rest" in why
