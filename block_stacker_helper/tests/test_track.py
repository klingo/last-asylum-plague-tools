"""The tracker's memory of the board, on the recorded Stage 4 (skipped without `recordings/`)."""

import pytest

import cv2
import conftest
import replay
import track as T
import vision as V


@pytest.fixture(scope="module")
def frames():
    import game_profile as G

    if not conftest.RECORDING.exists():
        pytest.skip("recordings/ is not on this machine")
    return replay.load_frames(conftest.RECORDING, G.load())


def test_the_merge_rule_predicts_the_recorded_game_for_a_long_stretch(prof, frames):
    steps = replay.replay(frames, prof, "pure")
    clean = next((i for i, s in enumerate(steps) if s.mismatch >= 2), len(steps))
    assert len(steps) >= 50 and clean >= 20


def test_the_chosen_policy_fits_best(prof, frames):
    def clean(policy):
        steps = replay.replay(frames, prof, policy)
        return next((i for i, s in enumerate(steps) if s.mismatch >= 2), len(steps))

    assert clean("pure") == max(clean(p) for p in replay.POLICIES)


def test_the_tracker_follows_the_stage_and_resyncs(prof, frames):
    tracker = T.Tracker(prof)
    rested = [tracker.update(f) for _, f in frames]
    assert any(rested) and tracker.steps
    assert tracker.layout is not None and len(tracker.stacks) == tracker.layout.size


def test_a_different_board_starts_a_new_stage(prof, frames):
    tracker = T.Tracker(prof)
    tracker.update(frames[0][1])
    assert tracker.rested and tracker.layout.size == 21
    far = V.Frame(frames[0][1].image, tuple(V.Cell(9, r, 100 + 150 * r, 600, "empty") for r in range(4)), frames[0][1].tray)
    tracker.update(far)
    assert tracker.layout.size == 4


def test_a_block_in_flight_over_the_board_does_not_start_a_new_stage(prof):
    """A block flying over the middle of a ring is read as a stack on a place that is no tile: the memory of the board must
    survive that (it was thrown away, and the advisor then distrusted its own memory for a turn)."""
    def cell(col, row, kind="empty", color=None, n=0):
        return V.Cell(col, row, 240 + 150 * col, 569 + 150 * row + 75 * (col % 2), kind, color, n)

    ring = [cell(c, r) for c in range(3) for r in range(3) if (c, r) != (1, 1)]
    tracker = T.Tracker(prof)
    assert tracker.update(V.Frame(None, tuple(ring), ()))
    stage = tracker.base
    tracker.update(V.Frame(None, tuple(ring + [cell(1, 1, "stack", "orange", 0)]), ()), force=True)
    assert tracker.base is stage and tracker.layout.size == 8  # one stray stack: the same stage
    tracker.update(V.Frame(None, tuple(ring + [cell(1, 1, "empty")]), ()))
    assert tracker.base is not stage and tracker.layout.size == 9  # a tile that was never there: another stage
    stage = tracker.base
    tracker.update(V.Frame(None, tuple(ring + [cell(1, 1, "empty"), cell(5, 1, "stack", "red", 3), cell(5, 2, "stack", "red", 3)]), ()),
                   force=True)
    assert tracker.base is not stage  # two strays: another stage


def test_a_stack_of_unreadable_height_takes_its_height_from_the_memory(prof):
    """One stack the picture does not give up must not keep the advisor waiting (it did for minutes, and auto-drag with it):
    when the memory, after the placement of the groups that left the tray, has a stack there with the same top colour, the
    board is taken in as it is."""
    def cell(col, row, color=None, n=0):
        return V.Cell(col, row, 240 + 150 * col, 569 + 150 * row + 75 * (col % 2), "stack" if color else "empty", color, n)

    ring = [cell(c, r) for c in range(3) for r in range(3) if (c, r) != (1, 1)]
    ring[0] = cell(0, 0, "red", 3)
    tracker = T.Tracker(prof)
    group = V.Group(("green",) * 2)
    assert tracker.update(V.Frame(None, tuple(ring), (group, None, None)))
    unreadable = [cell(0, 0, "red", 0), cell(0, 1, "green", 2)] + ring[2:]
    assert tracker.update(V.Frame(None, tuple(unreadable), (None, None, None)))  # the group is on the board, the red stack not readable
    assert tracker.stacks[0] == ("red",) * 3 and tracker.stacks[1] == ("green",) * 2 and not tracker.guessed
    other = [cell(0, 0, "blue", 0), cell(0, 1, "green", 2)] + ring[2:]  # another colour than the memory's: not the same stack
    assert not tracker.update(V.Frame(None, tuple(other), (None, None, None)))
    assert not tracker.update(V.Frame(None, tuple([cell(0, 0, "red", 0), cell(0, 1, "red", 2)] + ring[2:]), (None, None, None)))  # a merge
    assert tracker.update(V.Frame(None, tuple(other), (None, None, None)), force=True) and tracker.guessed


def test_mid_animation_screens_are_not_at_rest(prof):
    def stack(col, row, color, n):
        return V.Cell(col, row, 240 + 150 * col, 569 + 150 * row + 75 * (col % 2), "stack", color, n)

    two_reds = V.Frame(None, (stack(0, 0, "red", 3), stack(0, 1, "red", 2)), ())
    assert not T.at_rest(two_reds)  # touching stacks with the same top: a merge is under way
    assert not T.at_rest(V.Frame(None, (stack(0, 0, "red", 0),), ()))  # a stack whose height could not be read
    assert T.at_rest(V.Frame(None, (stack(0, 0, "red", 3), stack(0, 1, "blue", 2)), ()))
    assert T.at_rest(V.Frame(None, (stack(0, 0, "red", 12),), ()))  # ten or more blocks of mixed colours are a stack like any
    assert T.rest_problems(two_reds) == ["touching red stacks at (0,0) and (0,1)"]  # (what the stuck message tells the player)
    assert T.rest_problems(V.Frame(None, (stack(2, 1, "blue", 0),), ())) == ["blue stack at (2,1) of unreadable height"]


def test_which_groups_left_the_tray():
    a, b, c = V.Group(("red",)), V.Group(("blue", "blue")), V.Group(("green",))
    assert T.left_the_tray((a, b, c), (a, None, c)) == [b]
    assert T.left_the_tray((a, b, c), (c, a, b)) == []  # the same groups, shifted


def test_a_still_screen_that_never_looks_at_rest_is_taken_in_by_force(prof, frames):
    """A misread stack made a still board look like a merge in progress and the advisor waited for ever."""
    stuck = V.read_frame(cv2.imread(str(conftest.RECORDING / "038.png")), prof)  # ten of a colour on a tile
    tracker = T.Tracker(prof)
    tracker.update(frames[0][1])
    assert not tracker.update(stuck) and not tracker.guessed
    assert tracker.update(stuck, force=True) and tracker.guessed
    assert tracker.update(frames[0][1]) and not tracker.guessed  # a board at rest again: sure again
