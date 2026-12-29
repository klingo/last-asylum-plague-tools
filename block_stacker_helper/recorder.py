"""Records games: every settled screen while you play, as lossless PNGs plus `game.json`.

A recording is the test data of the tool (`evaluate` replays it) and what the rules were worked out from. Nothing here
needs a profile, so a new minigame can be recorded before the tool knows anything about it.
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from collections import deque
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np

import capture as C

BIG_CHANGE = 8.0  # signature difference that is more than one drag: a shuffle, a new stage or another screen


def write_json(path: Path, data: dict, tries: int = 6) -> bool:
    """Write via a temporary file and swap it in. On Windows another program (an IDE indexing the folder, a virus
    scanner, Explorer's preview) can hold the file for a moment, so retry briefly. False if it never worked."""
    tmp = path.with_name(path.name + ".tmp")
    for attempt in range(tries):
        try:
            tmp.write_text(json.dumps(data, indent=1), encoding="utf-8")
            os.replace(tmp, path)
            return True
        except OSError:
            time.sleep(0.1 * (attempt + 1))
    return False


def write_png(path: Path, img, tries: int = 4) -> bool:
    for attempt in range(tries):
        try:
            if cv2.imwrite(str(path), img, [cv2.IMWRITE_PNG_COMPRESSION, 3]):
                return True
        except cv2.error:
            pass
        time.sleep(0.1 * (attempt + 1))
    return False


def record(
    source,
    out_dir: Path,
    interval: float = 0.25,
    max_frames: int | None = None,
    on_save=print,
    sleep=time.sleep,
    on_event=print,
    extra: dict | None = None,
) -> list[dict]:
    """Grab frames from `source` (an object with `grab()` and `describe()`) until Ctrl+C or `max_frames`; save
    each board that has settled and differs from the last saved one. Returns the frame list of `game.json`.

    "Settled" adapts to the screen: a background that always moves a little (glow, particles) raises the idle noise,
    and the thresholds rise with it, so such a screen is still recorded once per move.

    Nothing that goes wrong with the device ends the recording: while it does not answer, the recorder says so once
    (`on_event`), keeps trying every second, and carries on in the same folder when the device is back."""
    out_dir.mkdir(parents=True, exist_ok=True)
    meta = {"started": datetime.now().isoformat(timespec="seconds"), "source": source.describe(), **(extra or {}), "frames": []}
    frames: list[dict] = meta["frames"]
    prev = saved = None
    recent: deque[float] = deque(maxlen=20)  # frame-to-frame differences: the screen's idle noise
    t0 = time.monotonic()
    try:
        outage = None  # since when the device has not answered
        while max_frames is None or len(frames) < max_frames:
            try:
                img = source.grab()
            except KeyboardInterrupt:
                raise
            except Exception as e:  # noqa: BLE001 - a stalled device, a broken frame: wait and try again
                if outage is None:
                    outage = time.monotonic()
                    on_event(f"device not responding ({e}); retrying every second, the recording continues")
                prev = None  # the board may have changed meanwhile: wait for it to settle again
                sleep(1.0)
                continue
            if outage is not None:
                on_event(f"device back after {time.monotonic() - outage:.0f} s")
                outage = None
            sig = C.signature(img)
            moved = None if prev is None else C.difference(sig, prev)
            prev = sig
            if moved is not None:
                recent.append(moved)
            noise = float(np.percentile(recent, 20)) if len(recent) >= 5 else 0.0
            stable = moved is not None and moved < max(C.STABLE, 1.5 * noise)
            if stable and (saved is None or C.difference(sig, saved) > max(C.CHANGED, 3 * noise)):
                name = f"{len(frames):03d}.png"
                if not write_png(out_dir / name, img):
                    on_save({"file": name, "t": round(time.monotonic() - t0, 2), "note": "could not be saved, skipped"})
                    saved = sig
                    sleep(interval)
                    continue
                entry = {"file": name, "t": round(time.monotonic() - t0, 2), "size": [img.shape[1], img.shape[0]]}
                if saved is not None:
                    change = C.difference(sig, saved)
                    entry["change"] = round(change, 2)
                    if change > BIG_CHANGE:
                        entry["note"] = "big change (shuffle, new stage or another screen)"
                frames.append(entry)
                saved = sig
                on_save(entry)
                if not write_json(out_dir / "game.json", meta):  # after every frame, so a crash loses nothing
                    on_save({"file": "game.json", "t": entry["t"], "note": "could not write it right now, will retry"})
            sleep(interval)
    except KeyboardInterrupt:
        pass
    finally:
        write_json(out_dir / "game.json", meta)
    return frames


class _Frames:
    """A `record` source that hands on the frames someone else grabbed (the advisor); None ends the recording."""

    def __init__(self, describe: str):
        import queue

        self.queue: queue.Queue = queue.Queue(maxsize=8)
        self._describe = describe

    def grab(self):
        img = self.queue.get()
        if img is None:
            raise KeyboardInterrupt  # how `record` is told to finish
        return img

    def describe(self) -> str:
        return self._describe


class LogSink:
    """The advisor's console output, kept with the stage it belongs to: `advisor.log` in the stage's recording folder, so what
    the advisor said and did can be read back with the screens. Output from before the folder exists (the start-up lines, the
    "recording this game" line) is held back and written first; between two stages it is held back for the next one."""

    HELD = 3000  # chunks of output held back at most

    def __init__(self):
        self.held: deque[str] = deque(maxlen=self.HELD)
        self.file = None
        self.lock = threading.Lock()

    def write(self, text: str) -> None:
        with self.lock:
            if self.file is None:
                self.held.append(text)
                return
            try:
                self.file.write(text)
                self.file.flush()
            except (OSError, ValueError):
                self.file = None  # (the log is a convenience: a full disk must not stop the advisor)

    def attach(self, path: Path) -> None:
        """Start writing to `path` (the folder is made if it is not there yet), the held-back output first."""
        with self.lock:
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                self.file = open(path, "w", encoding="utf-8")
                self.file.write("".join(self.held))
                self.file.flush()
                self.held.clear()
            except OSError:
                self.file = None

    def detach(self) -> None:
        with self.lock:
            if self.file is not None:
                self.file.close()
            self.file = None

    def tee(self) -> None:
        """Copy everything printed from now on (stdout and stderr, tracebacks too) into the sink."""
        sys.stdout, sys.stderr = _Tee(sys.stdout, self), _Tee(sys.stderr, self)

    def untee(self) -> None:
        for name in ("stdout", "stderr"):
            stream = getattr(sys, name)
            if isinstance(stream, _Tee):
                setattr(sys, name, stream.stream)


class _Tee:
    """A text stream that passes everything on and copies it into a `LogSink`."""

    def __init__(self, stream, sink: LogSink):
        self.stream, self.sink = stream, sink

    def write(self, text: str) -> int:
        self.sink.write(text)
        return self.stream.write(text)

    def flush(self) -> None:
        self.stream.flush()

    def __getattr__(self, name: str):  # (encoding, isatty, ...)
        return getattr(self.stream, name)


class AutoRecorder:
    """Records the frames the advisor grabs anyway (no second connection to the device, the advisor is not slowed
    down): `record` runs in a background thread on them, one folder per stage. A folder is only created once a frame
    arrives, so a session without a game leaves nothing behind."""

    def __init__(self, root: Path, describe: str, extra: dict | None = None, on_event=print, log: LogSink | None = None):
        self.root, self.describe, self.extra, self.on_event, self.log = root, describe, extra or {}, on_event, log
        self.source: _Frames | None = None
        self.thread = None
        self.folder: Path | None = None
        self.saved = 0
        self.result: str | None = None  # "won" once the advisor has seen the Victory screen; a recording without it is a loss

    def feed(self, img) -> None:
        import queue
        import threading

        if self.source is None:
            name = datetime.now().strftime("%Y%m%d-%H%M%S")
            self.folder = self.root / name
            n = 2
            while self.folder.exists():  # two games within one second
                self.folder, n = self.root / f"{name}-{n}", n + 1
            self.source = _Frames(self.describe)
            self.thread = threading.Thread(target=self._run, args=(self.source, self.folder), daemon=True)
            self.thread.start()
            self.on_event(f"recording this game to {self.folder}")
            if self.log is not None:
                self.log.attach(self.folder / "advisor.log")
        try:
            self.source.queue.put_nowait(img)
        except queue.Full:  # the disk is slower than the advisor right now: skip a frame rather than wait
            pass

    def _run(self, source: _Frames, folder: Path) -> None:
        def saved(entry: dict) -> None:
            self.saved += 1

        record(source, folder, interval=0, on_save=saved, sleep=lambda s: None, on_event=self.on_event, extra=self.extra)

    def new_game(self) -> None:
        """Finish the current folder; its `game.json` gets the `result`: "won" if the Victory screen was seen, else "lost" (a stage
        that does not end in a win is a loss, whether or not the LOSE screen was in front of the advisor: it may be stopped
        first, or the stage left unfinished). The next frame starts a new folder."""
        if self.source is not None:
            self.source.queue.put(None)
            self.thread.join(timeout=10)
            result = self.result or "lost"
            meta_path = self.folder / "game.json"
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
                write_json(meta_path, {**meta, "result": result})
            except (OSError, ValueError):
                pass  # the recording stays, without its result
            self.on_event(f"recorded {self.folder.name} ({self.saved} boards, {result})")
            if self.log is not None:
                self.log.detach()
        self.source = self.thread = None
        self.saved = 0
        self.result = None

    close = new_game
