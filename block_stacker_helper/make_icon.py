"""Draws the Block Stacker Helper's icon: a stack of hexagonal blocks in the game's colours on a dark rounded square.
Writes `icon.ico` (the shortcut's and the window's icon, 16 to 256 px). Run again after changing the drawing:
`.venv/Scripts/python make_icon.py`."""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).parent
SIZE = 1024  # drawn large and scaled down, for smooth edges
BACKGROUND = ((38, 42, 50), (20, 22, 26))
GOLD_DARK = (176, 134, 24)
# the blocks of the stack, bottom to top: (face, side) as in the game
BLOCKS = (
    ((30, 100, 171), (12, 67, 127)),  # blue
    ((239, 68, 32), (179, 38, 11)),  # red
    ((255, 221, 47), (207, 159, 13)),  # yellow
    ((16, 169, 120), (2, 105, 66)),  # green
)
CENTER_X, BOTTOM_Y = SIZE // 2, 660  # the lowest block's centre
RADIUS = 260  # of the hexagon, corner to corner
BAND = 104  # how far each block sits above the one below
DEPTH = 64  # how far a block's side reaches below its face


def frame(image: Image.Image) -> None:
    gradient = Image.new("RGBA", (1, SIZE))
    for y in range(SIZE):
        mix = y / (SIZE - 1)
        gradient.putpixel((0, y), (*(round(a + (b - a) * mix) for a, b in zip(*BACKGROUND)), 255))
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, SIZE - 1, SIZE - 1), radius=210, fill=255)
    image.paste(gradient.resize((SIZE, SIZE)), mask=mask)
    ImageDraw.Draw(image).rounded_rectangle((14, 14, SIZE - 15, SIZE - 15), radius=198, outline=(*GOLD_DARK, 255), width=14)


def hexagon(cx: int, cy: int, radius: int) -> list[tuple[float, float]]:
    """A flat-topped hexagon (as the game's tiles): corners left and right."""
    h = radius * 0.866
    return [(cx + radius, cy), (cx + radius / 2, cy + h), (cx - radius / 2, cy + h), (cx - radius, cy), (cx - radius / 2, cy - h),
            (cx + radius / 2, cy - h)]


def draw() -> Image.Image:
    image = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    frame(image)
    pen = ImageDraw.Draw(image)
    for level, (face, side) in enumerate(BLOCKS):
        y = BOTTOM_Y - level * BAND
        pen.polygon(hexagon(CENTER_X, y + DEPTH, RADIUS), fill=(*side, 255))  # the side, seen under the face
        pen.polygon(hexagon(CENTER_X, y, RADIUS), fill=(*face, 255))
    return image


def main() -> None:
    draw().resize((256, 256), Image.LANCZOS).save(
        HERE / "icon.ico", format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    )


if __name__ == "__main__":
    main()
