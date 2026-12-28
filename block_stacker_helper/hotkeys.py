"""Global hotkeys while the advisor runs: F8 pauses / resumes auto-drag, F9 drags one step of the advice."""

from __future__ import annotations

import ctypes

VK_F8 = 0x77
VK_F9 = 0x78


def key_pressed(vk: int) -> bool:
    """Is the key held down right now, or was it pressed since the last look (a tap between two looks counts)? Works
    while another window has the focus."""
    return bool(ctypes.windll.user32.GetAsyncKeyState(vk) & 0x8001)
