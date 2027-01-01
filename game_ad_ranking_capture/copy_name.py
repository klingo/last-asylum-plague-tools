"""A player's exact name from the game itself, for the cards the OCR cannot read for certain.

A tap on a card's portrait opens "Doctor Info"; its three dots open "User Profile", which shows the username with a Copy
button, and the game puts the real name (every character, also the ones its font draws as squares) on the Android
clipboard, which `device.clipboard` reads. Both overlays are closed again with their X; the Rank screen is back as it
was (the list does not move). Every step is checked against the screen the OCR sees: a portrait that opens nothing, a
profile that has no username or a Copy that leaves the clipboard as it was only cost the name (`copy` returns None and
the OCR's reading stays); a screen that is none of the expected ones, or overlays that do not close, raise
`NavigationError`, since the scan must not go on tapping on top of them. A name equal to what the clipboard held before
is no answer (the game's usernames are unique): the Copy is pressed once more, then given up. BlueStacks shares the
Windows clipboard with Android, so text copied on the computer meanwhile can replace the name: a text that cannot be a
username (longer than the game allows, or with a space) or that does not fit the username the profile screen itself
shows (`consistent`) is no answer either, and the Copy is pressed again. A Stop does nothing more (`device.Stopped`):
the cards stay open, to be closed by hand.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Callable

import numpy as np

import config as C
from namematch import fold, is_subsequence
from ocr import Word
from screens import NavigationError, Screen, identify

MAX_CLOSES = 4  # taps on an X before the overlays count as stuck
MAX_NAME = 20  # characters: the longest of 359 known usernames has 16, none has a space


def readable(char: str) -> bool:
    """A letter or digit of the scripts the OCR reads (Latin, Cyrillic)."""
    return char.isascii() or unicodedata.name(char, "").startswith("CYRILLIC")


def consistent(shown: str, copied: str) -> bool:
    """Whether `copied` can be the name the screen shows as `shown` (the OCR's reading of the username line, which the
    game's font draws with squares for characters it lacks): the letters the OCR saw are in it in that order (or the
    other way round: the OCR saw more than there is). Where the OCR saw no letter at all, the name is made of
    symbols or of scripts it cannot read, and has no letter of the Latin alphabet in it. A name with no letter or digit
    the OCR can read at all (Hangul, Chinese, symbols) is consistent with any reading: the OCR sees such a line as
    bars and brackets (`()||`, which folds to `ii`), and comparing that with the name refused the right one."""
    seen, real = fold(shown), fold(copied)
    if not seen:
        return not any(c.isascii() and c.isalpha() for c in copied)
    if not any(readable(c) for c in real):
        return True
    return is_subsequence(seen, real) or is_subsequence(real, seen)


class NameCopier:
    def __init__(self, device, ocr, progress: Callable[[str], None] = print, secondary=None):
        self.device, self.ocr, self.progress = device, ocr, progress
        self.username_ocr = secondary or ocr  # the Cyrillic engine reads Latin too: it reads the username line

    def look(self) -> tuple[np.ndarray, list[Word], Screen]:
        frame = self.device.settled()
        words = self.ocr.read(frame)
        return frame, words, identify(words, frame.shape[0])

    def copy(self, frame: np.ndarray, cy: float) -> str | None:
        """The name of the card whose centre line is `cy` in `frame` (the Rank screen), None if it could not be
        copied."""
        height, width = frame.shape[:2]
        before = self.device.clipboard()
        name = None
        self.device.tap(C.PORTRAIT_X * width, cy)
        frame, words, screen = self.look()
        if screen is Screen.DOCTOR_INFO:
            self.device.tap(C.PROFILE_DOTS[0] * width, C.PROFILE_DOTS[1] * height)
            frame, words, screen = self.look()
        if screen is Screen.USER_PROFILE:
            name = self.press_copy(frame, words, before)
        self.close(frame, words, screen)
        return name

    def press_copy(self, frame: np.ndarray, words: list[Word], before: str | None) -> str | None:
        height, width = frame.shape[:2]
        button = next((word for word in words if word.text.strip().lower() == "copy"), None)
        x, y = (button.cx, button.cy) if button else (C.PROFILE_COPY[0] * width, C.PROFILE_COPY[1] * height)
        line = self.username_ocr.read(frame, C.PROFILE_NAME_REGION)
        shown = "".join(word.text for word in sorted(line, key=lambda word: word.x0))
        for _ in range(2):
            self.device.tap(x, y)
            text = (self.device.clipboard() or "").strip()
            plain = text and not any(c.isspace() for c in text) and len(text) <= MAX_NAME
            if plain and text != before and consistent(shown, text):
                return text
        return None

    def close(self, frame: np.ndarray, words: list[Word], screen: Screen) -> None:
        """Closes whatever of the two overlays is open (from the screen just seen), until the Rank screen shows."""
        for _ in range(MAX_CLOSES):
            if screen is Screen.RANK:
                return
            heading = next((w for w in words if w.text.strip().lower() in ("doctor info", "user profile")), None)
            if screen not in (Screen.DOCTOR_INFO, Screen.USER_PROFILE) or heading is None:
                raise NavigationError(f"The game shows {screen.value} after a player's card was opened.")
            self.device.tap(C.OVERLAY_CLOSE_X * frame.shape[1], heading.cy)
            frame, words, screen = self.look()
        if screen is not Screen.RANK:
            raise NavigationError("A player's card could not be closed.")
