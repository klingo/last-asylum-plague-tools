"""A small launcher window for the Block Stacker Helper, so nothing needs to be typed.

    .venv/Scripts/python gui.py          (or double-click start_gui.bat)

Every button runs the matching `main.py` command in the background with the options chosen in the window, and shows
its output below. Stop ends the running command the way Ctrl+C does (a recording is saved): it closes the command's
input, which `main.py` watches when started from here.
"""

from __future__ import annotations

import importlib.util
import json
import os
import queue
import subprocess
import sys
import threading
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, ttk

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import capture as C  # noqa: E402
import game_profile as G  # noqa: E402

MAIN = HERE / "main.py"
ICON = HERE / "icon.ico"  # the window's and the taskbar's icon (`make_icon.py` draws it)
NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0
WRAP = 600  # px: line width of the explanations

HOW_IT_WORKS = (
    "The advisor takes a picture of BlueStacks after every move (through ADB), reads the three groups and every stack on "
    "the board, and works out where each group should go. It marks it on top of the game: numbered arrows from the "
    "group to its tile (green 1 first, then 2 and 3), and a red CLEAR box when an event item would help. You drag the "
    "groups yourself, press F9 to let it drag the first step once, or let it drag everything with Auto-drag.\n"
    "First time: switch on BlueStacks > Settings > Advanced > Android Debug Bridge, then click Check ADB."
)

TIPS = {
    "profile": "Which minigame you play. A profile holds the game's numbers (board lattice, colours, clear size). "
               "Every stage of that minigame works with it, the board layout is read from the screen.",
    "serial": "The ADB address shown in BlueStacks > Settings > Advanced (usually 127.0.0.1:5555).",
    "check": "Connects to BlueStacks, takes one picture and tells whether the game board is on screen. "
             "Use it first when something does not respond.",
    "advisor": "Starts the advisor: open the minigame and keep the BlueStacks window visible (not minimised). The "
               "badge at the top says WAITING (board moving), ANALYZING... or READY. While it runs, F9 drags the first "
               "step of the advice once (sends a real swipe to the game, only when you press it).",
    "auto": "The advisor drags the groups for you, but only when it is sure (the board matches what it expected, no "
            "event item needed); otherwise it waits for you. Sends real swipes to the game: it is untested, watch it. "
            "F8 pauses / resumes. F9 (also without Auto-drag) drags one step.",
    "rec_run": "Saves every stage you play with the advisor as a recording (one folder per stage), the test data for "
               "checking the rules. If you drag by hand, wait for READY: boards you pass while it is still ANALYZING are "
               "not recorded.",
    "record": "Records without the advisor (when you play without it). Start it before a stage and press Stop after "
              "the result screen. The advisor records by itself (Record stages).",
    "evaluate": "Replays every recorded stage and compares the game's merge rules the advisor could use: the one that "
                "predicts the recorded boards best is the one in use. Shows the table below.",
    "benchmark": "Plays simulated games of Stages 4, 5 and 6 with the solver (and two weaker players to compare) on all "
                 "processors and shows how often the solver wins on each. A few minutes. Use it after the solver changed.",
    "folder": "Opens the folder with this profile's recordings.",
    "analyse": "Picks a screenshot of the game, marks the advice on it and opens the result.",
}

IMPROVE = (
    "The game does not tell which stack a merge lands on, and the event items (Clear, Move, Refresh) were never "
    "recorded, so the advisor is only as good as the stages recorded so far. Play with the advisor (it records each stage), "
    "use each event item now and then and try other stages, then click Check the rules: if a rule other than the "
    "one in use fits better, tell Claude."
)


def build_command(action: str, profile: str, serial: str = "", auto_drag: bool = False, image: str | None = None,
                  out: str | None = None, record: bool = True) -> list[str]:
    """The `main.py` command line for a button (kept separate so it can be tested without a window)."""
    cmd = [sys.executable, "-u", str(MAIN), "--profile", profile, action]
    device = ["--serial", serial.strip() or C.DEFAULT_SERIAL]
    if action == "run":
        cmd += device + (["--auto-drag"] if auto_drag else []) + ([] if record else ["--no-record"])
    elif action == "record":
        cmd += device
    elif action == "analyze":
        cmd += ["--image", str(image), "--out", str(out)]
    return cmd


def describe_screen(img, profile: str) -> str:
    """Is the minigame board on screen? (Uses the chosen profile's lattice and colours.)"""
    import vision as V

    frame = V.read_frame(img, G.load(profile))
    if frame is None:
        return "No game board on screen right now (fine if you are not in the minigame)."
    stacks = sum(c.kind == "stack" for c in frame.cells)
    groups = sum(g is not None for g in frame.tray)
    return f"Game board visible: {len(frame.cells)} tiles, {stacks} with blocks, {groups} groups in the tray."


def recordings_summary(profile: str) -> str:
    """How many stages are recorded for the profile (`recordings/<profile>/<run>/game.json`), how many of them were won (the
    advisor saw the Victory screen) and lost (every other one), and their boards."""
    folder = G.recordings_dir(profile)
    boards = stages = won = lost = 0
    for meta in sorted(folder.glob("*/game.json")) if folder.exists() else []:
        try:
            data = json.loads(meta.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        boards += len(data.get("frames", []))
        stages += 1
        won += data.get("result") == "won"
        lost += data.get("result") != "won"
    if not stages:
        return "No recordings yet. Play with the advisor (Record stages is on) or click Start recording."
    return f"{stages} recorded stage{'s' if stages != 1 else ''} ({won} won, {lost} lost), {boards} boards."


def missing_numba() -> bool:
    """numba compiles the solver; the commands run with this same Python."""
    return importlib.util.find_spec("numba") is None


def solver_summary() -> str:
    """The solver's last benchmark result as text (the benchmark module needs numba, like everything that plays)."""
    if missing_numba():
        return "numba is missing: install it to test the solver."
    import benchmark

    return benchmark.summary()


def note(parent: tk.Widget, text: str, row: int) -> None:
    """A grey guiding line under a group of buttons."""
    ttk.Label(parent, text=text, foreground="#555", wraplength=WRAP, justify="left").grid(
        row=row, column=0, columnspan=5, sticky="w", padx=8, pady=(0, 6)
    )


class Tip:
    """The explanation of a button, shown while the mouse rests on it."""

    def __init__(self, widget: tk.Widget, text: str):
        self.widget, self.text, self.window = widget, text, None
        widget.bind("<Enter>", self.show)
        widget.bind("<Leave>", self.hide)

    def show(self, _=None) -> None:
        if self.window:
            return
        self.window = tk.Toplevel(self.widget)
        self.window.wm_overrideredirect(True)
        self.window.attributes("-topmost", True)  # above the launcher, even when that is kept on top
        x, y = self.widget.winfo_rootx() + 12, self.widget.winfo_rooty() + self.widget.winfo_height() + 4
        self.window.wm_geometry(f"+{x}+{y}")
        tk.Label(self.window, text=self.text, wraplength=380, justify="left", background="#ffffe8", relief="solid",
                 borderwidth=1, padx=6, pady=4).pack()

    def hide(self, _=None) -> None:
        if self.window:
            self.window.destroy()
            self.window = None


def tip(widget: tk.Widget, key: str) -> tk.Widget:
    Tip(widget, TIPS[key])
    return widget


class Launcher:
    def __init__(self, root: tk.Tk):
        self.root = root
        self.proc: subprocess.Popen | None = None
        self.after_finish = None  # called once the running command has ended (analyse: open the result)
        self.lines: queue.Queue = queue.Queue()  # output lines, None = command ended, ("data", text) = recordings summary
        self.action = ""  # the running command
        root.title("Last Asylum: Plague - Block Stacker Helper")
        try:
            root.iconbitmap(default=str(ICON))
        except tk.TclError:  # no .ico support on this platform: the default icon stays
            pass
        root.minsize(640, 560)
        pad = {"padx": 8, "pady": 4}

        how = ttk.LabelFrame(root, text="How it works")
        how.pack(fill="x", **pad)
        ttk.Label(how, text=HOW_IT_WORKS, wraplength=WRAP, justify="left").pack(anchor="w", padx=8, pady=4)

        top = ttk.Frame(root)
        top.pack(fill="x", **pad)
        ttk.Label(top, text="Game profile").grid(row=0, column=0, sticky="w", padx=(0, 8))
        profiles = G.available() or [G.DEFAULT_NAME]
        self.profile = tk.StringVar(value=G.DEFAULT_NAME if G.DEFAULT_NAME in profiles else profiles[0])
        box = tip(ttk.Combobox(top, textvariable=self.profile, values=profiles, state="readonly", width=22), "profile")
        box.grid(row=0, column=1, sticky="w")
        box.bind("<<ComboboxSelected>>", lambda e: self.refresh_data(), add="+")
        ttk.Label(top, text="Device (ADB address)").grid(row=1, column=0, sticky="w", padx=(0, 8))
        dev = ttk.Frame(top)
        dev.grid(row=1, column=1, sticky="w")
        self.serial = tk.StringVar(value=C.DEFAULT_SERIAL)
        tip(ttk.Entry(dev, textvariable=self.serial, width=18), "serial").pack(side="left")
        tip(ttk.Button(dev, text="Check ADB", command=self.check_adb), "check").pack(side="left", padx=6)
        note(top, "Hover over any button for details.", row=2)
        if missing_numba():  # the solver needs it: say so where it cannot be missed
            ttk.Label(top, text=f"numba is missing - the advisor cannot start. Install it with:\n"
                                f"{sys.executable} -m pip install numba",
                      foreground="#b00020", wraplength=WRAP, justify="left").grid(row=3, column=0, columnspan=3, sticky="w")

        play = ttk.LabelFrame(root, text="Play")
        play.pack(fill="x", **pad)
        self.auto_drag = tk.BooleanVar(value=False)
        self.record = tk.BooleanVar(value=True)
        tip(ttk.Button(play, text="Start advisor", command=self.start_run), "advisor").grid(row=0, column=0, **pad)
        tip(ttk.Checkbutton(play, text="Auto-drag", variable=self.auto_drag), "auto").grid(row=0, column=1, sticky="w")
        tip(ttk.Checkbutton(play, text="Record stages", variable=self.record), "rec_run").grid(row=0, column=2, sticky="w")
        note(play, "Start the advisor, open the minigame and play. F8 pauses Auto-drag, F9 drags one step. Each stage is recorded unless "
                   "Record stages is off.", row=1)

        data = ttk.LabelFrame(root, text="Improve the rules")
        data.pack(fill="x", **pad)
        tip(ttk.Button(data, text="Start recording", command=lambda: self.start("record")), "record").grid(row=0, column=0, sticky="w", **pad)
        tip(ttk.Button(data, text="Check the rules", command=lambda: self.start("evaluate")), "evaluate").grid(row=0, column=1, sticky="w", **pad)
        tip(ttk.Button(data, text="Open recordings folder", command=self.open_recordings), "folder").grid(row=0, column=2, sticky="w", **pad)
        tip(ttk.Button(data, text="Analyse a screenshot...", command=self.analyze), "analyse").grid(row=0, column=3, sticky="w", **pad)
        note(data, IMPROVE, row=1)
        self.data_status = tk.StringVar(value="")
        ttk.Label(data, textvariable=self.data_status, wraplength=WRAP, justify="left", font=("Segoe UI", 9, "bold")).grid(
            row=2, column=0, columnspan=5, sticky="w", padx=8, pady=(0, 6))

        quality = ttk.LabelFrame(root, text="How good is the solver?")
        quality.pack(fill="x", **pad)
        tip(ttk.Button(quality, text="Test the solver", command=lambda: self.start("benchmark")), "benchmark").grid(
            row=0, column=0, sticky="w", **pad)
        self.solver_status = tk.StringVar(value="")
        ttk.Label(quality, textvariable=self.solver_status, wraplength=WRAP - 140, justify="left", font=("Segoe UI", 9, "bold")).grid(
            row=0, column=1, sticky="w", padx=8)

        bar = ttk.Frame(root)
        bar.pack(fill="x", **pad)
        self.status = tk.StringVar(value="Idle")
        ttk.Label(bar, textvariable=self.status).pack(side="left")
        self.stop_button = ttk.Button(bar, text="Stop", command=self.stop, state="disabled")
        self.stop_button.pack(side="right")

        self.log = tk.Text(root, height=10, wrap="word", state="disabled", font=("Consolas", 9))
        self.log.pack(fill="both", expand=True, **pad)
        root.protocol("WM_DELETE_WINDOW", self.close)
        root.after(100, self.pump)
        root.after(300, self.refresh_data)

    # --- actions -------------------------------------------------------------------------------------------------
    def options(self) -> dict:
        return {"profile": self.profile.get(), "serial": self.serial.get()}

    def check_adb(self) -> None:
        """Runs in the background so the window stays responsive while adb connects."""
        serial, profile = self.serial.get().strip() or C.DEFAULT_SERIAL, self.profile.get()
        self.write(f"> checking ADB {serial}...\n")

        def work() -> None:
            ok, msg = C.check_adb(serial, board=lambda img: describe_screen(img, profile))
            self.lines.put(("OK  " if ok else "!!  ") + msg.replace("\n", "\n    ") + "\n")

        threading.Thread(target=work, daemon=True).start()

    def refresh_data(self) -> None:
        self.data_status.set(recordings_summary(self.profile.get()))
        self.solver_status.set(solver_summary())

    def start_run(self) -> None:
        self.start("run", auto_drag=self.auto_drag.get(), record=self.record.get())

    def start(self, action: str, **extra) -> None:
        if self.proc is not None and self.proc.poll() is not None:  # it ended, but the window missed it
            self.finished()
        if self.proc is not None:
            self.write(f"! {self.status.get()} - press Stop first\n")
            return
        cmd = build_command(action, **self.options(), **extra)
        self.action = action
        self.write(f"> {action}\n")
        env = {**os.environ, "HELPER_STOP_ON_EOF": "1", "PYTHONIOENCODING": "utf-8"}
        self.proc = subprocess.Popen(cmd, cwd=HERE, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                     text=True, creationflags=NO_WINDOW, bufsize=1, encoding="utf-8", errors="replace", env=env)
        threading.Thread(target=self.read, args=(self.proc,), daemon=True).start()
        self.status.set(f"Running: {action}")
        if action in ("record", "run", "benchmark"):
            self.after_finish = self.refresh_data
        self.stop_button.configure(state="normal")

    def analyze(self) -> None:
        image = filedialog.askopenfilename(title="Screenshot of the game", filetypes=[("Images", "*.png *.jpg *.jpeg"), ("All", "*.*")])
        if image:
            out = Path(image).with_name(Path(image).stem + "_analysed.png")
            self.start("analyze", image=image, out=str(out))
            self.after_finish = lambda: os.startfile(out) if out.exists() else None

    def stop(self) -> None:
        if self.proc is None:
            return
        if self.proc.poll() is not None:  # it ended already
            self.finished()
            return
        self.write("> stopping...\n")
        try:
            self.proc.stdin.close()  # main.py takes that as Ctrl+C: it saves, then ends
        except OSError:
            self.proc.terminate()
        self.root.after(8000, self.kill_if_running, self.proc)

    def kill_if_running(self, proc: subprocess.Popen) -> None:
        if proc.poll() is None:
            proc.kill()

    def open_recordings(self) -> None:
        folder = G.recordings_dir(self.profile.get())
        folder.mkdir(parents=True, exist_ok=True)
        os.startfile(folder)

    def close(self) -> None:
        if self.proc is not None:
            self.stop()
            self.root.after(800, self.root.destroy)
        else:
            self.root.destroy()

    # --- output --------------------------------------------------------------------------------------------------
    def read(self, proc: subprocess.Popen) -> None:
        for line in proc.stdout:
            self.lines.put(line)
        proc.wait()
        self.lines.put(f"> finished (exit {proc.returncode})\n")
        self.lines.put(None)  # end marker

    def pump(self) -> None:
        """Move the command's output into the window. It must keep running whatever a line holds: if it stopped, the
        window would never learn that a command ended (and refuse every button with "press Stop first")."""
        try:
            while True:
                line = self.lines.get_nowait()
                if line is None:  # the command ended
                    self.finished()
                else:
                    self.write(line)
        except queue.Empty:
            pass
        except Exception as e:  # noqa: BLE001 - show it, and keep pumping
            self.write(f"!! {e}\n")
        finally:
            self.root.after(100, self.pump)

    def finished(self) -> None:
        self.proc = None
        self.status.set("Idle")
        self.stop_button.configure(state="disabled")
        if self.after_finish:
            after, self.after_finish = self.after_finish, None
            after()

    def write(self, text: str) -> None:
        self.log.configure(state="normal")
        self.log.insert("end", text)
        self.log.see("end")
        self.log.configure(state="disabled")


def main() -> None:
    root = tk.Tk()
    Launcher(root)
    root.mainloop()


if __name__ == "__main__":
    main()
