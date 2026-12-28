"""The game's rules as `rules.py` models them, on a small board of four tiles:

    0 (0,0)  2 (1,0)        tile 0 touches 1 and 2, tile 1 touches 0, 2 and 3, tile 2 touches 0, 1 and 3, tile 3 touches 1 and 2
    1 (0,1)  3 (1,1)
"""

import pytest

import benchmark as B
import rules as R

CLEAR = 10


@pytest.fixture
def layout():
    return B.hex_layout({0: 2, 1: 2})[0]


def empty():
    return [(), (), (), ()]


def test_the_tiles_touch_the_way_the_hex_lattice_says(layout):
    assert layout.neighbors == ((1, 2), (0, 2, 3), (0, 1, 3), (1, 2))


def test_top_run():
    assert R.top_run(()) == (None, 0)
    assert R.top_run(("blue", "red", "red")) == ("red", 2)


def test_equal_tops_merge_into_the_purer_stack(layout):
    stacks = empty()
    stacks[0] = ("blue", "red", "red")
    after, cleared = R.place(layout, stacks, 2, ("green", "red"), CLEAR)
    assert cleared == 0
    assert after[0] == ("blue", "red", "red", "red") and after[2] == ("green",)


def test_different_tops_do_not_merge(layout):
    stacks = empty()
    stacks[0] = ("red",)
    after, cleared = R.place(layout, stacks, 2, ("blue",), CLEAR)
    assert after[0] == ("red",) and after[2] == ("blue",) and cleared == 0


def test_a_merge_chains_through_the_placed_group(layout):
    """Tiles 0 and 3 do not touch each other; the red group placed on 2 (which touches both) gathers both."""
    stacks = empty()
    stacks[0], stacks[3] = ("green", "red"), ("blue", "red")
    after, cleared = R.place(layout, stacks, 2, ("red",), CLEAR)
    assert after == [("green",), (), ("red", "red", "red"), ("blue",)] and cleared == 0


def test_ten_or_more_of_a_colour_clear_after_merging_completely(layout):
    stacks = empty()
    stacks[0] = ("blue",) + ("red",) * 6
    after, cleared = R.place(layout, stacks, 2, ("red",) * 4, CLEAR)
    assert cleared == 10 and after == [("blue",), (), (), ()]


def test_the_whole_run_clears_not_just_ten(layout):
    stacks = empty()
    stacks[0] = ("red",) * 8
    after, cleared = R.place(layout, stacks, 2, ("red",) * 5, CLEAR)
    assert cleared == 13 and after == empty()


def test_what_a_clear_uncovers_merges_again(layout):
    stacks = empty()
    stacks[0], stacks[1] = ("blue",) + ("red",) * 9, ("blue",)
    after, cleared = R.place(layout, stacks, 2, ("red",), CLEAR)
    assert cleared == 10
    assert sorted(len(s) for s in after) == [0, 0, 0, 2] and after[0] == ("blue", "blue")  # the upper tile receives


def test_nine_do_not_clear(layout):
    stacks = empty()
    stacks[0] = ("red",) * 8
    after, cleared = R.place(layout, stacks, 2, ("red",), CLEAR)
    assert cleared == 0 and after[2] == ("red",) * 9


def test_an_occupied_or_locked_tile_takes_no_group(layout):
    stacks = empty()
    stacks[0] = ("red",)
    with pytest.raises(ValueError):
        R.place(layout, stacks, 0, ("blue",), CLEAR)
    locked = R.Layout(layout.xy, layout.neighbors, frozenset({1}))
    with pytest.raises(ValueError):
        R.place(locked, empty(), 1, ("blue",), CLEAR)
    assert R.free_cells(locked, empty()) == [0, 2, 3]


def test_unknown_merge_policy_is_refused(layout):
    stacks = empty()
    stacks[0] = ("red",)
    with pytest.raises(ValueError):
        R.place(layout, stacks, 2, ("red",), CLEAR, policy="nonsense")


@pytest.mark.parametrize("policy", ["pure", "upper", "run", "tall", "few"])
def test_every_policy_keeps_all_blocks_or_clears_them(layout, policy):
    stacks = empty()
    stacks[0], stacks[3] = ("blue", "red", "red"), ("green", "red")
    after, cleared = R.place(layout, stacks, 2, ("yellow", "red"), CLEAR, policy)
    assert sum(map(len, after)) + cleared == 3 + 2 + 2
