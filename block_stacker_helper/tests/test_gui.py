"""The launcher window: the commands its buttons run, its summaries, and that it builds."""

import json
import sys
from pathlib import Path

import numpy as np
import pytest

import benchmark
import capture as C
import game_profile as G
import gui


def test_launcher_buttons_build_the_right_commands():
    run = gui.build_command("run", "joy_multiplied", serial="127.0.0.1:5555", auto_drag=True)
    assert run[0] == sys.executable and run[3:] == ["--profile", "joy_multiplied", "run", "--serial", "127.0.0.1:5555", "--auto-drag"]
    plain = gui.build_command("run", "p", serial="", record=False)
    assert "--auto-drag" not in plain and plain[-1] == "--no-record" and plain[-3:-1] == ["--serial", C.DEFAULT_SERIAL]
    assert gui.build_command("record", "p", serial="")[-2:] == ["--serial", C.DEFAULT_SERIAL]
    assert gui.build_command("evaluate", "p")[-1] == "evaluate"
    assert gui.build_command("benchmark", "p")[-1] == "benchmark"
    assert gui.build_command("analyze", "p", image="a.png", out="b.png")[-4:] == ["--image", "a.png", "--out", "b.png"]


def test_the_icon_and_main_exist_and_every_tip_is_used():
    assert gui.ICON.exists() and gui.MAIN.exists()
    source = Path(gui.__file__).read_text(encoding="utf-8")
    assert all(source.count(f'"{key}"') >= 2 for key in gui.TIPS)  # defined once, attached to a button at least once


def test_describe_screen(prof, recorded):
    assert "no game board" in gui.describe_screen(np.full((1920, 1080, 3), 40, np.uint8), "joy_multiplied").lower()
    assert "21 tiles" in gui.describe_screen(recorded(19), "joy_multiplied")


def test_the_recordings_summary(tmp_path, monkeypatch):
    monkeypatch.setattr(G, "HERE", tmp_path)
    assert gui.recordings_summary("joy_multiplied").startswith("No recordings yet")
    for name, frames, result in (("a", 3, "won"), ("b", 2, None), ("d", 1, "lost")):
        folder = tmp_path / "recordings" / "joy_multiplied" / name
        folder.mkdir(parents=True)
        (folder / "game.json").write_text(json.dumps({"frames": [{}] * frames, **({"result": result} if result else {})}), encoding="utf-8")
    broken = tmp_path / "recordings" / "joy_multiplied" / "c"
    broken.mkdir()
    (broken / "game.json").write_text("{", encoding="utf-8")  # a recording cut off while being written
    assert gui.recordings_summary("joy_multiplied") == "3 recorded stages (1 won, 2 lost), 6 boards."  # (no Victory screen: lost)


def test_the_solver_summary_reads_the_last_benchmark(tmp_path, monkeypatch):
    monkeypatch.setattr(benchmark, "RESULT_FILE", tmp_path / "benchmark_result.json")
    assert "not tested yet" in benchmark.summary()
    benchmark.RESULT_FILE.write_text(json.dumps({"games": 100, "date": "2026-12-28", "won": {"Stage 4": 90, "Stage 6": 40}}), encoding="utf-8")
    text = benchmark.summary()
    assert "Stage 4: 90% won" in text and "Stage 6: 40% won" in text and "100 games each, tested 2026-12-28" in text
    assert gui.solver_summary() == text


def test_the_window_builds():
    import tkinter as tk

    try:
        root = tk.Tk()
    except tk.TclError:
        pytest.skip("Tk cannot start here")
    root.withdraw()
    try:
        launcher = gui.Launcher(root)
        assert launcher.status.get() == "Idle" and launcher.profile.get() == G.DEFAULT_NAME
        launcher.write("hello\n")
        root.update()
    finally:
        root.destroy()
