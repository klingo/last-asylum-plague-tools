"""Block Stacker vision: reads the board and the tray of a screenshot of the game (the portrait ADB frame).

Everything works in canonical px (the frame rescaled to the profile's `canon_w` wide). The numbers live in the profile.

The board is a hex lattice of flat-topped tiles: columns `pitch_x` apart, every other column half a `pitch_y` lower,
so the board's shape is whatever tiles are on the lattice (it changes per stage). A tile is empty, locked (a lock with
the score that opens it) or holds a stack of blocks. Stacks are drawn as columns of thin bands (`band` px per block)
with the top block's face on top, standing on the tile's base; a stack in a lower tile is drawn in front of the one
above it. That decides what can be read:

* The tray's groups stand free. Their side bands, bottom to top, are the blocks' colours (every colour has its own
  shade of side), so a group is read exactly: block count and the colour of every block.
* A board stack's lowest bands are hidden by the stack in front of it, but its top face is not: the face's colour
  is the top colour and where its top edge is says how many blocks are under it (`stack_top`). The layers below the
  top are not readable; the advisor keeps them from what it saw in the tray (`board.py`).
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

import game_profile as G

SIDE, FACE, EMPTY, LOCKED = "side", "face", "empty", "locked"
TILE_TOL = 18.0  # ... a tile's gray (empty or locked)
SIDE_TOL = 40.0  # a band of a group's side
ANCHOR_TOL = 30.0  # an anchor point of the board screen (RGB distance)


@dataclass(frozen=True)
class Group:
    """A block group of the tray: the colours of its blocks, bottom to top (a locked group is `locked`)."""

    colors: tuple[str, ...]
    locked: bool = False

    @property
    def top(self) -> str:
        return self.colors[-1]


@dataclass(frozen=True)
class Cell:
    """One tile of the board. `col` / `row` are lattice indices (row counts tiles down the column), `x` / `y` the
    tile's centre. A stack has its `top` colour and `n` blocks as far as they could be read (0 = not readable)."""

    col: int
    row: int
    x: int
    y: int
    kind: str  # "empty", "locked" or "stack"
    top: str | None = None
    n: int = 0


@dataclass(frozen=True)
class Frame:
    image: np.ndarray  # canonical frame
    cells: tuple[Cell, ...]
    tray: tuple[Group | None, ...]  # per slot: a group, or None (empty slot)


def canonical(img: np.ndarray, prof: G.Profile) -> np.ndarray:
    """The frame rescaled to the profile's width (unchanged for the 1080 px frame the profile was measured on)."""
    if img.shape[1] == prof.canon_w:
        return img
    scale = prof.canon_w / img.shape[1]
    return cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)


def rgb_at(img: np.ndarray, x: int, y: int) -> tuple[int, int, int]:
    h, w = img.shape[:2]
    if not (0 <= x < w and 0 <= y < h):
        return (0, 0, 0)
    b, g, r = img[y, x]
    return int(r), int(g), int(b)


def _dist(a: tuple[int, int, int], b) -> float:
    return float(((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2) ** 0.5)


def block_color(rgb: tuple[int, int, int], prof: G.Profile) -> str | None:
    """The block colour a pixel shows whatever its shading (faces are lit from above), None for a gray tile, the
    background, a highlight or an icon glyph (all of them are washed out). Colours of one hue (blue and cyan) are
    told apart by a whole face (`face_color`), not by a pixel: the rim light of a blue stack looks like cyan."""
    r, g, b = rgb
    h, s, v = cv2.cvtColor(np.uint8([[[b, g, r]]]), cv2.COLOR_BGR2HSV)[0, 0]
    hsv = prof.hsv
    if s < hsv["min_sat"] or v < hsv["min_val"]:
        return None
    hue = int(h) - 180 if h >= 150 else int(h)  # red wraps around 0
    for rule in hsv["ranges"]:
        lo, hi = rule["hue"]
        if lo <= hue <= hi:
            return rule["color"]
    return None


def face_color(img: np.ndarray, prof: G.Profile, name: str, x: int, y0: int, y1: int) -> str:
    """The colour of a face seen along x from y0 to y1 whose pixels read as `name`: for the colours that share a hue
    the median red value decides (cyan is much lighter than blue)."""
    for rule in prof.hsv["ranges"]:
        if rule["color"] == name and "alt" in rule:
            reds = [rgb_at(img, x, y)[0] for y in range(y0, y1)]
            return rule["alt"] if float(np.median(reds)) >= rule["alt_median_r"] else name
    return name


def tile_kind(rgb: tuple[int, int, int], prof: G.Profile) -> str | None:
    """"empty" or "locked" for a tile's gray, else None."""
    for kind in (EMPTY, LOCKED):
        if _dist(rgb, prof.tile_colors[kind]) <= TILE_TOL:
            return kind
    return None


def read_group(img: np.ndarray, prof: G.Profile, slot_x: int) -> Group | None:
    """The group standing in a tray slot, None for an empty slot (or one that cannot be read)."""
    tray, t = prof.tray, prof.tile
    x = slot_x + t["probe_dx"]
    y = tray["base_y"] - 6
    first = rgb_at(img, x, y)
    if _dist(first, prof.tile_colors[LOCKED]) <= TILE_TOL:
        return Group((), locked=True)
    colors: list[str] = []
    while y > tray["y0"]:
        rgb = rgb_at(img, x, y)
        sides = [(_dist(rgb, c[SIDE]), name) for name, c in prof.colors.items()]
        faces = [_dist(rgb, c[FACE]) for c in prof.colors.values()]
        d, name = min(sides)
        if d > SIDE_TOL or d > min(faces):
            break  # the top block's face (or the background above it)
        colors.append(name)
        y -= t["band"]
    if not colors or y > tray["base_y"] - 6 - t["band"] * 20:
        return Group(tuple(colors)) if colors else None
    return None  # a group of 20+ bands is not a group: something else is on screen


def read_tray(img: np.ndarray, prof: G.Profile) -> tuple[Group | None, ...]:
    return tuple(read_group(img, prof, x) for x in prof.tray["slots"])


RUN_DX = 25  # px: the middle one of the three places along a face's top edge where `stack_top` tests where the run starts
FACE_TESTS = (12, 20, 28, 36, 44)  # px below a face's top edge where its colour is tested (those a stack in front leaves visible)
MIN_TESTS = 2  # of them that must be visible and agree
MAX_BLOCKS = 14  # the tallest stack looked for (13 was seen; a face this high on the screen is hardly a stack)


SHADE_MARGIN = 10  # red values around the blue / cyan threshold that do not end a run (a face's shading)


def _run_start(img: np.ndarray, prof: G.Profile, x: int, y: int, name: str) -> int | None:
    """The top of the run of colour `name` going up from (x, y); None if (x, y) is not that colour. Blue and cyan are of one
    hue: their run also ends where the red value crosses the threshold between them (the edge between a cyan face and the
    dark blue stack above it, or a blue face under a cyan one)."""
    if block_color(rgb_at(img, x, y), prof) != name:
        return None
    pair = next((r["alt_median_r"] for r in prof.hsv["ranges"] if r["color"] == name and "alt" in r), None)
    cyan = pair is not None and rgb_at(img, x, y)[0] >= pair
    while y > 0 and block_color(rgb_at(img, x, y - 1), prof) == name:
        if pair is not None:
            red = rgb_at(img, x, y - 1)[0]
            if (cyan and red < pair - SHADE_MARGIN) or (not cyan and red > pair + SHADE_MARGIN):
                break
        y -= 1
    return y


def stack_top(img: np.ndarray, prof: G.Profile, cx: int, cy: int, covered_from: int | None = None) -> tuple[str, int] | None:
    """(top colour, number of blocks) of the stack on the tile centred at (cx, cy), None if it cannot be read.

    The top face of a stack of n blocks has its top edge at `cy - (face_h - base) - band * n`. For every n the face
    colour is tested at points below that edge (the face goes on for at least that far, which rules out the side bands
    of the stack behind) and the run of that colour must start at the edge, at three places along it (the icon glyph of a
    face above can end a run at the wrong height at one place, not at all three). The largest n that fits is the stack's:
    a smaller n puts the test lower in the face, where the icon glyph can end the run at a wrong place, while a larger n
    than the true one never fits (a face of one colour never touches another face of the same colour at rest: those merge).

    A stack in front (lower on the screen) hides the face from `covered_from` (its own top edge) down: the points
    below that are not tested, and an n with fewer than `MIN_TESTS` visible points does not count. Under the face the
    stack's side band of the same hue must follow (unless the stack in front covers it): a sliver of a stack peeking out
    from behind another one is not the top of a taller stack on the tile below."""
    t = prof.tile
    xs = (cx + t["probe_dx"], cx + RUN_DX, cx - t["probe_dx"])
    x = xs[0]
    for n in range(MAX_BLOCKS, 0, -1):
        top_edge = cy - (t["face_h"] - t["base"]) - t["band"] * n
        limit = covered_from if covered_from is not None else top_edge + 60
        offsets = [d for d in FACE_TESTS if top_edge + d < limit - 2]
        if len(offsets) < MIN_TESTS:
            continue
        name = block_color(rgb_at(img, x, top_edge + offsets[0]), prof)
        if name is None or any(block_color(rgb_at(img, x, top_edge + d), prof) != name for d in offsets[1:]):
            continue
        y0 = top_edge + offsets[0]
        starts = [_run_start(img, prof, px, y0, name) for px in xs]
        under = top_edge + t["face_h"] + 4  # just below the face: the stack's side band, of the same hue, unless covered
        side_ok = (covered_from is not None and under >= covered_from - 2) or block_color(rgb_at(img, x, under), prof) == name
        if side_ok and all(a is not None and abs(a - top_edge) <= 4 for a in starts):
            return face_color(img, prof, name, x, top_edge + offsets[0] - 4, top_edge + offsets[0] + 15), n
    return None


def lattice_cells(prof: G.Profile):
    """(col, row, x, y) of every lattice position of the board area."""
    lat = prof.lattice
    lo, hi = lat["cols"]
    for col in range(lo, hi + 1):
        x = lat["x0"] + lat["pitch_x"] * col
        y = lat["y0"] + (lat["pitch_y"] // 2) * (col % 2)
        row = 0
        while y <= lat["y_max"]:
            if y >= lat["y_min"]:
                yield col, row, x, y
            y += lat["pitch_y"]
            row += 1


PROBES = ((-40, -58), (40, -58), (-40, -52), (40, -52), (-25, -58), (25, -58))  # (dx, dy) from a tile's centre: points on
# its flat top edge, inside the tile and clear of the neighbours drawn over its corners and of a face's icon glyph


def read_board(img: np.ndarray, prof: G.Profile) -> tuple[Cell, ...]:
    """The tiles of the board: every lattice position that shows a tile (empty, locked or with a stack).

    A column is read from the bottom up: a stack hides what is behind it (the tiles above), so each stack is read with the
    top edge of the highest stack below it as the limit of what is visible, and a tile whose probes only show the stack in
    front of it (nothing readable of its own) is not a tile that can be seen, it is left out."""
    t = prof.tile
    columns: dict[int, list[tuple[int, int, int]]] = {}
    for col, row, x, y in lattice_cells(prof):
        columns.setdefault(col, []).append((row, x, y))
    cells = []
    for col, tiles in columns.items():
        in_front: int | None = None  # the top edge of the highest stack below the tile being read
        for row, x, y in sorted(tiles, reverse=True):
            rgbs = [rgb_at(img, x + dx, y + dy) for dx, dy in PROBES]
            colors = [c for c in (block_color(rgb, prof) for rgb in rgbs) if c is not None]
            kinds = [k for k in (tile_kind(rgb, prof) for rgb in rgbs) if k is not None]
            if colors:
                read = stack_top(img, prof, x, y, in_front)
                if read is None and in_front is not None and in_front <= y + PROBES[-1][1] + 14:  # (+14: the outline of a face reaches above its edge)
                    continue  # the probes only show the stack in front
                top, n = read if read else (face_color(img, prof, max(set(colors), key=colors.count), x - 40, y - 58, y - 30), 0)
                cells.append(Cell(col, row, x, y, "stack", top, n))
                if n:
                    edge = y - (t["face_h"] - t["base"]) - t["band"] * n
                    in_front = edge if in_front is None else min(in_front, edge)
            elif LOCKED in kinds:
                cells.append(Cell(col, row, x, y, "locked"))
            elif EMPTY in kinds:
                cells.append(Cell(col, row, x, y, "empty"))
    return tuple(sorted(cells, key=lambda c: (c.col, c.row)))


def read_result(img: np.ndarray, prof: G.Profile) -> str | None:
    """How the stage ended when the screenshot shows its result dialog ("won": Victory, Stage Cleared), else None. Only the
    results whose screen is in the profile are known: a lost stage shows another dialog nobody has recorded yet."""
    img = canonical(img, prof)
    for result, points in prof.result_screens.items():
        if all(_dist(rgb_at(img, a["x"], a["y"]), a["rgb"]) <= ANCHOR_TOL for a in points):
            return result
    return None


def read_frame(img: np.ndarray, prof: G.Profile) -> Frame | None:
    """The board and tray of a screenshot; None when no board is on screen (a menu, the result screen)."""
    img = canonical(img, prof)
    if any(_dist(rgb_at(img, a["x"], a["y"]), a["rgb"]) > ANCHOR_TOL for a in prof.anchors):
        return None  # not the board screen (a menu, the result dialog)
    cells = read_board(img, prof)
    if len(cells) < 5:
        return None
    return Frame(img, cells, read_tray(img, prof))
