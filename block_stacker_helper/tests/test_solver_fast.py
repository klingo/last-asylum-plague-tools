"""The compiled solver: the same answers as the Python reference, the learned network's arithmetic, the simulator and
the benchmark / training built on them."""

import random
from argparse import Namespace
from types import SimpleNamespace

import numpy as np

import benchmark as B
import game_profile as G
import main as M
import rules as R
import solver as S
import solver_fast as F
import train_value as TV

CLEAR = 10
COLORS = ("blue", "cyan", "red", "yellow", "orange", "green", "pink", "black")


def tray(rng, colors=COLORS[:6]):
    return [SimpleNamespace(colors=S.sample_group(rng, colors), locked=False) for _ in range(3)]


def same(a: S.Plan, b: S.Plan) -> bool:
    return ([(m.slot, m.cell, m.cleared) for m in a.moves] == [(m.slot, m.cell, m.cleared) for m in b.moves]
            and abs(a.value - b.value) < 1e-9 and a.board == b.board and a.cleared == b.cleared)


def test_the_compiled_search_answers_like_the_python_one():
    rng = random.Random(5)
    for name in ("Stage 4", "Stage 6"):  # (Stage 4 has locked tiles that stay shut, Stage 6 more colours)
        layout, _ = B.layout_of(B.STAGES[name].cells, B.STAGES[name].locks)
        stacks = [()] * layout.size
        for _ in range(25):
            groups = tray(rng, COLORS[:B.STAGES[name].colors])
            python = S.plan(layout, stacks, groups, CLEAR, lookahead=False)
            assert same(python, F.plan(layout, stacks, groups, CLEAR, lookahead=False))
            if len(python.moves) < 3:
                break
            stacks = python.board


def test_a_tray_with_a_locked_or_missing_group_is_planned_alike():
    layout = B.hex_layout({0: 2, 1: 2})[0]
    groups = [SimpleNamespace(colors=("red", "red"), locked=True), None, SimpleNamespace(colors=("blue",), locked=False)]
    python = S.plan(layout, [(), (), (), ()], groups, CLEAR, lookahead=False)
    assert same(python, F.plan(layout, [(), (), (), ()], groups, CLEAR, lookahead=False))
    assert [m.slot for m in python.moves] == [2]


def test_the_lookahead_plans_the_whole_tray_the_same_way_every_time():
    layout, _ = B.layout_of(B.STAGES["Stage 6"].cells, B.STAGES["Stage 6"].locks)
    rng = random.Random(2)
    stacks = [()] * layout.size
    for _ in range(5):
        stacks = F.plan(layout, stacks, tray(rng, COLORS), CLEAR, lookahead=False).board
    groups = tray(rng, COLORS)
    plan = F.plan(layout, stacks, groups, CLEAR)
    assert sorted(m.slot for m in plan.moves) == [0, 1, 2]
    assert same(plan, F.plan(layout, stacks, groups, CLEAR))
    assert all(stacks[m.cell] == () and m.cell not in layout.locked for m in plan.moves[:1])


def test_a_board_that_cannot_take_the_groups_gives_the_partial_plan():
    layout = B.hex_layout({0: 1})[0]
    groups = [SimpleNamespace(colors=("red",), locked=False), SimpleNamespace(colors=("blue",), locked=False), None]
    plan = F.plan(layout, [()], groups, CLEAR)
    assert len(plan.moves) == 1
    assert F.plan(layout, [("red",)], groups, CLEAR).moves == []  # nothing to merge into, no free tile


def test_the_network_is_read_the_way_the_trainer_wrote_it():
    net = F.load_net(G.load().dir)
    assert net is not None and net.shape == (F.N_PARAMS - F.P_NN,)
    layout, _ = B.layout_of(B.STAGES["Stage 6"].cells, B.STAGES["Stage 6"].locks)
    nb, ny, blocked = F.layout_arrays(layout)
    rng = random.Random(7)
    stacks = [()] * layout.size
    params = F.params(net)
    for _ in range(12):
        stacks = F.plan(layout, stacks, tray(rng, COLORS), CLEAR, lookahead=False).board
        ids = {c: i + 1 for i, c in enumerate(COLORS)}
        S0, H0 = np.zeros((layout.size, F.MAXH), np.int8), np.zeros(layout.size, np.int32)
        for i, stack in enumerate(stacks):
            H0[i] = len(stack)
            S0[i, :len(stack)] = [ids[c] for c in stack]
        f = np.zeros(F.NF)
        F._features(S0, H0, blocked, nb, f)
        assert abs(F._board_value(S0, H0, blocked, params, nb) - TV.value_of(net, f[None, :])[0]) < 1e-6


def test_the_features_count_what_they_say():
    layout = B.hex_layout({0: 3})[0]
    nb, _, blocked = F.layout_arrays(layout)
    S0, H0 = np.zeros((3, F.MAXH), np.int8), np.array([3, 1, 0], np.int32)
    S0[0, :3] = [1, 2, 2]  # a stack with a run of two on top, one colour change
    S0[1, :1] = [3]
    f = np.zeros(F.NF)
    F._features(S0, H0, blocked, nb, f)
    assert (f[0], f[1], f[2], f[3], f[4], f[5]) == (1, 4 + 1, 1, 3, 2, 4)  # free, sum run^2, changes, sum run, stacks, blocks
    assert f[20] == 2 and f[21] == 1 and f[28] == 2 and f[29] == 1  # per colour, biggest first: 2 blocks of colour 2, one of 1 / 3


def test_a_simulated_game_is_the_same_for_the_same_seed_and_the_solver_beats_chance():
    stage = B.STAGES["Stage 4"]
    assert B.play(stage, "formula", 3) == B.play(stage, "formula", 3)
    random_games = [B.play(stage, "random", s)[0] for s in range(1, 9)]
    solver_games = [B.play(stage, "formula", s)[0] for s in range(1, 9)]
    assert sum(solver_games) > 4 * sum(random_games)


def test_the_simulator_records_the_boards_it_plays():
    stage = B.STAGES["Stage 5"]
    nb, ny, needs, palette = B.stage_arrays(stage)
    feats, scores = np.zeros((40, F.NF)), np.zeros(40, np.int64)
    score, turns = F.play_game(1, nb, ny, needs, stage.target, palette, 1, F.params(), S.BEAM, S.LOOK_BOARDS, S.LOOK_TRAYS, S.LOOK_BEAM,
                               CLEAR, 200, feats, scores)
    assert turns > 3 and feats[0, 0] == len(stage.cells) and scores[0] == 0  # the empty board first
    assert (np.diff(scores[:min(turns, 40)]) >= 0).all() and feats[1, 4] > 0


def test_run_threads_keeps_the_order():
    assert F.run_threads(lambda x: x * x, range(50)) == [x * x for x in range(50)]


def test_the_training_fits_a_target_and_runs_a_round():
    rng = np.random.default_rng(0)
    X = rng.normal(size=(3000, F.NF))
    net, r2 = TV.fit(X, 20 * np.tanh(X[:, 0]) + 5, epochs=30, batch=64)
    assert net.shape == (F.N_PARAMS - F.P_NN,) and r2 > 0.5
    assert np.abs(TV.value_of(net, X) - (20 * np.tanh(X[:, 0]) + 5)).mean() < 8
    best, rates = TV.train(rounds=1, games=6, lam=0.2, window=2, eval_games=6, start=None)
    assert best.shape == net.shape and set(rates) == set(B.STAGES)


def test_the_targets_mix_what_followed_with_the_next_boards_value():
    feats = np.zeros((3, F.NF))
    game = (feats, np.array([0.0, 10.0, 10.0]), 30)
    _, real = TV.targets([game], None, 1.0)
    assert real.tolist() == [30, 20, 20]
    old = np.zeros(F.N_PARAMS - F.P_NN)
    old[-1] = 5.0  # a network that says 5 everywhere
    _, mixed = TV.targets([game], old, 0.0)
    assert mixed.tolist() == [10 + 5, 0 + 5, 20]  # next turn's points plus the next board's value; the last: what followed


def test_the_benchmark_command_prints_the_stages_and_keeps_the_result(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(B, "RESULT_FILE", tmp_path / "benchmark_result.json")
    assert M.cmd_benchmark(Namespace(games=4)) == 0
    out = capsys.readouterr().out
    assert all(name in out for name in B.STAGES) and "random placement" in out and "solver as the advisor plays" in out
    assert set(__import__("json").loads(B.RESULT_FILE.read_text())["won"]) == set(B.STAGES)


def test_prepare_solver_compiles_once_and_says_so(capsys):
    assert M.prepare_solver() is True
    assert "preparing the solver" in capsys.readouterr().out


def test_a_group_longer_than_the_simulation_spawns_is_planned_like_the_python_solver_does():
    """A group of 10 blocks (a misread of the screen has made one) must not break the arrays, which are 8 wide for the simulation."""
    layout = B.hex_layout({0: 2, 1: 2})[0]
    long_group = SimpleNamespace(colors=("orange",) * 3 + ("pink",) * 7, locked=False)
    groups = [long_group, SimpleNamespace(colors=("red",) * 2, locked=False), None]
    assert same(S.plan(layout, [(), (), (), ()], groups, CLEAR, lookahead=False), F.plan(layout, [(), (), (), ()], groups, CLEAR, lookahead=False))
    assert len(F.plan(layout, [(), (), (), ()], groups, CLEAR).moves) == 2  # (and with the lookahead)


def _most_cleared(layout, stacks, groups) -> int:
    """The most blocks any order and placement of the three groups clears (every group on every free tile)."""
    def go(board, left):
        best = 0
        for i in left:
            for cell in R.free_cells(layout, board):
                after, cleared = R.place(layout, board, cell, groups[i].colors, CLEAR)
                best = max(best, cleared + go(after, [j for j in left if j != i]))
        return best
    return go(list(stacks), [0, 1, 2])


def test_a_turn_that_reaches_the_target_is_found_when_there_is_one():
    """With the points the stage still needs given, the plan is a turn that clears that many whenever any does (the plan for a
    healthy board would rather keep room); without them it is the usual plan."""
    layout, _ = B.layout_of(B.STAGES["Stage 6"].cells, B.STAGES["Stage 6"].locks)
    rng = random.Random(11)
    checked = 0
    for _ in range(60):
        stacks = [()] * layout.size
        while len(R.free_cells(layout, stacks)) > 7:  # (a nearly full board, of three colours so that clears are common)
            cell = rng.choice(R.free_cells(layout, stacks))
            stacks, _ = R.place(layout, stacks, cell, S.sample_group(rng, COLORS[:3]), CLEAR)
        groups = tray(rng, COLORS[:3])
        best = _most_cleared(layout, stacks, groups)
        if best < CLEAR:
            continue
        checked += 1
        assert F.plan(layout, stacks, groups, CLEAR, left=best).cleared >= best
        assert F.plan(layout, stacks, groups, CLEAR, left=best + 1).cleared <= best  # (nothing better exists)
    assert checked >= 3
