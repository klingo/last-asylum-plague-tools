"""Last Asylum: Plague - Block Stacker Helper (the stacking minigame Joy Multiplied: three block groups a turn are
placed on a hex board, equal tops merge, ten of a colour clear). By default advisory only: it never touches the game.

Frames and drags go through ADB (BlueStacks: Settings > Advanced > Android Debug Bridge). The overlay finds the
BlueStacks window on screen by itself; keep it visible. `start_gui.bat` opens a window with a button for each command.

    python main.py run                            # live overlay (Ctrl+C in the console to stop)
    python main.py run --auto-drag                # also drags the groups while it is confident (F8 = pause)
                                                  # (F9 drags one step of the advice, with or without --auto-drag)
    python main.py run --no-record                # without recording the stages (recorded by default)
    python main.py record                         # save every settled screen while you play (test data)
    python main.py evaluate [folders...]          # replay recorded stages: which merge rule predicts the game best
    python main.py benchmark [--games 200]        # how often the solver wins simulated stages (the launcher shows it)
    python main.py analyze --image shot.png --out annotated.png

Every command takes `--profile NAME` (default: joy_multiplied, the game settings in profiles/NAME/), and the device
commands `--serial ADDRESS` (default 127.0.0.1:5555).
"""

from __future__ import annotations

import argparse
import _thread
import importlib.util
import os
import signal
import sys
import threading
import time
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import advice as A  # noqa: E402
import capture as C  # noqa: E402
import game_profile as G  # noqa: E402
import track as T  # noqa: E402
import vision as V  # noqa: E402

MOVING_TOO_LONG = 5.0  # s of a moving screen after which the log says why the marks are gone
RESULTS = {"won": "Back or Next Stage", "lost": "Back or Challenge Again"}  # result screens, and what they offer
STUCK_AFTER = 3.0  # s a still screen may look "not at rest" before it is read as it is (a misreading, not an animation)
NO_EFFECT_AFTER = 4.0  # s after a drag in which the screen must change, or the game took no notice of it
MAX_RETRIES = 3  # drags in a row the game may ignore before auto-drag pauses (each time it reads the board afresh and drags again)
F9_WAITS = 6.0  # s an F9 press waits for a board at rest to drag (a press while the board is still being read)
RECORD_AFTER = 5.0  # s after the board left the screen that the advisor still records (the result screen)


def render(frame: V.Frame, analysis: A.Analysis, prof: G.Profile) -> np.ndarray:
    """The frame with the marks and the status line drawn on it (offline output)."""
    out = frame.image.copy()
    for m in A.build_marks(analysis, prof):
        if m["type"] == "rect":
            cv2.rectangle(out, (m["x0"], m["y0"]), (m["x1"], m["y1"]), m["color"], m["width"])
        elif m["type"] == "arrow":
            cv2.arrowedLine(out, (m["x0"], m["y0"]), (m["x1"], m["y1"]), m["color"], m["width"], tipLength=0.08)
        else:
            scale, thick = (1.6, 4) if m.get("big") else (0.7, 2)
            cv2.putText(out, m["text"], (m["x"], m["y"]), cv2.FONT_HERSHEY_SIMPLEX, scale, m["color"], thick)
    cv2.rectangle(out, (0, 0), (out.shape[1], 30), (0, 0, 0), -1)
    cv2.putText(out, A.status_line(analysis, prof), (6, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 1)
    return out


def prepare_solver() -> bool:
    """numba must be installed (the solver is compiled); compile it now, or load the compilation cached on disk (the first
    start after an update takes a few seconds, the next ones do not). False, with the reason printed, when it cannot."""
    if importlib.util.find_spec("numba") is None:
        print(f"numba is missing (the solver is compiled with it). Install it with:\n  {sys.executable} -m pip install numba", flush=True)
        return False
    import solver_fast

    print("preparing the solver (compiled once after an update, then cached)...", flush=True)
    solver_fast.warm_up()
    return True


def open_adb(args: argparse.Namespace) -> C.AdbCapture | None:
    try:
        return C.AdbCapture(args.serial, args.adb_exe)
    except (RuntimeError, OSError) as e:
        print(f"ADB: {e}")
        print("Is BlueStacks running, with Settings > Advanced > Android Debug Bridge switched on and this address?")
        return None


def cmd_analyze(args: argparse.Namespace) -> int:
    if not prepare_solver():
        return 1
    prof = G.load(args.profile)
    img = cv2.imread(args.image)
    if img is None:
        print(f"cannot read {args.image}")
        return 1
    frame = V.read_frame(img, prof)
    if frame is None:
        print("no game board found in the image")
        return 1
    tracker = T.Tracker(prof)
    if not tracker.update(frame):
        print("the board is not at rest in this image (a merge or a clear is in progress)")
        return 1
    analysis = A.analyze(frame, tracker)
    print(A.status_line(analysis, prof))
    for c in frame.cells:
        if c.kind == "stack":
            print(f"  tile ({c.col},{c.row}): {prof.letter(c.top)} on top, {c.n} blocks")
    if args.out:
        cv2.imwrite(args.out, render(frame, analysis, prof))
        print("wrote", args.out)
    return 0


def cmd_record(args: argparse.Namespace) -> int:
    import recorder

    source = open_adb(args)
    if source is None:
        return 1
    out = Path(args.out) if args.out else G.recordings_dir(args.profile) / datetime.now().strftime("%Y%m%d-%H%M%S")
    print(f"recording {source.describe()} to {out}; play normally, Ctrl+C stops")

    def saved(entry: dict) -> None:
        note = f"  ({entry['note']})" if "note" in entry else ""
        print(f"  {entry['file']}  t={entry['t']:.1f}s{note}", flush=True)

    frames = recorder.record(source, out, extra={"profile": args.profile}, interval=args.interval / 1000, on_save=saved,
                             on_event=lambda m: print("  " + m, flush=True))
    source.close()
    print(f"saved {len(frames)} frames in {out}")
    return 0


def cmd_evaluate(args: argparse.Namespace) -> int:
    import replay

    prof = G.load(args.profile)
    mine = G.recordings_dir(args.profile)
    folders = [Path(f) for f in args.recordings] or (sorted(p for p in mine.rglob("*") if (p / "game.json").exists()) if mine.exists() else [])
    if not folders:
        print(f"no recordings of {args.profile} yet")
        return 1
    print("policy   placements  clean run  mismatching tiles in all\n"
          "         (found)     (before the first step with 2+ wrong tiles)")
    totals: dict[str, list[int]] = {p: [0, 0, 0] for p in replay.POLICIES}
    for folder in folders:
        for policy, steps in replay.compare_policies(folder, prof).items():
            clean = next((i for i, s in enumerate(steps) if s.mismatch >= 2), len(steps))
            for k, v in enumerate((len(steps), clean, sum(s.mismatch for s in steps))):
                totals[policy][k] += v
    for policy, (n, clean, wrong) in sorted(totals.items(), key=lambda kv: -kv[1][1]):
        print(f"{policy:8s} {n:10d} {clean:10d} {wrong:12d}")
    return 0


def cmd_benchmark(args: argparse.Namespace) -> int:
    if not prepare_solver():
        return 1
    import benchmark

    print(f"playing {args.games} simulated games per stage with each player (all processors, a few minutes)...", flush=True)
    benchmark.main(args.games)
    return 0


def cmd_run(args: argparse.Namespace) -> int:
    import hotkeys
    from overlay import BUSY, ERROR, READY, WAIT, Overlay

    if not prepare_solver():
        return 1
    prof = G.load(args.profile)
    C.set_dpi_aware()
    source = open_adb(args)
    if source is None:
        return 1
    found = None
    for attempt in range(15):  # the overlay must sit exactly on the game as BlueStacks shows it
        try:
            found = C.locate_game(source.grab())
        except C.DeviceUnavailable as e:
            print(f"device not responding ({e}), retrying...")
            found = None
        if found:
            break
        if attempt == 0:
            print("looking for the BlueStacks window showing the game (it must be visible, not minimised or covered)...")
        time.sleep(2)
    if not found:
        print("BlueStacks window not found on screen. Bring it to the front and start again.")
        return 1
    hwnd, (gx0, gy0, gx1, gy1) = found
    window_seen = C.window_rect(hwnd)
    screen_scale = prof.canon_w / (gx1 - gx0)  # canonical px per screen px of the game as shown
    print(f"game found on screen at {gx0},{gy0} ({gx1 - gx0}x{gy1 - gy0} px)")
    overlay = Overlay(gx0, gy0, gx1 - gx0, gy1 - gy0)
    tracker = T.Tracker(prof)
    last_window_check = time.monotonic()
    prev = analysed = None  # signatures of the previous grab / of the frame last analysed
    auto = {"on": args.auto_drag, "drags": 0, "awaiting": None, "start": time.monotonic() + 3, "pending": None, "advice": None,
            "misses": 0, "f9_since": None}
    # "advice": (analysis, screen signature) of the settled board the marks are shown for, what F9 drags
    if args.auto_drag:
        print(f"auto-drag ON: starts in 3 s, F8 pauses / resumes, at most {args.max_drags} drags. Ctrl+C stops.")
    keys = hotkeys.Hotkeys((hotkeys.VK_F8, hotkeys.VK_F9) if args.auto_drag else (hotkeys.VK_F9,))
    for name, vk in (("F8", hotkeys.VK_F8), ("F9", hotkeys.VK_F9)):
        if vk in keys.registered:
            print(f"{name} is ready as a hotkey." if keys.registered[vk] else
                  f"{name} is held by another program (BlueStacks?): the advisor looks at the key 4 times a second instead, a quick tap may be missed.")
    print("F9 drags the first step of the advice once (also without auto-drag).")
    rec = None
    if not args.no_record:
        import recorder

        log = recorder.LogSink()
        log.tee()  # (what the advisor prints goes into the stage's recording folder as advisor.log)
        rec = recorder.AutoRecorder(G.recordings_dir(args.profile), source.describe(), {"profile": args.profile, "by": "advisor"},
                                    on_event=lambda m: print(m, flush=True), log=log)
    game = {"board": False, "gone": 0.0}  # a board on screen now?, and since when not
    view: tuple = ([], "", screen_scale, ("STARTING", BUSY))  # what the overlay currently shows
    said = {"last": "", "moving": None}
    seen_origin = {"xy": None}  # where the lattice of the stage was found last
    waiting = {"since": None}  # since when the screen is still but not at rest (the advisor shows WAITING)

    def say(msg: str) -> None:
        """A line in the console: why the advisor does what it does. Not repeated while the reason stays the same."""
        if msg != said["last"]:
            said["last"] = msg
            print(time.strftime("%H:%M:%S ") + msg, flush=True)

    def show(marks: list[dict], status: str, state: tuple[str, str]) -> None:
        nonlocal view
        view = (marks, status, screen_scale, state)
        overlay.show(*view)
        overlay.root.update()

    def follow_window(shot: np.ndarray) -> None:
        """Move the overlay along when the BlueStacks window was moved or resized."""
        nonlocal window_seen, screen_scale, view, last_window_check
        last_window_check = time.monotonic()
        now = C.window_rect(hwnd)
        if now == window_seen:
            return
        moved = C.locate_game(shot)
        if not moved:
            say("the BlueStacks window moved or changed size, but the game was not found in it: the marks may be off")
            return
        window_seen = now
        x0, y0, x1, y1 = moved[1]
        overlay.move(x0, y0, x1 - x0, y1 - y0)
        screen_scale = prof.canon_w / (x1 - x0)
        view = (view[0], view[1], screen_scale, view[3])
        overlay.show(*view)

    def auto_note() -> str:
        if not args.auto_drag:
            return " | F9 drags step 1"
        if auto["drags"] >= args.max_drags:
            return " | AUTO: drag limit reached"
        return f" | AUTO {'ON' if auto['on'] else 'PAUSED (F8)'} {auto['drags']}"

    def drag_now(a: A.Analysis, shot_sig: np.ndarray) -> str:
        """Drag the plan's first group to its tile: "sent", "changed" (the board changed while we were thinking: nothing was
        sent) or "failed" (the device did not take the drag). The next ticks see the game react, settle and analyse the new
        board before anything is dragged again."""
        nonlocal analysed
        if C.difference(C.signature(source.grab()), shot_sig) > C.CHANGED:
            analysed = None
            return "changed"
        move = a.plan.moves[0]
        x0, y0, x1, y1 = A.drag_for(a, prof, move)
        scale = a.frame.image.shape[1] / prof.canon_w  # canonical px -> device px
        show(view[0], view[1], ("DRAGGING", BUSY))
        if not source.drag(x0 * scale, y0 * scale, x1 * scale, y1 * scale, args.drag_ms):
            return "failed"
        auto["drags"] += 1
        auto["advice"] = None
        say(f"drag {auto['drags']}: {A.group_name(prof, a.groups[move.slot].colors)} -> {A.tile_name(a, move.cell)}")
        auto["awaiting"] = time.monotonic()
        time.sleep(args.drag_delay)
        return "sent"

    def maybe_drag(a: A.Analysis, shot_sig: np.ndarray) -> bool:
        """Drag the plan's first group if auto-drag is on and the advisor is confident. True when the same advice should be
        offered again on a later tick (paused, start-up delay, the device did not take the drag)."""
        if auto["drags"] >= args.max_drags:
            say(f"auto-drag stopped: {args.max_drags} drags reached (the limit). Start the advisor again to go on")
            return False
        ok, why = A.confidence(a, tracker)
        if not ok:
            say(f"auto-drag waits for you: {why}")
            return False
        if not auto["on"] or time.monotonic() < auto["start"]:
            if not auto["on"]:
                say("auto-drag paused (F8 resumes)")
            return True
        if drag_now(a, shot_sig) == "failed":
            say("the drag did not reach the device, retrying")
            return True
        return False

    def one_step() -> None:
        """F9: drag the first move of the advice on screen once, with auto-drag on or off. The advisor's doubts do not stop it
        (the person pressing the key sees the arrow), but the log names them."""
        auto["f9_since"] = None
        if auto["advice"] is None:
            auto["f9_since"] = time.monotonic()  # (dragged as soon as the board is ready)
            say(f"F9: the board is not ready yet, dragging as soon as it is (within {F9_WAITS:.0f} s)")
            return
        a, shot_sig = auto["advice"]
        if not a.plan.moves:
            say("F9: nothing to place")
            return
        ok, why = A.confidence(a, tracker)
        if not ok:
            say(f"F9 drags although {why}")
        auto["pending"] = None  # (auto-drag must not drag this advice as well)
        result = drag_now(a, shot_sig)
        if result == "changed":
            say("F9: the board changed meanwhile, nothing was dragged; press F9 again for the new advice")
        elif result == "failed":
            say("F9: the drag did not reach the device")

    def step() -> None:
        nonlocal prev, analysed
        shot = source.grab()
        sig = C.signature(shot)
        stable = prev is not None and C.difference(sig, prev) < C.STABLE
        changed = analysed is None or C.difference(sig, analysed) > C.CHANGED
        prev = sig
        stuck = waiting["since"] is not None and stable and time.monotonic() - waiting["since"] > STUCK_AFTER
        changed = changed or stuck  # a screen that stays "not at rest" is looked at again, taken as it is
        if time.monotonic() - last_window_check > 2:
            follow_window(shot)
        if args.auto_drag and keys.pressed(hotkeys.VK_F8):  # F8 toggles
            auto["on"] = not auto["on"]
            say("auto-drag resumed (F8)" if auto["on"] else "auto-drag paused (F8 resumes)")
            show(view[0], view[1].split(" | AUTO")[0] + auto_note(), view[3])
        if keys.pressed(hotkeys.VK_F9):
            print(time.strftime("%H:%M:%S ") + "F9 pressed", flush=True)  # (not through `say`: every press shows)
            said["last"] = ""
            one_step()
        if auto["awaiting"] is not None:
            if changed:
                auto["awaiting"], auto["misses"] = None, 0  # the game reacted to the drag
            elif time.monotonic() - auto["awaiting"] > NO_EFFECT_AFTER:
                auto["awaiting"], analysed = None, None  # (the board is read afresh, so a new drag is planned on what is there now)
                auto["misses"] += 1
                if args.auto_drag and auto["on"] and auto["misses"] <= MAX_RETRIES:
                    show([], "the drag had no effect: looking again", ("NO RESPONSE", ERROR))
                    say(f"the last drag had no effect (an animation still running, a dialog in the way?): reading the board again, "
                        f"retry {auto['misses']} of {MAX_RETRIES}")
                else:
                    paused = ": auto-drag paused (F8 resumes)" if args.auto_drag else ""
                    if args.auto_drag:
                        auto["on"] = False
                    show([], f"the drag had no effect{paused}", ("NO RESPONSE", ERROR))
                    say(f"the last drag had no effect (a dialog in the way?){paused}")
        if stable or not changed:
            said["moving"] = None
        if changed:
            auto["advice"] = None  # (set again below once the new board has its marks)
        if changed and not stable:
            if view[3][0] != "WAITING":
                show([], "the board is moving", ("WAITING", WAIT))
            analysed = waiting["since"] = None  # (the screen moves: not "stuck", the wait starts again once it is still)
            said["moving"] = said["moving"] or time.monotonic()
            if time.monotonic() - said["moving"] > MOVING_TOO_LONG:
                say(f"the screen has kept moving for {MOVING_TOO_LONG:.0f} s (an animation?): no marks until it is still")
        elif changed:
            show([], "reading the board and thinking", ("ANALYZING...", BUSY))
            started = time.monotonic()
            frame = V.read_frame(shot, prof, seen_origin["xy"])
            if frame is not None:
                seen_origin["xy"] = frame.origin
            if frame is None:
                if game["board"]:
                    game["board"], game["gone"] = False, time.monotonic()
                screen = V.read_screen(shot, prof)
                if screen in RESULTS:
                    show([], f"stage {screen}: {RESULTS[screen]}", (screen.upper(), READY if screen == "won" else ERROR))
                    say(f"stage {screen} (result screen)")
                    if rec is not None:
                        rec.result = screen
                elif screen == "no_room":
                    show([], "no room for the groups: Cancel and use an item, or OK loses the stage", ("NO ROOM", ERROR))
                    say("the game says: not enough empty slots (Cancel and use an item, or OK loses the stage)")
                else:
                    show([], "no game board on the device screen - open the minigame", ("NO BOARD", ERROR))
                    say("no game board on the device screen (a dialog or a menu)")
                if screen != "no_room":  # (Cancel brings the same board back)
                    tracker.reset()
                waiting["since"] = None
                analysed = sig
                auto["pending"] = None
            else:
                if rec is not None and not game["board"] and (
                        rec.result or (game["gone"] and time.monotonic() - game["gone"] > RECORD_AFTER)):
                    rec.new_game()  # the stage is over (its result seen, or the board long gone): the next board is a new stage
                game["board"] = True
                a = A.analyze(frame, tracker) if tracker.update(frame, force=stuck) else None
                waiting["since"] = (waiting["since"] or time.monotonic()) if a is None else None
                if a is None:
                    show([], "the board is changing (a merge or a clear)", ("WAITING", WAIT))
                else:
                    doubt = " | read with doubt: it looked like a merge in progress" if tracker.guessed else ""
                    show(A.build_marks(a, prof),
                         f"{A.status_line(a, prof)}{doubt} | {time.monotonic() - started:.1f}s{auto_note()}", ("READY", READY))
                    if tracker.guessed:
                        why = "; ".join(T.rest_problems(frame)) or "no reason found"
                        say(f"the screen stood still for {STUCK_AFTER:.0f} s but never looked like a board at rest ({why}): "
                            "advice from what it shows, with doubt (a stack may be misread)")
                    if a.tip:
                        say(a.tip)
                    auto["advice"] = (a, sig)
                    if auto["f9_since"] is not None:  # an F9 press that came before the board was ready
                        waited = time.monotonic() - auto["f9_since"]
                        if waited <= F9_WAITS:
                            one_step()
                        auto["f9_since"] = None
                analysed = sig
                auto["pending"] = None
                if a is not None and args.auto_drag and maybe_drag(a, sig):
                    auto["pending"] = (a, sig)
        if args.auto_drag and auto["pending"] is not None and not changed and stable:
            a, sig_a = auto["pending"]  # advice that was not allowed yet (start-up delay, F8 pause)
            auto["pending"] = (a, sig_a) if maybe_drag(a, sig_a) else None
        if rec is not None and (game["board"] or time.monotonic() - game["gone"] < RECORD_AFTER):
            rec.feed(shot)  # (the recorder keeps the settled screens; menus long after the game are left out)

    def tick() -> None:
        """One look at the device. Nothing that goes wrong in here may stop the advisor: errors are shown and the next
        tick tries again."""
        nonlocal analysed, prev
        try:
            step()
            delay = args.interval
        except KeyboardInterrupt:  # Ctrl+C or the launcher's Stop: end the window's loop
            say("stopping")
            overlay.root.quit()
            return
        except C.DeviceUnavailable as e:
            show([], f"device not responding, retrying ({e})", ("NO DEVICE", ERROR))
            say(f"the device does not respond, retrying every second ({e})")
            delay = 1000
        except Exception as e:  # noqa: BLE001 - keep advising; the next screen gets a fresh analysis
            import traceback

            traceback.print_exc()
            show([], f"error: {e} - retrying", ("ERROR", ERROR))
            say(f"error: {e} - retrying")
            analysed = prev = None
            delay = 1000
        overlay.root.after(delay, tick)

    overlay.root.after(100, tick)
    try:
        overlay.root.mainloop()
    except KeyboardInterrupt:
        pass
    keys.close()
    if rec is not None:
        rec.close()
        log.untee()
    source.close()
    return 0


def add_adb_options(p: argparse.ArgumentParser) -> None:
    p.add_argument("--serial", default=C.DEFAULT_SERIAL, help=f"ADB address of the device (default {C.DEFAULT_SERIAL})")
    p.add_argument("--adb-exe", help="path to adb.exe (default: on PATH, else BlueStacks' HD-Adb.exe)")


def _stop_when_input_closes() -> None:
    """Ctrl+C for this process once the launcher closes our input (its Stop button). On Windows this polls the pipe
    instead of waiting in a read."""
    if sys.platform != "win32":
        sys.stdin.read()
        _thread.interrupt_main()
        return
    import _winapi
    import msvcrt

    handle = msvcrt.get_osfhandle(sys.stdin.fileno())
    while True:
        try:
            _winapi.PeekNamedPipe(handle, 0)
        except OSError:  # the launcher closed its end
            _thread.interrupt_main()
            return
        time.sleep(0.3)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--profile", default=G.DEFAULT_NAME, help=f"game profile in profiles/ (available: {', '.join(G.available())})")
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="live overlay")
    r.add_argument("--interval", type=int, default=250, help="ms between screenshots")
    r.add_argument("--no-record", action="store_true", help="do not record the stages (each stage goes to recordings/<profile>/ by default)")
    r.add_argument("--auto-drag", action="store_true", help="drag the groups while the script is confident (sends real input to the game)")
    r.add_argument("--max-drags", type=int, default=200, help="stop dragging after this many drags")
    r.add_argument("--drag-ms", type=int, default=350, help="how long a drag lasts (ms)")
    r.add_argument("--drag-delay", type=float, default=0.8, help="seconds to wait after a drag before looking again")
    add_adb_options(r)
    r.set_defaults(fn=cmd_run)
    rec = sub.add_parser("record", help="save every settled screen while you play (test data for the tool)")
    rec.add_argument("--out", help="folder for the frames (default: recordings/<profile>/<date-time>)")
    rec.add_argument("--interval", type=int, default=250, help="ms between screenshots")
    add_adb_options(rec)
    rec.set_defaults(fn=cmd_record)
    ev = sub.add_parser("evaluate", help="which merge rule predicts the recorded stages best")
    ev.add_argument("recordings", nargs="*", help="recording folders (default: all of the profile)")
    ev.set_defaults(fn=cmd_evaluate)
    bm = sub.add_parser("benchmark", help="how well the solver plays simulated stages (win rate)")
    bm.add_argument("--games", type=int, default=200, help="games per stage and player (more: a narrower interval, longer)")
    bm.set_defaults(fn=cmd_benchmark)
    an = sub.add_parser("analyze", help="analyse one screenshot")
    an.add_argument("--image", required=True)
    an.add_argument("--out", help="annotated PNG")
    an.set_defaults(fn=cmd_analyze)
    args = p.parse_args()
    if hasattr(signal, "SIGBREAK"):  # Ctrl+Break ends like Ctrl+C
        signal.signal(signal.SIGBREAK, signal.default_int_handler)
    if os.environ.get("HELPER_STOP_ON_EOF"):  # started by a launcher: its Stop button closes our input
        threading.Thread(target=_stop_when_input_closes, daemon=True).start()
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
