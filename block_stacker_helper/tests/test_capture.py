"""Frame capture, drags and the recorder (no emulator needed)."""

import struct
import sys

import numpy as np
import pytest

import capture as C
import game_profile as G
import recorder


def _screencap(img_rgba: np.ndarray, fmt: int = 1, header: int = 12) -> bytes:
    h, w = img_rgba.shape[:2]
    head = struct.pack("<III", w, h, fmt) + (b"\0\0\0\0" if header == 16 else b"")
    return head + img_rgba.tobytes()


@pytest.mark.parametrize("header", [12, 16])
def test_parse_screencap(header):
    rgba = np.zeros((3, 4, 4), np.uint8)
    rgba[..., 0], rgba[..., 1], rgba[..., 2], rgba[..., 3] = 10, 20, 30, 255  # R, G, B, A
    bgr = C.parse_screencap(_screencap(rgba, header=header))
    assert bgr.shape == (3, 4, 3) and tuple(bgr[0, 0]) == (30, 20, 10)
    with pytest.raises(ValueError):
        C.parse_screencap(_screencap(rgba)[:-5])


def test_black_bars_are_cropped():
    img = np.zeros((100, 200, 3), np.uint8)
    img[10:90, 60:140] = 120  # a portrait picture in the middle of a landscape screen
    assert C.content_box(img) == (60, 10, 140, 90)


def test_finds_the_game_inside_an_emulator_window():
    """The overlay must sit exactly on the game: locate a frame shown scaled down inside a window with a toolbar."""
    import cv2

    rng = np.random.default_rng(1)
    frame = cv2.GaussianBlur(rng.integers(0, 255, (480, 270, 3), dtype=np.uint8), (0, 0), 3)
    window = np.full((420, 300, 3), 30, np.uint8)
    window[26:410, 40:256] = cv2.resize(frame, (216, 384), interpolation=cv2.INTER_AREA)
    score, (x0, y0, x1, y1) = C.find_in(window, frame)
    assert score > 0.9
    assert abs(x0 - 40) <= 2 and abs(y0 - 26) <= 2 and abs((x1 - x0) - 216) <= 3 and abs((y1 - y0) - 384) <= 3


def test_check_adb_reports_success_and_failure(monkeypatch):
    class Works:
        adb = "adb.exe"

        def __init__(self, serial, adb=None):
            pass

        def grab(self):
            return np.zeros((1920, 1080, 3), np.uint8)

    monkeypatch.setattr(C, "AdbCapture", Works)
    ok, msg = C.check_adb("127.0.0.1:5555", board=lambda img: "board says hi")
    assert ok and "1080x1920" in msg and msg.endswith("board says hi")

    def refuses(serial, adb=None):
        raise RuntimeError("adb could not connect")

    monkeypatch.setattr(C, "AdbCapture", refuses)
    ok, msg = C.check_adb("127.0.0.1:5599")
    assert not ok and "Android Debug Bridge" in msg


def _bare_adb(monkeypatch, results, box=None):
    """An AdbCapture without a device: `_run` answers screencaps from `results` (bytes, or an exception to raise)."""
    cap = object.__new__(C.AdbCapture)
    cap.adb, cap.serial, cap.box = "adb", "127.0.0.1:5555", box
    calls = []

    def run(*args, device=True, timeout=15):
        calls.append(args)
        if args[:2] == ("exec-out", "screencap"):
            r = results.pop(0)
            if isinstance(r, Exception):
                raise r
            return r
        return b"connected"

    monkeypatch.setattr(cap, "_run", run)
    return cap, calls


def test_a_drag_is_an_adb_swipe_in_device_coordinates(monkeypatch):
    cap, calls = _bare_adb(monkeypatch, [], box=(10, 20, 1090, 1940))  # the picture sits 10 px right, 20 px down
    assert cap.drag(310, 1478, 240, 569.4, ms=300)
    assert calls[-1] == ("shell", "input", "swipe", "320", "1498", "250", "589", "300")


def test_a_failed_drag_reconnects_and_says_so(monkeypatch):
    import subprocess

    cap, calls = _bare_adb(monkeypatch, [])
    monkeypatch.setattr(cap, "_run", lambda *a, **k: (_ for _ in ()).throw(subprocess.TimeoutExpired("adb", 5)))
    monkeypatch.setattr(cap, "reconnect", lambda restart_server=False: calls.append("reconnect"))
    assert cap.drag(1, 2, 3, 4) is False and calls == ["reconnect"]


def test_a_stalled_screencap_reconnects_and_retries(monkeypatch):
    import subprocess

    good = _screencap(np.full((4, 3, 4), 200, np.uint8))
    stall = subprocess.TimeoutExpired("adb", 6)
    cap, calls = _bare_adb(monkeypatch, [stall, good])
    assert cap.grab().shape == (4, 3, 3)
    assert ("disconnect", "127.0.0.1:5555") in calls and ("connect", "127.0.0.1:5555") in calls

    cap, calls = _bare_adb(monkeypatch, [stall, RuntimeError("closed"), stall])
    with pytest.raises(C.DeviceUnavailable):
        cap.grab()
    assert ("kill-server",) in calls  # the last attempt restarts adb itself


class FakeSource:
    def __init__(self, frames):
        self.frames = list(frames)

    def grab(self):
        if not self.frames:
            raise KeyboardInterrupt  # the player stops recording
        frame = self.frames.pop(0)
        if isinstance(frame, Exception):
            raise frame
        return frame

    def describe(self):
        return "fake"


def board(v):
    img = np.full((340, 190, 3), 40, np.uint8)
    img[100:200, 50:150] = v
    return img


def test_recorder_keeps_each_settled_board_once(tmp_path):
    a, moving, b, c = board(200), board(120), board(90), board(250)
    frames = recorder.record(FakeSource([a, a, a, moving, b, b, b, b, c, c]), tmp_path, sleep=lambda s: None, on_save=lambda e: None)
    assert [f["file"] for f in frames] == ["000.png", "001.png", "002.png"]  # a, b, c; the moving frame is skipped
    assert (tmp_path / "002.png").exists() and (tmp_path / "game.json").exists()
    assert "change" in frames[1] and frames[1]["size"] == [190, 340]


def test_a_briefly_locked_game_json_does_not_stop_the_recording(tmp_path, monkeypatch):
    import os

    real_replace, calls = os.replace, {"n": 0}

    def flaky_replace(src, dst):
        calls["n"] += 1
        if calls["n"] <= 2:
            raise OSError(22, "Invalid argument")
        return real_replace(src, dst)

    monkeypatch.setattr(recorder.os, "replace", flaky_replace)
    monkeypatch.setattr(recorder.time, "sleep", lambda s: None)
    assert recorder.write_json(tmp_path / "game.json", {"frames": [1]})  # third try works

    monkeypatch.setattr(recorder, "write_json", lambda path, data, tries=6: False)  # never works
    notes = []
    frames = recorder.record(FakeSource([board(40)] * 3), tmp_path / "rec", sleep=lambda s: None, on_save=notes.append)
    assert [f["file"] for f in frames] == ["000.png"]  # kept recording, the frame is there
    assert any("could not write" in n.get("note", "") for n in notes)


def test_the_recorder_waits_for_a_silent_device_and_carries_on(tmp_path):
    silent = C.DeviceUnavailable("no frame")
    events = []
    frames = recorder.record(FakeSource([board(200), board(200), silent, silent, silent, board(90), board(90), board(90)]), tmp_path,
                             sleep=lambda s: None, on_save=lambda e: None, on_event=events.append)
    assert [f["file"] for f in frames] == ["000.png", "001.png"]  # both boards, despite the outage
    assert len(events) == 2 and "not responding" in events[0] and "back" in events[1]


def test_the_advisor_records_each_stage_into_its_own_folder(tmp_path):
    rec = recorder.AutoRecorder(tmp_path, "test", {"profile": "p"}, on_event=lambda m: None)
    for img in (board(200), board(200), board(90), board(90)):
        rec.feed(img)
    rec.new_game()
    for img in (board(250), board(250)):
        rec.feed(img)
    rec.close()
    folders = sorted(tmp_path.iterdir())
    assert len(folders) == 2
    assert sorted(p.name for p in folders[0].glob("*.png")) == ["000.png", "001.png"]
    assert sorted(p.name for p in folders[1].glob("*.png")) == ["000.png"]
    assert (folders[1] / "game.json").exists()
    rec.close()  # closing twice is harmless


def test_each_stage_keeps_what_the_advisor_printed_while_it_was_recorded(tmp_path, capsys):
    log = recorder.LogSink()
    log.tee()
    try:
        print("start-up line")  # (before any folder exists: held back)
        rec = recorder.AutoRecorder(tmp_path, "test", {"profile": "p"}, on_event=print, log=log)
        for img in (board(200), board(200)):
            rec.feed(img)
        print("a drag")
        rec.new_game()
        print("between two stages")
        for img in (board(250), board(250)):
            rec.feed(img)
        sys.stderr.write("a traceback\n")
        rec.close()
    finally:
        log.untee()
    first, second = (f / "advisor.log" for f in sorted(tmp_path.iterdir()))
    text = first.read_text(encoding="utf-8")
    assert text.startswith("start-up line\nrecording this game to ") and "a drag" in text and "recorded " in text
    assert "between two stages" not in text
    assert second.read_text(encoding="utf-8").startswith("between two stages\nrecording this game to ")  # held back for the next stage
    assert "a traceback" in second.read_text(encoding="utf-8")
    assert "a drag" in capsys.readouterr().out  # the console still gets everything
    assert not isinstance(sys.stdout, recorder._Tee)


def test_a_log_sink_survives_a_folder_that_cannot_be_written(tmp_path):
    log = recorder.LogSink()
    blocked = tmp_path / "file"
    blocked.write_text("x")
    log.attach(blocked / "advisor.log")  # a folder cannot be made below a file
    log.write("still fine")
    log.detach()


def test_the_profile_and_its_recordings_folder():
    p = G.load()
    assert G.available() == ["joy_multiplied"] and p.clear_size == 10 and p.letter("red") == "R"
    assert G.recordings_dir("joy_multiplied").name == "joy_multiplied" and G.recordings_dir("joy_multiplied").parent.name == "recordings"
    with pytest.raises(SystemExit):
        G.load("nonexistent")


def test_the_result_of_a_stage_is_written_into_its_recording(tmp_path):
    rec = recorder.AutoRecorder(tmp_path, "test", {"profile": "p"}, on_event=lambda m: None)
    for img in (board(200), board(200), board(90), board(90)):
        rec.feed(img)
    rec.result = "won"
    rec.new_game()
    folder = next(tmp_path.iterdir())
    import json

    assert json.loads((folder / "game.json").read_text(encoding="utf-8"))["result"] == "won"
    assert rec.result is None  # the next stage starts without one
    rec.feed(board(250))
    rec.close()
    assert json.loads((sorted(tmp_path.iterdir())[1] / "game.json").read_text(encoding="utf-8"))["result"] == "lost"  # (no Victory screen seen)
