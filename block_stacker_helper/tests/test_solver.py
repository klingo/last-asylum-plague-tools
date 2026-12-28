"""The solver on small boards, and the whole-stage benchmark's pieces."""

import random
from types import SimpleNamespace

import benchmark as B
import solver as S

CLEAR = 10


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


def test_destroy_picks_the_stack_that_frees_the_most():
    layout = B.hex_layout({0: 2})[0]
    stacks = [("red", "blue"), ("green",)]
    best = S.destroy_gain(layout, stacks, [group("yellow"), group("orange")], CLEAR)
    assert best is not None and best[0] in (0, 1) and best[1] > 0
    assert S.destroy_gain(layout, [(), ()], [group("yellow")], CLEAR) is None  # nothing to destroy


def test_the_benchmark_stage_has_21_tiles_and_3_locks():
    layout, need = B.hex_layout(B.STAGE_4, B.STAGE_4_LOCKS)
    assert layout.size == 21 and sorted(need.values()) == [50, 100, 200]


def test_random_groups_look_like_the_spawns():
    rng = random.Random(1)
    for _ in range(200):
        g = B.random_group(rng)
        assert 2 <= len(g) <= 6 and set(g) <= set(B.COLORS)


def test_the_solver_beats_random_placement_on_a_stage():
    solver = [B.play(random.Random(s))[0] for s in range(3)]
    chance = [B.play(random.Random(s), use_solver=False)[0] for s in range(3)]
    assert sum(solver) > sum(chance)
