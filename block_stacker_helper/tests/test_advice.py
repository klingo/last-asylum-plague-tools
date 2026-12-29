"""The advice a screen gets: marks, status line, drag, tips (the recorded stage skips without `recordings/`)."""

from types import SimpleNamespace

import advice as A
import game_profile as G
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
    tip, clear_tile = A.item_tip(a, prof, None)
    assert "nearly full" in tip
    assert clear_tile is None or 0 <= clear_tile < 4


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


def test_a_move_to_a_tile_that_a_merge_frees_says_which_move_comes_first(prof):
    """Stage 5: the plan drops YYYY next to a yellow stack, expects the merge to empty that tile and puts RRR there. The
    overlay must show that this drag has to wait for move 1, not offer it as a free tile."""
    cells = tuple(V.Cell(0, r, 240, 569 + 150 * r, "empty") for r in range(3))
    frame = V.Frame(None, cells, (V.Group(("red",) * 3), V.Group(("yellow",) * 4)))
    layout = R.make_layout(cells)
    stacks = [("yellow",) * 5, (), ()]
    plan = S.Plan([S.Move(1, 1, 0), S.Move(0, 0, 0)])  # YYYY on tile 1, then RRR on tile 0, which holds the yellow stack
    a = A.Analysis(frame, layout, stacks, frame.tray, plan)
    assert A.freed_by(a, prof, 0) is None and A.freed_by(a, prof, 1) == 1
    marks = A.build_marks(a, prof)
    assert [m["text"] for m in marks if m["type"] == "text"] == ["1", "1", "2", "2"]  # on the tile, at the group
    assert [m["width"] for m in marks if m["type"] == "rect"] == [4, 2]  # the waiting move is drawn thin
    status = A.status_line(a, prof)
    assert "2: RRR -> (0,0) once the merge of move 1 has freed it" in status and "1: YYYY -> (0,1) |" in status


def test_a_mark_on_a_taken_tile_is_always_the_waiting_kind_on_the_stage_5_board(prof):
    import cv2

    from conftest import STAGE_5

    frame = V.read_frame(cv2.imread(str(STAGE_5)), prof)
    tracker = T.Tracker(prof)
    assert tracker.update(frame)
    a = A.analyze(frame, tracker)
    taken = [(c.x, c.y) for i, c in enumerate(frame.cells) if a.stacks[i]]
    for m in A.build_marks(a, prof):
        if m["type"] == "rect" and m["color"] != A.CLEAR_COLOR and ((m["x0"] + m["x1"]) // 2, (m["y0"] + m["y1"]) // 2) in taken:
            assert m["width"] == 2


def test_a_tile_missing_from_a_screen_does_not_shift_the_plans_tiles(prof):
    """The plan's tile numbers are the tracker's, not positions in a screen's list of cells: when a screen misses a tile
    (hidden by a tall stack) every later number pointed at the wrong tile, a locked or taken one."""
    import cv2

    from conftest import STAGE_5

    full = V.read_frame(cv2.imread(str(STAGE_5)), prof)
    tracker = T.Tracker(prof)
    assert tracker.update(full)
    gone = next(i for i, c in enumerate(full.cells) if c.kind == "empty")  # an early tile vanishes from the next screen
    fewer = V.Frame(full.image, full.cells[:gone] + full.cells[gone + 1:], full.tray, full.origin)
    assert tracker.update(fewer)
    a = A.analyze(fewer, tracker)
    seen = {(c.col, c.row): c for c in fewer.cells}
    assert a.plan.moves
    for k, m in enumerate(a.plan.moves):
        key = a.keys[m.cell]
        assert key in seen  # a tile that is on the screen
        assert seen[key].kind == "empty" or A.freed_by(a, prof, k)  # and free, or one a merge of an earlier move frees
        assert a.layout.xy[m.cell] == (seen[key].x, seen[key].y)  # the marks go where that tile is
        assert A.tile_name(a, m.cell) == f"({key[0]},{key[1]})"
    assert tracker.keys[gone] not in {a.keys[m.cell] for m in a.plan.moves}  # the hidden tile is no place for a group


def test_an_empty_tray_says_it_waits_for_the_next_groups():
    frame = V.Frame(None, (), (None, None, None))
    a = A.Analysis(frame, R.Layout((), (), frozenset()), [], [None, None, None], S.Plan())
    assert "waiting for the next groups" in A.status_line(a, G.load())
    a.groups = [SimpleNamespace(colors=("red",), locked=True), None, None]  # a locked group is not an empty tray
    assert "no group can be placed" in A.status_line(a, G.load())


def _finish(left, stacks, plan_cleared=0):
    """An analysis of a made-up board: the stacks, the plan's cleared count and the points the stage still needs."""
    cells = tuple(V.Cell(0, r, 240, 569 + 150 * r, "empty") for r in range(len(stacks)))
    frame = V.Frame(None, cells, (None, None, None))
    return A.Analysis(frame, R.make_layout(cells), list(stacks), frame.tray, S.Plan(board=list(stacks), cleared=plan_cleared), left=left)


def test_no_item_is_advised_for_points(prof):
    """The items only rescue a board that is about to be lost: a healthy one a Clear could finish gets no tip."""
    a = _finish(3, [("red",) * 9, ("blue",) * 2, (), (), ()], plan_cleared=0)
    a.groups = (V.Group(("green",)), None, None)
    a.plan = S.plan(a.layout, a.stacks, a.groups, prof.clear_size)
    assert A.item_tip(a, prof, None) == ("", None)


def test_a_winning_turn_says_so():
    prof = G.load()
    a = _finish(10, [(), ()])
    a.groups = (V.Group(("red",)), None, None)
    a.plan = S.Plan([S.Move(0, 0, 12)], 0.0, [()] * 2, 12)
    assert "THIS TURN WINS THE STAGE (12 cleared, 10 needed)" in A.status_line(a, prof)
