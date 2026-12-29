"""Global hotkeys while the advisor runs: F8 pauses / resumes auto-drag, F9 drags one step of the advice.

A key is registered with Windows (`RegisterHotKey`, on a thread of its own that waits for the messages), so a tap is never
missed however busy the advisor is, and whichever window has the focus. When another program already holds the key the
registration fails; `Hotkeys.pressed` then looks at the key's state instead (`key_pressed`), where a quick tap between two
looks can still be lost: `registered` tells which it is so the advisor can say so.
"""

from __future__ import annotations

import ctypes
import ctypes.wintypes
import threading
from types import SimpleNamespace

VK_F8 = 0x77
VK_F9 = 0x78
WM_HOTKEY, WM_QUIT = 0x0312, 0x0012
MOD_NOREPEAT = 0x4000  # a held key does not repeat


def key_pressed(vk: int) -> bool:
    """Is the key held down right now, or was it pressed since the last look (a tap between two looks counts)? Works
    while another window has the focus."""
    return bool(ctypes.windll.user32.GetAsyncKeyState(vk) & 0x8001)


class Hotkeys:
    """The keys `vks` as global hotkeys. `api` (user32 and kernel32) is the Windows API, replaceable for the tests."""

    def __init__(self, vks, api: SimpleNamespace | None = None):
        self.api = api or SimpleNamespace(user32=ctypes.windll.user32, kernel32=ctypes.windll.kernel32)
        self.registered = {vk: False for vk in vks}  # key -> Windows gave it to us
        self._taps = {vk: 0 for vk in vks}
        self._held = {vk: False for vk in vks}  # (the polling fallback's last look)
        self._lock = threading.Lock()
        self._ready = threading.Event()
        self._thread_id = 0
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()
        self._ready.wait(5)

    def _loop(self) -> None:
        user32 = self.api.user32
        self._thread_id = self.api.kernel32.GetCurrentThreadId()
        for vk in self.registered:
            self.registered[vk] = bool(user32.RegisterHotKey(None, vk, MOD_NOREPEAT, vk))
        self._ready.set()
        msg = ctypes.wintypes.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            if msg.message == WM_HOTKEY:
                with self._lock:
                    self._taps[msg.wParam] = self._taps.get(msg.wParam, 0) + 1
        for vk, ok in self.registered.items():
            if ok:
                user32.UnregisterHotKey(None, vk)

    def pressed(self, vk: int) -> bool:
        """Was the key tapped since the last call?"""
        if self.registered.get(vk):
            with self._lock:
                taps, self._taps[vk] = self._taps[vk], 0
            return taps > 0
        down = key_pressed(vk)
        edge = down and not self._held.get(vk, False)
        self._held[vk] = down
        return edge

    def close(self) -> None:
        """Gives the keys back."""
        if self._thread_id:
            self.api.user32.PostThreadMessageW(self._thread_id, WM_QUIT, 0, 0)
        self._thread.join(2)
