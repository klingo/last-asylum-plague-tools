"""The Python solver on small boards (the reference the compiled one is tested against), and the benchmark's pieces."""

import random
from types import SimpleNamespace

import benchmark as B
import solver as S

CLEAR = 10
COLORS = ("blue", "cyan", "red", "yellow", "orange", "green")


def group(*colors, locked=False):
    return SimpleNamespace(colors=tuple(colors), locked=locked)


def test_it_places_every_group_on_its_own_tile():
    layout = B.hex_layout({0: 2, 1: 2})[0]
    groups = [group("red", "red"), group("blue"), group("green", "green")]
    plan = S.plan(layout, [(), (), (), ()], groups, CLEAR)
    assert sorted(m.slot for m in plan.moves) == [0, 1, 2]
    assert len({m.cell for m in plan.moves}) == 3
    assert sum(map(len, plan.board)) == 5


def test_it_takes_a_clear_when_there_is_one():
    layout = B.hex_layout({0: 2, 1: 2})[0]
    stacks = [("red",) * 7, (), (), ()]
    plan = S.plan(layout, stacks, [group("blue"), group("red", "red", "red"), group("green")], CLEAR)
    assert plan.cleared == 10 and plan.moves[0].slot == 1


def test_locked_and_missing_groups_are_left_out():
    layout = B.hex_layout({0: 2, 1: 2})[0]
    plan = S.plan(layout, [(), (), (), ()], [group("red", locked=True), None, group("blue")], CLEAR)
    assert [m.slot for m in plan.moves] == [2]


def test_a_full_board_has_no_move():
    layout = B.hex_layout({0: 1})[0]
    plan = S.plan(layout, [("red",)], [group("blue")], CLEAR)
    assert plan.moves == [] and plan.cleared == 0


def test_a_dead_board_is_worth_less_than_a_live_one():
    layout = B.hex_layout({0: 2})[0]
    assert S.board_value(layout, [("red",), ("blue",)], CLEAR) < S.board_value(layout, [("red",), ()], CLEAR)


def test_clear_is_only_for_a_rescue_that_leaves_room():
    """Three tiles in a column, all taken: emptying the middle one lets the yellow group complete the yellow stack above."""
    layout = B.hex_layout({0: 3})[0]
    stacks = [("yellow",) * 9, ("red", "blue"), ("green", "cyan")]
    tray = [group("yellow")]
    best = S.clear_gain(layout, stacks, tray, CLEAR, min_free=1)
    assert best is not None and best[0] == 1 and best[1] > 0  # (the group clears 10 and two tiles are free)
    assert S.clear_gain(layout, stacks, tray, CLEAR, min_free=2) is None  # (not enough room to spare afterwards)
    assert S.clear_gain(layout, stacks, [group("orange")], CLEAR, min_free=1) is None  # (nothing merges: the board stays full)
    assert S.clear_gain(layout, [(), (), ()], tray, CLEAR) is None  # (nothing to clear)


def test_the_benchmark_stages_have_the_recorded_tiles_and_locks():
    sizes = {}
    for name, stage in B.STAGES.items():
        layout, need = B.layout_of(stage.cells, stage.locks)
        sizes[name] = (layout.size, sorted(need.values()), stage.colors, stage.target)
    assert sizes == {"Stage 4": (21, [50, 100, 200], 6, 350), "Stage 5": (19, [], 6, 400), "Stage 6": (22, [200, 350], 8, 400),
                     "Stage 7": (20, [200, 350], 8, 450)}
    layout, need = B.hex_layout({0: 2, 1: 2})
    assert layout.size == 4 and not need


def test_random_groups_look_like_the_spawns():
    rng = random.Random(1)
    for _ in range(200):
        g = S.sample_group(rng, COLORS)
        assert 2 <= len(g) <= 6 and set(g) <= set(COLORS)
        assert 1 <= 1 + sum(a != b for a, b in zip(g, g[1:])) <= 3  # 1 to 3 colour segments


def test_the_lookahead_plans_a_whole_tray_and_never_beats_the_one_turn_value():
    layout, _ = B.layout_of(B.STAGES["Stage 4"].cells)
    rng = random.Random(3)
    stacks = [()] * layout.size
    for turn in range(4):  # a half-full board, played by the quick solver
        tray = [SimpleNamespace(colors=S.sample_group(rng, COLORS), locked=False) for _ in range(3)]
        stacks = S.plan(layout, stacks, tray, CLEAR, lookahead=False).board
    tray = [SimpleNamespace(colors=S.sample_group(rng, COLORS), locked=False) for _ in range(3)]
    quick = S.plan(layout, stacks, tray, CLEAR, lookahead=False)
    look = S.plan(layout, stacks, tray, CLEAR)
    assert len(look.moves) == 3 and sorted(m.slot for m in look.moves) == [0, 1, 2]
    assert look.value <= quick.value + 1e-9  # the quick plan is the best for this turn alone
    assert S.plan(layout, stacks, tray, CLEAR).moves == look.moves  # the same advice for the same board


def test_the_win_rate_comes_with_an_interval_that_narrows_with_more_games():
    low, high = B.win_interval(15, 30)
    assert low < 0.5 < high
    low2, high2 = B.win_interval(150, 300)
    assert high2 - low2 < high - low
    assert B.win_interval(0, 30)[0] == 0.0 and B.win_interval(30, 30)[1] == 1.0
