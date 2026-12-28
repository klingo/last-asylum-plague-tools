"""Reading the screen: the tray and the board of the recorded Stage 4 (skipped without `recordings/`)."""

import numpy as np
import pytest

import vision as V


def letters(prof, tray):
    return ["".join(prof.letter(c) for c in g.colors) if g else None for g in tray]


def test_the_first_board_is_empty_with_three_locks(prof, recorded):
    frame = V.read_frame(recorded(0), prof)
    assert frame is not None and len(frame.cells) == 21
    assert sum(c.kind == "locked" for c in frame.cells) == 3 and all(c.kind != "stack" for c in frame.cells)
    assert letters(prof, frame.tray) == ["BBBBBB", "RRRRR", "YYYYYY"]


def test_a_board_in_play_is_read_stack_by_stack(prof, recorded):
    frame = V.read_frame(recorded(19), prof)
    assert letters(prof, frame.tray) == ["BBB", "OGGGG", "RRRRR"]
    by_tile = {(c.col, c.row): (prof.letter(c.top), c.n) for c in frame.cells if c.kind == "stack"}
    assert by_tile[(0, 3)] == ("C", 3) and by_tile[(1, 0)] == ("O", 2) and by_tile[(2, 4)] == ("C", 6)


def test_the_victory_dialog_is_not_a_board(prof, recorded):
    assert V.read_frame(recorded(118), prof) is None


def test_a_screen_that_is_not_the_game_is_not_a_board(prof):
    assert V.read_frame(np.full((1920, 1080, 3), 40, np.uint8), prof) is None


def test_a_frame_of_another_size_is_rescaled(prof, recorded):
    import cv2

    small = cv2.resize(recorded(19), (540, 960), interpolation=cv2.INTER_AREA)
    frame = V.read_frame(small, prof)
    assert frame is not None and letters(prof, frame.tray) == ["BBB", "OGGGG", "RRRRR"]


def test_block_colours_are_told_by_hue_whatever_the_shading(prof):
    assert V.block_color((239, 68, 32), prof) == "red"
    assert V.block_color((179, 38, 11), prof) == "red"  # the side band of a red block
    assert V.block_color((255, 221, 47), prof) == "yellow"
    assert V.block_color((187, 181, 203), prof) is None  # an empty tile
    assert V.tile_kind((123, 117, 139), prof) == "locked" and V.tile_kind((187, 181, 203), prof) == "empty"


def test_a_tall_stack_is_not_mistaken_for_the_face_above_it(prof, recorded):
    """Stage 5: the green stack on (0,3) sits right under a yellow one (0,2); the icon glyph of the yellow face makes its
    colour run start where a nine-block stack's top edge would be. Frame 003 of the second recording is that board."""
    import cv2

    from conftest import ROOT

    path = ROOT / "recordings" / "joy_multiplied" / "20261228-182237" / "003.png"
    if not path.exists():
        pytest.skip("recordings/ is not on this machine")
    frame = V.read_frame(cv2.imread(str(path)), prof)
    by_tile = {(c.col, c.row): (prof.letter(c.top), c.n) for c in frame.cells if c.kind == "stack"}
    assert by_tile == {(0, 1): ("B", 6), (0, 2): ("Y", 5), (0, 3): ("G", 5)}
