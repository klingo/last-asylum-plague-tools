"""The viewer as a static site: `python export.py [--out DIR] [--hub]`, default `site/`. The hub's build (`../hub/build.js`,
with `--hub`) puts it at `/duel/` of the site, where the pages carry the hub's masthead and ask for the view password.

Writes `index.html` (the overview), `details.html` and `bottom.html` (the viewer's pages), `i18n.js`, `compare.js`, `i18n/<language>.json` (its languages), `assets/*.png` (its icons), and the files the page
fetches: `api/weeks.json` (newest first), `api/week/<year>-W<week>.json` (one table per week, from
`aggregate.week_table`, with `corrections.json` and the member lists applied) and `api/bottom.json` (the Bottom lists, from
`bottom.bottom_table`), plus `.nojekyll`. These are the same
routes the local server answers, so the page is the same in both places, and it fetches them with relative URLs, so it
also works below `/<repository>/`.

Standard library and the table modules only (no OpenCV, no OCR): the publishing workflow runs it without installing
anything. The tables hold the player names of both alliances; the page asks search engines not to index it, which is a
request and no protection.
"""

from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import aggregate
import bottom
import config as C
import store


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), encoding="utf-8", newline="\n")


def add_hub_shell(page: str) -> str:
    """A viewer page as part of the hub: its masthead is loaded, and the page waits for the view password."""
    head = '<link rel="stylesheet" href="/shell/shell.css">\n<script type="module" src="/shell/nav.js"></script>\n</head>'
    if "</head>" not in page or "<body>" not in page:
        raise ValueError("a viewer page without </head> or <body> cannot get the hub's masthead")
    return page.replace("</head>", head, 1).replace("<body>", '<body data-requires="view">', 1)


def export_site(out: Path, data_dir: Path | None = None, viewer_dir: Path | None = None, hub: bool = False) -> list[Path]:
    """Writes the static site into `out` (an older export there is replaced); returns what was written."""
    data_dir, viewer_dir = data_dir or C.DATA_DIR, viewer_dir or C.VIEWER_DIR
    if out.exists():
        shutil.rmtree(out)
    (out / "i18n").mkdir(parents=True)
    written = [out / name for name in C.VIEWER_FILES] + [out / ".nojekyll"]
    for name in C.VIEWER_FILES:
        shutil.copyfile(viewer_dir / name, out / name)
        if hub and name.endswith(".html"):
            (out / name).write_text(add_hub_shell((out / name).read_text(encoding="utf-8")), encoding="utf-8", newline="\n")
    (out / ".nojekyll").write_text("", encoding="utf-8")  # no Jekyll processing of the files
    for language in sorted((viewer_dir / "i18n").glob("*.json")):  # the languages of the page
        shutil.copyfile(language, out / "i18n" / language.name)
        written.append(out / "i18n" / language.name)
    (out / "assets").mkdir()
    for image in sorted((viewer_dir / "assets").glob("*.png")):  # the icons of the page
        shutil.copyfile(image, out / "assets" / image.name)
        written.append(out / "assets" / image.name)
    weeks = list(reversed(store.list_weeks(data_dir)))
    write_json(out / "api" / "weeks.json", weeks)
    written.append(out / "api" / "weeks.json")
    for week in weeks:
        path = out / "api" / "week" / f"{week}.json"
        write_json(path, aggregate.week_table(store.load(week, data_dir)))
        written.append(path)
    write_json(out / "api" / "bottom.json", bottom.bottom_table(data_dir))
    written.append(out / "api" / "bottom.json")
    return written


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=C.HERE / "site", help="the folder to write (replaced if it exists)")
    parser.add_argument("--hub", action="store_true", help="as part of the hub: with its masthead, behind the view password")
    args = parser.parse_args()
    written = export_site(args.out, hub=args.hub)
    weeks = sum(1 for path in written if path.parent.name == "week")
    print(f"{weeks} week(s) written to {args.out} ({len(written)} files).")


if __name__ == "__main__":
    main()
