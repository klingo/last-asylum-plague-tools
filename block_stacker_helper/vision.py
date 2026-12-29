"""Block Stacker vision: reads the board and the tray of a screenshot of the game (the portrait ADB frame).

Everything works in canonical px (the frame rescaled to the profile's `canon_w` wide). The numbers live in the profile.

The board is a hex lattice of flat-topped tiles: columns `pitch_x` apart, every other column half a `pitch_y` lower,
so the board's shape is whatever tiles are on the lattice (it changes per stage, and so does where the lattice sits by a
few pixels: `find_origin` measures it from the empty tiles). A tile is empty, locked (a lock with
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

import math

import cv2
import numpy as np

import game_profile as G

SIDE, FACE, EMPTY, LOCKED = "side", "face", "empty", "locked"
TILE_TOL = 18.0  # ... a tile's gray (empty or locked)
SIDE_TOL = 40.0  # a band of a group's side
DARK_SIDE_TOL = 60.0  # ... a shaded one (the group's bottom band), when it is also at least `DARK_MARGIN` times nearer to its colour than to any other
DARK_MARGIN = 1.6
FACE_JUMP = 30.0  # a band of the same colour as the one below but this much further away in RGB is the top face (a face can be as near to a side's tolerance as pink's)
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
    origin: tuple[int, int] = (0, 0)  # (dx, dy) px the stage's lattice lies from the profile's
    progress: tuple[int, int] | None = None  # (score, target) of the bar on top, None when it cannot be read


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
        for rule in hsv.get("dark", ()):  # black: a dark, weakly coloured blue-grey (lighter grays are tiles)
            if rule["hue"][0] <= h <= rule["hue"][1] and s >= rule["min_sat"] and rule["min_val"] <= v <= rule["max_val"]:
                return rule["color"]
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
    below, below_shaded = None, False
    while y > tray["y0"]:
        rgb = rgb_at(img, x, y)
        sides = [(_dist(rgb, c[SIDE]), name) for name, c in prof.colors.items()]
        faces = [_dist(rgb, c[FACE]) for c in prof.colors.values()]
        (d, name), second = sorted(sides)[:2]
        shaded = d <= DARK_SIDE_TOL and d * DARK_MARGIN <= second[0]  # (the bottom band of a group is in shadow: darker, still clearly one colour)
        if (d > SIDE_TOL and not shaded) or d > min(faces):
            break  # the top block's face (or the background above it)
        if colors and colors[-1] == name and not below_shaded and _dist(rgb, below) > FACE_JUMP:
            break  # (the sides of one colour read alike band after band: a jump is the face, which the side's tolerance may take in)
        colors.append(name)
        below, below_shaded = rgb, d > SIDE_TOL
        y -= t["band"]
    if not colors or y > tray["base_y"] - 6 - t["band"] * 20:
        return Group(tuple(colors)) if colors else None
    return None  # a group of 20+ bands is not a group: something else is on screen


def read_tray(img: np.ndarray, prof: G.Profile) -> tuple[Group | None, ...]:
    return tuple(read_group(img, prof, x) for x in prof.tray["slots"])


RUN_TOL = 4  # px a run may start away from a face's top edge
RUN_OVER = 14  # px one of the three runs may go on above it (the light dot of an icon in the face behind)
RUN_DX = 25  # px: the middle one of the three places along a face's top edge where `stack_top` tests where the run starts
FACE_TESTS = (12, 20, 28, 36, 44)  # px below a face's top edge where its colour is tested (those a stack in front leaves visible)
MIN_TESTS = 2  # of them that must be visible
MATCHES = 3  # of them that must show the face's colour (the others may fall on the icon glyph)
MAX_BLOCKS = 14  # the tallest stack looked for (13 was seen; a face this high on the screen is hardly a stack)


FACE_NEAR = 25.0  # RGB distance to a palette face colour below which a pixel is taken for a top face (and not for a side band)
GHOST_FROM = 12  # blocks from which a face may be that of the tile above (its stack of h blocks looks like h + 11.5 here)
MAX_FACE_BANDS = 1  # of the bands between a stack's top face and its base that may look like a face (an icon's edge, a glow)


BLACK_STEP = 15  # a black face is this much brighter (RGB mean) than the black side bands of a stack behind it
BLUE_GREEN_MAX = 120  # the green value above which a pixel is cyan, not blue (blue faces ~100, cyan's dark sides ~130 to 150 with a red value as low as blue's)
CYAN_GREEN_MIN = 135  # the green value above which a face's pixel is cyan (cyan 150 and up, blue faces and bands 126 at most)
CYAN_SPAN = (1, 5, 9)  # px above a pixel that must all be that green: the rims between a blue stack's bands (1 to 3 px wide) reach 126 too
SHADE_MARGIN = 10  # red values around the blue / cyan threshold that do not end a run (a face's shading)


def _run_start(img: np.ndarray, prof: G.Profile, x: int, y: int, name: str) -> int | None:
    """The top of the run of colour `name` going up from (x, y); None if (x, y) is not that colour. Blue and cyan are of one
    hue: their run also ends where the red value crosses the threshold between them (the edge between a cyan face and the
    dark blue stack above it, or a blue face under a cyan one)."""
    if block_color(rgb_at(img, x, y), prof) != name:
        return None
    pair = next((r["alt_median_r"] for r in prof.hsv["ranges"] if r["color"] == name and "alt" in r), None)
    cyan = pair is not None and rgb_at(img, x, y)[0] >= pair
    face = float(np.mean(rgb_at(img, x, y)))
    while y > 0 and block_color(rgb_at(img, x, y - 1), prof) == name:
        if name == "black" and face - float(np.mean(rgb_at(img, x, y - 1))) > BLACK_STEP:
            break  # (the darker side bands of a black layer of the stack behind, not more of the face)
        if pair is not None:
            red = rgb_at(img, x, y - 1)[0]
            cyan_above = y > max(CYAN_SPAN) and all(rgb_at(img, x, y - d)[1] > BLUE_GREEN_MAX for d in CYAN_SPAN)
            if (cyan and red < pair - SHADE_MARGIN) or (not cyan and (red > pair + SHADE_MARGIN or cyan_above)):
                break
        y -= 1
    return y


def _on_its_sides(img: np.ndarray, prof: G.Profile, x: int, under: int, cy: int, covered_from: int | None) -> bool:
    """Is what lies between a face's bottom (`under`) and the tile's base only side bands, as it is under the top face of a
    stack? Another face down there (a short stack's own top, say) means the "face" is that of the stack on the tile above,
    which a tall stack on this tile would look just like (a 3-block stack above a 2-block one reads as 14 blocks)."""
    t = prof.tile
    end = cy + t["base"] - 8
    if covered_from is not None:
        end = min(end, covered_from - 2)
    faces = 0
    for y in range(under, end, t["band"]):
        rgb = rgb_at(img, x, y)
        face = min(_dist(rgb, c[FACE]) for c in prof.colors.values())
        side = min(_dist(rgb, c[SIDE]) for c in prof.colors.values())
        faces += face < FACE_NEAR and face < side
    return faces <= MAX_FACE_BANDS


def _one_shade(img: np.ndarray, prof: G.Profile, x: int, top_edge: int, offsets: list[int], seen: list[str | None]) -> bool:
    """Do the test points of a blue / cyan face lie on one of the two (but for one, the fringe of an icon)? Block colour alone
    cannot tell them apart, so the dark blue side bands of a stack behind plus a cyan face under them looked like one blue face
    of more blocks. (Green tells them apart, not red: the red value drops by half in the lower part of a cyan face.)"""
    for rule in prof.hsv["ranges"]:
        if "alt" in rule and rule["color"] in seen:
            cyan = [rgb_at(img, x, top_edge + d)[1] > CYAN_GREEN_MIN for d, c in zip(offsets, seen) if c == rule["color"]]
            return min(sum(cyan), len(cyan) - sum(cyan)) <= 1
    return True


def _runs_start_at(starts: list[int | None], top_edge: int) -> bool:
    """Do the runs of the face's colour at the three places start at the face's top edge? One place may go on a little above
    it: the light icon of the face behind a stack can be of the same colour (yellow dots in an orange face), while the
    glyph in a face never makes a run longer. The others must still agree."""
    if any(a is None or not top_edge - RUN_OVER <= a <= top_edge + RUN_TOL for a in starts):
        return False
    return sum(abs(a - top_edge) <= RUN_TOL for a in starts) >= len(starts) - 1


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
        seen = [block_color(rgb_at(img, x, top_edge + d), prof) for d in offsets]
        name = next((c for c in seen if c is not None), None)  # (a point on the icon glyph shows no block colour)
        if name is None or any(c not in (None, name) for c in seen) or seen.count(name) < min(MATCHES, len(offsets)):
            continue
        if not _one_shade(img, prof, x, top_edge, offsets, seen):
            continue
        y0 = top_edge + offsets[seen.index(name)]
        starts = [_run_start(img, prof, px, y0, name) for px in xs]
        under = top_edge + t["face_h"] + 4  # just below the face: the stack's side band, of the same hue, unless covered
        side_ok = (covered_from is not None and under >= covered_from - 2) or block_color(rgb_at(img, x, under), prof) == name
        if side_ok and _runs_start_at(starts, top_edge) and (n < GHOST_FROM or _on_its_sides(img, prof, x, under, cy, covered_from)):
            return face_color(img, prof, name, x, y0 - 4, y0 + 15), n
    return None


def lattice_cells(prof: G.Profile, origin: tuple[int, int] = (0, 0)):
    """(col, row, x, y) of every lattice position of the board area, the lattice shifted by `origin`. Row 0 is the row of
    the profile's `y0`; a tile above it (a stage with one) has a negative row."""
    lat = prof.lattice
    lo, hi = lat["cols"]
    for col in range(lo, hi + 1):
        x = round(lat["x0"] + origin[0] + lat["pitch_x"] * col)
        base = lat["y0"] + origin[1] + (lat["pitch_y"] / 2) * (col % 2)
        row = math.ceil((lat["y_min"] - base) / lat["pitch_y"])
        while round(base + lat["pitch_y"] * row) <= lat["y_max"]:
            yield col, row, x, round(base + lat["pitch_y"] * row)
            row += 1


TOP_ROW = (90, 104)  # px: the width of a tile's gray 4 px below its top edge when nothing covers the edge (about 97)
TOP_TO_CENTER = 68.5  # px from a tile's top edge to its centre (as the lattice counts it)
ORIGIN_SPREAD = 6  # px the tiles may disagree about the lattice's place


def find_origin(img: np.ndarray, prof: G.Profile) -> tuple[int, int] | None:
    """(dx, dy) the lattice of this stage lies from the profile's, measured on the top edges of the board's empty and locked
    tiles (a stack hides most of a tile, but rarely its flat top edge); None when no tile shows its edge or they disagree."""
    lat = prof.lattice
    rgb = img[:, :, ::-1].astype(np.int16)
    dxs, dys = [], []
    for kind in (EMPTY, LOCKED):
        mask = (np.sqrt(((rgb - np.array(prof.tile_colors[kind])) ** 2).sum(axis=2)) <= TILE_TOL).astype(np.uint8)
        mask[:lat["y_min"] - 20] = 0
        mask[lat["y_max"] + 20:] = 0
        n, labels, stats, _ = cv2.connectedComponentsWithStats(mask)
        for i in range(1, n):
            top, area = int(stats[i, cv2.CC_STAT_TOP]), int(stats[i, cv2.CC_STAT_AREA])
            if area < 2500:
                continue
            xs = np.where(labels[top + 4] == i)[0]
            if not TOP_ROW[0] <= xs.max() - xs.min() <= TOP_ROW[1]:
                continue  # the edge is covered (or it is no tile)
            cx, cy = (xs.min() + xs.max()) / 2, top + TOP_TO_CENTER
            col = round((cx - lat["x0"]) / lat["pitch_x"])
            dxs.append(cx - (lat["x0"] + lat["pitch_x"] * col))
            up = cy - lat["y0"] - lat["pitch_y"] / 2 * (col % 2)
            dys.append(up - lat["pitch_y"] * round(up / lat["pitch_y"]))
    if not dxs:
        return None
    dx, dy = float(np.median(dxs)), float(np.median(dys))
    if max(abs(v - dx) for v in dxs) > ORIGIN_SPREAD or max(abs(v - dy) for v in dys) > ORIGIN_SPREAD:
        return None
    return round(dx), round(dy)


PROBES = ((-40, -58), (40, -58), (-40, -52), (40, -52), (-25, -58), (25, -58))  # (dx, dy) from a tile's centre: points on
# its flat top edge, inside the tile and clear of the neighbours drawn over its corners and of a face's icon glyph


def read_board(img: np.ndarray, prof: G.Profile, origin: tuple[int, int] = (0, 0)) -> tuple[Cell, ...]:
    """The tiles of the board: every lattice position that shows a tile (empty, locked or with a stack).

    A column is read from the bottom up: a stack hides what is behind it (the tiles above), so each stack is read with the
    top edge of the highest stack below it as the limit of what is visible, and a tile whose probes only show the stack in
    front of it (nothing readable of its own) is not a tile that can be seen, it is left out."""
    t = prof.tile
    columns: dict[int, list[tuple[int, int, int]]] = {}
    for col, row, x, y in lattice_cells(prof, origin):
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
    # a column of nothing but stacks without a readable height is no column of the board (the red glow around the screen
    # when the board is nearly full looks like pink stacks at its edge)
    real = {c.col for c in cells if c.kind != "stack" or c.n > 0}
    return tuple(sorted((c for c in cells if c.col in real), key=lambda c: (c.col, c.row)))


def read_screen(img: np.ndarray, prof: G.Profile) -> str | None:
    """Which of the profile's dialogs the screenshot shows: "won" (Victory, Stage Cleared), "lost" (LOSE!), "no_room" (the
    notice that there is no room for the groups: an item, or the stage is lost); None for anything else."""
    img = canonical(img, prof)
    for name, points in prof.screens.items():
        if all(_dist(rgb_at(img, a["x"], a["y"]), a["rgb"]) <= ANCHOR_TOL for a in points):
            return name
    return None


def read_frame(img: np.ndarray, prof: G.Profile, origin: tuple[int, int] | None = None) -> Frame | None:
    """The board and tray of a screenshot; None when no board is on screen (a menu, the result screen). `origin` is where
    the stage's lattice was last found: it is used when this screen shows no tile in full view to measure it from."""
    img = canonical(img, prof)
    if any(_dist(rgb_at(img, a["x"], a["y"]), a["rgb"]) > ANCHOR_TOL for a in prof.anchors):
        return None  # not the board screen (a menu, the result dialog)
    found = find_origin(img, prof) or origin or (0, 0)
    cells = read_board(img, prof, found)
    if len(cells) < 5:
        return None
    return Frame(img, cells, read_tray(img, prof), found, read_progress(img, prof))


# --- the score text ------------------------------------------------------------------------------------------------
def _glyph_bits(mask: np.ndarray, size: tuple[int, int]) -> list[list[int]]:
    """A glyph's white pixels, cut to its box and scaled to `size` (w, h), as rows of 0 / 1."""
    ys, xs = np.nonzero(mask)
    box = mask[ys.min():ys.max() + 1, xs.min():xs.max() + 1].astype(np.float32)
    return (cv2.resize(box, size, interpolation=cv2.INTER_AREA) >= 0.5).astype(int).tolist()


def _glyphs(img: np.ndarray, prof: G.Profile) -> list[list[list[int]]]:
    """The glyphs of the progress bar's text, left to right, as bit rows."""
    x0, y0, x1, y1 = prof.progress["box"]
    mask = (img[y0:y1, x0:x1].min(axis=2) >= prof.progress["white"]).astype(np.uint8)
    cols = np.nonzero(mask.sum(axis=0))[0]
    out, start, prev = [], None, None
    for c in list(cols) + [None]:
        if start is not None and (c is None or c != prev + 1):
            out.append(_glyph_bits(mask[:, start:prev + 1], tuple(prof.progress["glyph"])))
            start = None
        if c is not None and start is None:
            start = c
        prev = c
    return out


def read_progress(img: np.ndarray, prof: G.Profile) -> tuple[int, int] | None:
    """(score, target) from the bar's text "score/target" (the white digits, matched against the profile's digits.json);
    None when the text cannot be read as that."""
    if not prof.progress:
        return None
    templates = prof.digits()
    text = ""
    for bits in _glyphs(canonical(img, prof), prof):
        diff, char = min((int(np.sum(np.array(bits) != np.array(t))), ch) for ch, t in templates.items())
        if diff > prof.progress["glyph"][0] * prof.progress["glyph"][1] // 5:
            return None  # (something other than the text is white up there)
        text += char
    score, _, target = text.partition("/")
    return (int(score), int(target)) if score.isdigit() and target.isdigit() and int(target) > 0 else None
