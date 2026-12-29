"""Reading the screen: the tray and the board of the recorded Stage 4 (skipped without `recordings/`) and of Stage 5 (tests/fixtures)."""

import cv2
import numpy as np
import pytest

import vision as V
from conftest import FIXTURES, STAGE_5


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


def test_a_tall_stack_is_not_mistaken_for_the_face_above_it(prof):
    """Stage 5 (tests/fixtures): the green stack on (0,3) sits right under a yellow one (0,2); the icon glyph of the yellow
    face makes its colour run start where a nine-block stack's top edge would be."""
    import cv2

    frame = V.read_frame(cv2.imread(str(STAGE_5)), prof)
    by_tile = {(c.col, c.row): (prof.letter(c.top), c.n) for c in frame.cells if c.kind == "stack"}
    assert by_tile == {(0, 1): ("B", 6), (0, 2): ("Y", 5), (0, 3): ("G", 5)}


def read_stacks(prof, name):
    import cv2

    from conftest import FIXTURES

    frame = V.read_frame(cv2.imread(str(FIXTURES / name)), prof)
    return {(c.col, c.row): (prof.letter(c.top), c.n) for c in frame.cells if c.kind == "stack"}, frame


def test_a_cyan_stack_under_a_blue_one_is_not_one_stack_with_it(prof):
    """Blue and cyan are of one hue: the colour run of the cyan face on (0,2) ran up through the blue stack on (0,1)."""
    stacks, _ = read_stacks(prof, "stage5_cyan_under_blue.png")
    assert stacks[(0, 1)] == ("B", 8) and stacks[(0, 2)][0] == "C" and stacks[(0, 3)] == ("G", 6)
    assert {(1, 0): ("C", 4), (1, 1): ("R", 5), (1, 2): ("Y", 3), (1, 3): ("B", 2)}.items() <= stacks.items()


def test_a_sliver_of_a_stack_behind_another_is_not_a_tall_stack_below(prof):
    """A cyan stack on (0,2) shows only a strip above the red stack on (0,3): not a 13-block cyan stack on (0,3)."""
    stacks, _ = read_stacks(prof, "stage5_cyan_sliver_behind_red.png")
    assert stacks[(0, 3)] == ("R", 9) and stacks[(0, 2)][0] == "C" and stacks[(0, 1)] == ("Y", 9)


def test_a_tall_stack_covering_the_tile_above_it_leaves_that_tile_out(prof):
    """The last board of Stage 5: a ten-block stack on (0,3) covers the empty tile (0,2), which is not a stack."""
    stacks, frame = read_stacks(prof, "stage5_tall_stacks_last_board.png")
    assert stacks[(0, 3)] == ("Y", 10) and (0, 2) not in {(c.col, c.row) for c in frame.cells}
    assert all(n > 0 for _, n in stacks.values())


def screen_with(prof, name):
    """An image with just the colours of dialog `name` at the profile's points for it."""
    img = np.full((1920, 1080, 3), 40, np.uint8)
    for a in prof.screens[name]:
        r, g, b = a["rgb"]
        img[a["y"] - 3:a["y"] + 4, a["x"] - 3:a["x"] + 4] = (b, g, r)
    return img


@pytest.mark.parametrize("name", ["won", "lost", "no_room"])
def test_the_dialogs_are_told_apart(prof, name):
    """Victory (orange ribbon), LOSE! (gray ribbon) and the "not enough empty slots" notice."""
    assert V.read_screen(np.full((1920, 1080, 3), 40, np.uint8), prof) is None
    assert V.read_screen(screen_with(prof, name), prof) == name
    assert V.read_frame(screen_with(prof, name), prof) is None  # and none of them is a board


def test_a_board_is_no_result_screen(prof):
    import cv2

    assert V.read_screen(cv2.imread(str(STAGE_5)), prof) is None


def test_the_lattice_of_a_stage_sits_where_its_empty_tiles_are(prof):
    """Stage 6 lies 13 px left of Stages 4 and 5: the origin is found from the tiles in full view."""
    import cv2

    from conftest import FIXTURES

    stage5 = V.read_frame(cv2.imread(str(STAGE_5)), prof)
    stage6 = V.read_frame(cv2.imread(str(FIXTURES / "stage6_black_stack_shifted_board.png")), prof)
    assert abs(stage5.origin[0]) <= 2 and abs(stage6.origin[0] + 13) <= 2 and abs(stage6.origin[1]) <= 2
    assert abs(stage6.cells[0].x - 227) <= 3  # the first tile's centre, in px
    # a screen without a tile in full view goes by the origin given
    full = np.full((1920, 1080, 3), 40, np.uint8)
    assert V.find_origin(full, prof) is None


def test_black_and_pink_blocks_are_read(prof):
    """Stage 6 brings black (a dark blue-gray) and pink blocks: a black stack on (4,4), pink and black stacks later on."""
    import cv2

    from conftest import FIXTURES

    frame = V.read_frame(cv2.imread(str(FIXTURES / "stage6_black_stack_shifted_board.png")), prof)
    stacks = {(c.col, c.row): (prof.letter(c.top), c.n) for c in frame.cells if c.kind == "stack"}
    assert stacks == {(0, 0): ("Y", 6), (0, 1): ("R", 5), (4, 4): ("K", 6)}
    assert sum(c.kind == "locked" for c in frame.cells) == 2  # the 200 and 350 locks
    full = V.read_frame(cv2.imread(str(FIXTURES / "stage6_pink_stacks_red_glow.png")), prof)
    colours = {prof.letter(c.top) for c in full.cells if c.kind == "stack"}
    assert {"P", "K"} <= colours
    assert letters(prof, full.tray) == ["BBBR", "GYB", "YRRR"]


def test_the_red_glow_around_the_screen_is_no_column_of_pink_stacks(prof):
    """When the board is nearly full the screen's edge glows red: it must not read as a column of stacks at the left."""
    import cv2

    from conftest import FIXTURES

    frame = V.read_frame(cv2.imread(str(FIXTURES / "stage6_pink_stacks_red_glow.png")), prof)
    assert all(c.col >= 0 for c in frame.cells)


def tray_of(prof, name):
    import cv2

    return ["-" if g is None else "".join(prof.letter(c) for c in g.colors) for g in V.read_tray(V.canonical(cv2.imread(str(FIXTURES / name)), prof), prof)]


def test_a_group_with_a_shaded_black_bottom_band_is_read(prof):
    """The bottom band of a group is in shadow: a black one is darker than the profile's black, and the group was read as an empty slot."""
    assert tray_of(prof, "stage6_black_under_blue_in_tray.png") == ["KKBBBB", "-", "-"]


def test_a_group_with_pink_on_top_does_not_run_into_its_face(prof):
    """Pink's top face (darker in the tray than the profile's) lies as near to the side tolerance as to the face colour: the
    reader went on up the face and counted it as blocks (three orange and two pink read as 3 + 7, a group of 6 as 11)."""
    assert tray_of(prof, "stage6_pink_group_in_tray.png") == ["OOOPP", "KKKKK", "RR"]


def test_the_score_is_read_from_the_bar(prof):
    """The text "score/target" on the progress bar, matched against the digits cut from the recordings."""
    for name, score in (("stage5_green_under_yellow.png", 0), ("stage5_cyan_under_blue.png", 44), ("stage6_pink_stacks_red_glow.png", 171),
                        ("stage5_cyan_sliver_behind_red.png", 194), ("stage5_tall_stacks_last_board.png", 399)):
        assert V.read_progress(cv2.imread(str(FIXTURES / name)), prof) == (score, 400)
    assert V.read_progress(np.zeros((1920, 1080, 3), np.uint8), prof) is None  # (no text)
    assert V.read_frame(cv2.imread(str(FIXTURES / "stage5_cyan_under_blue.png")), prof).progress == (44, 400)


def test_the_face_of_the_tile_above_is_not_a_tall_stack_on_this_one(prof):
    """A stack of 3 yellow blocks above a stack of 2 red ones: the yellow face lies where the top of a 14-block stack on the
    lower tile would, and was read as that (the board then held a ghost for a whole stage, and the tile above vanished)."""
    frame = V.read_frame(cv2.imread(str(FIXTURES / "stage7_yellow_face_above_short_red_stack.png")), prof)
    by_tile = {(c.col, c.row): (prof.letter(c.top), c.n) for c in frame.cells if c.kind == "stack"}
    assert by_tile[(2, 4)] == ("R", 2) and by_tile[(2, 3)][0] == "Y"


def test_a_blue_stack_in_front_of_a_cyan_one_is_read_up_to_its_own_top(prof):
    """The cyan stack's shaded sides look blue where they stick out above the blue face: the blue stack's height was then
    unreadable (n = 0) and the board never looked like one at rest."""
    frame = V.read_frame(cv2.imread(str(FIXTURES / "stage7_blue_in_front_of_cyan.png")), prof)
    by_tile = {(c.col, c.row): (prof.letter(c.top), c.n) for c in frame.cells if c.kind == "stack"}
    assert by_tile[(2, 1)] == ("B", 5) and by_tile[(2, 0)] == ("C", 2)
    assert all(n > 0 for _, n in by_tile.values())


def test_a_black_stack_in_front_of_black_layers_is_read_up_to_its_own_top(prof):
    """The yellow stack behind it has black bottom layers: its darker side bands are no more of the black face."""
    frame = V.read_frame(cv2.imread(str(FIXTURES / "stage7_black_in_front_of_black_layers.png")), prof)
    by_tile = {(c.col, c.row): (prof.letter(c.top), c.n) for c in frame.cells if c.kind == "stack"}
    assert by_tile[(0, 2)] == ("K", 2) and by_tile[(0, 1)] == ("Y", 4)


def test_the_icon_dots_of_the_face_behind_do_not_make_a_stack_unreadable(prof):
    """The orange face behind a yellow stack has light yellow dots in its icon: the run of yellow at one of the three places
    went on into them, the stack's height was not read and the board never looked at rest."""
    frame = V.read_frame(cv2.imread(str(FIXTURES / "stage7_yellow_face_in_front_of_orange_icon.png")), prof)
    by_tile = {(c.col, c.row): (prof.letter(c.top), c.n) for c in frame.cells if c.kind == "stack"}
    assert by_tile[(3, 1)] == ("Y", 5) and by_tile[(3, 0)] == ("O", 2) and by_tile[(4, 1)] == ("C", 7)
    assert all(n > 0 for _, n in by_tile.values())


def test_a_cyan_face_under_the_dark_blue_bands_of_a_stack_behind_is_not_a_taller_blue_one(prof):
    """The dark blue bands under a green face above, then a cyan face: read as one blue face of 5 blocks, not a cyan one of 3
    (the blue stack next to it then looked like a merge in progress, with the board never at rest)."""
    frame = V.read_frame(cv2.imread(str(FIXTURES / "stage7_cyan_face_under_blue_bands.png")), prof)
    by_tile = {(c.col, c.row): (prof.letter(c.top), c.n) for c in frame.cells if c.kind == "stack"}
    assert by_tile[(2, 1)] == ("C", 3) and by_tile[(3, 0)] == ("B", 5)
    assert all(n > 0 for _, n in by_tile.values())
