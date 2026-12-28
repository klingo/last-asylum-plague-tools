"""Replays a recorded game through the rules model and measures how well it predicts what the game did.

The recording's screens go through a `track.Tracker` that never corrects its memory from the screen, so a wrong rule
shows as a growing mismatch (tiles whose top colour or block count differ from what the screen shows after each
placement). Run for every merge policy it tells which way the game merges (`main.py evaluate`).

The board starts empty (a stage start); a recording that starts mid-stage cannot be replayed from its first frame.
"""

from __future__ import annotations

from pathlib import Path

import cv2

import game_profile as G
import track as T
import vision as V

POLICIES = ("pure", "upper", "run", "tall", "few")  # the merge policies of `rules` that are measured


def load_frames(folder: Path, prof: G.Profile) -> list[tuple[str, V.Frame]]:
    out, origin = [], None
    for path in sorted(folder.glob("[0-9][0-9][0-9].png")):
        frame = V.read_frame(cv2.imread(str(path)), prof, origin)
        if frame is not None:
            out.append((path.stem, frame))
            origin = frame.origin  # (a screen without a tile in full view goes by the one before)
    return out


def replay(frames: list[tuple[str, V.Frame]], prof: G.Profile, policy: str) -> list[T.Step]:
    tracker = T.Tracker(prof, policy, resync=False)
    for _, frame in frames:
        tracker.update(frame)
    return tracker.steps


def compare_policies(folder: Path, prof: G.Profile, policies=POLICIES) -> dict[str, list[T.Step]]:
    frames = load_frames(folder, prof)
    return {p: replay(frames, prof, p) for p in policies}
