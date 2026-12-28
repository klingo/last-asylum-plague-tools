"""Shared test setup: the tool's folder on the import path, and the recorded stage the vision tests read."""

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import game_profile as G  # noqa: E402

FIXTURES = ROOT / "tests" / "fixtures"  # screens of Stage 5, each one a board that was once misread
STAGE_5 = FIXTURES / "stage5_green_under_yellow.png"  # 0/400, a tall stack under another
RECORDING = ROOT / "recordings" / "joy_multiplied" / "20261228-171114"  # Stage 4, won, no event items used


@pytest.fixture(scope="session")
def prof():
    return G.load()


@pytest.fixture
def recorded():
    """A frame of the recorded stage by number (a test skips itself when `recordings/` is not on this machine)."""
    import cv2

    def read(n: int):
        path = RECORDING / f"{n:03d}.png"
        if not path.exists():
            pytest.skip("recordings/ is not on this machine")
        return cv2.imread(str(path))

    return read
