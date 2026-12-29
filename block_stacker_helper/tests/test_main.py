"""The command line: `analyze` on screenshots."""

from argparse import Namespace

import cv2
import numpy as np

import main as M


def run_analyze(image, out=None):
    return M.cmd_analyze(Namespace(profile="joy_multiplied", image=str(image), out=str(out) if out else None))


def test_analyze_writes_an_annotated_screenshot(recorded, tmp_path, capsys):
    shot = tmp_path / "board.png"
    cv2.imwrite(str(shot), recorded(19))
    out = tmp_path / "annotated.png"
    assert run_analyze(shot, out) == 0 and out.exists()
    assert "free tiles" in capsys.readouterr().out
    assert cv2.imread(str(out)).shape == recorded(19).shape


def test_analyze_says_when_the_board_is_still_moving(recorded, tmp_path, capsys):
    shot = tmp_path / "moving.png"
    cv2.imwrite(str(shot), recorded(38))  # ten of a colour stand on a tile, about to clear
    assert run_analyze(shot) == 1 and "not at rest" in capsys.readouterr().out


def test_analyze_says_when_there_is_no_board(tmp_path, capsys):
    shot = tmp_path / "blank.png"
    cv2.imwrite(str(shot), np.full((1920, 1080, 3), 40, np.uint8))
    assert run_analyze(shot) == 1 and "no game board" in capsys.readouterr().out
    assert run_analyze(tmp_path / "missing.png") == 1 and "cannot read" in capsys.readouterr().out


def test_a_key_tapped_between_two_looks_counts_as_pressed(monkeypatch):
    from types import SimpleNamespace

    import hotkeys

    def fake(state):
        return SimpleNamespace(windll=SimpleNamespace(user32=SimpleNamespace(GetAsyncKeyState=lambda vk: state)))

    for state, expected in ((0x8000, True), (0x0001, True), (0x8001, True), (0, False)):
        monkeypatch.setattr(hotkeys, "ctypes", fake(state))
        assert hotkeys.key_pressed(hotkeys.VK_F9) is expected
    assert hotkeys.VK_F9 == hotkeys.VK_F8 + 1


def test_a_hotkey_registered_with_windows_sees_every_tap_and_one_held_elsewhere_is_polled(monkeypatch):
    import queue
    import time
    from types import SimpleNamespace

    import hotkeys

    messages = queue.Queue()
    given_back = []

    class User32:
        def RegisterHotKey(self, hwnd, key_id, modifiers, vk):
            return vk == hotkeys.VK_F9  # (F8 is held by another program)

        def GetMessageW(self, ref, *rest):
            tapped = messages.get()
            if tapped is None:
                return 0
            ref._obj.message, ref._obj.wParam = hotkeys.WM_HOTKEY, tapped
            return 1

        def UnregisterHotKey(self, hwnd, key_id):
            given_back.append(key_id)

        def PostThreadMessageW(self, thread, message, w, l):
            messages.put(None)

    keys = hotkeys.Hotkeys((hotkeys.VK_F8, hotkeys.VK_F9), SimpleNamespace(user32=User32(), kernel32=SimpleNamespace(GetCurrentThreadId=lambda: 7)))
    assert keys.registered == {hotkeys.VK_F8: False, hotkeys.VK_F9: True}
    assert not keys.pressed(hotkeys.VK_F9)
    messages.put(hotkeys.VK_F9)
    for _ in range(100):  # (the thread picks the message up)
        if keys.pressed(hotkeys.VK_F9):
            break
        time.sleep(0.02)
    else:
        raise AssertionError("the tap was not seen")
    assert not keys.pressed(hotkeys.VK_F9)  # (one tap, counted once)
    looks = iter([True, True, False, True])  # F8: pressed, still held, released, pressed again
    monkeypatch.setattr(hotkeys, "key_pressed", lambda vk: next(looks))
    assert [keys.pressed(hotkeys.VK_F8) for _ in range(4)] == [True, False, False, True]
    keys.close()
    assert given_back == [hotkeys.VK_F9]
