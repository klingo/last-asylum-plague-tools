"""Game profiles: everything that differs between minigames of this kind (a hex board of stacked blocks, three groups
to place per turn).

A profile lives in `profiles/<name>/profile.json`: the lattice the board tiles sit on, the tray, the colour palette and
the rules' numbers. The code itself holds no game-specific numbers. All geometry is in canonical px: the game frame
rescaled to `canon_w` wide (the ADB frame of the 1080 x 1920 portrait game as it is).
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROFILES = HERE / "profiles"
DEFAULT_NAME = "joy_multiplied"


@dataclass(frozen=True)
class Profile:
    name: str
    dir: Path
    canon_w: int
    lattice: dict
    tile: dict
    tray: dict
    anchors: list  # points of the bottom event-item buttons: bright only on the board screen (not under a dialog)
    screens: dict  # name -> points of a dialog that tells it ("won": the Victory ribbon, "lost", "no_room"), shaped like `anchors`
    tile_colors: dict
    colors: dict  # name -> {"letter", "side", "face"}
    hsv: dict  # how a pixel is told to be a block colour whatever its shading (hue ranges)
    rules: dict
    progress: dict = field(default_factory=dict)  # where the score text "score/target" is read (box, white level, glyph size); its digits are in digits.json

    @property
    def clear_size(self) -> int:
        return int(self.rules["clear_size"])

    def letter(self, color: str) -> str:
        return self.colors[color]["letter"]

    def digits(self) -> dict[str, list]:
        """The bit rows of the characters of the score text ("0" to "9" and "/"), cut from recorded frames."""
        return json.loads((self.dir / "digits.json").read_text(encoding="utf-8"))


def available() -> list[str]:
    return sorted(p.name for p in PROFILES.iterdir() if (p / "profile.json").exists()) if PROFILES.exists() else []


def load(name: str = DEFAULT_NAME) -> Profile:
    folder = PROFILES / name
    path = folder / "profile.json"
    if not path.exists():
        raise SystemExit(f"no profile {name!r} (available: {', '.join(available()) or 'none'})")
    raw = json.loads(path.read_text(encoding="utf-8"))
    return Profile(
        name=name, dir=folder, canon_w=raw["canon_w"], lattice=raw["lattice"], tile=raw["tile"], tray=raw["tray"], anchors=raw["anchors"],
        screens=raw.get("screens", {}),
        tile_colors=raw["tile_colors"], colors=raw["colors"], hsv=raw["hsv"], rules=raw["rules"], progress=raw.get("progress", {}),
    )


def recordings_dir(name: str) -> Path:
    return HERE / "recordings" / name
