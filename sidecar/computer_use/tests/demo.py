"""Exercise the real X11 backend against disposable native apps on a new Xvfb."""
import argparse
import contextlib
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))


def check(argv):
    return subprocess.check_output(argv, text=True, timeout=6).strip()


def read(pipe, timeout=10):
    if not select.select([pipe], [], [], timeout)[0]:
        raise TimeoutError("The test app did not confirm its state.")
    result = pipe.readline().strip()
    if not result:
        raise RuntimeError("The test process closed.")
    return result


@contextlib.contextmanager
def launch(*args):
    with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as app:
        try:
            yield app
        finally:
            app.terminate()


class TestSupervisor:
    def __init__(self):
        self.actions = 0

    def approve(self, action, _):
        if self.actions or action["kind"] != "click" or not (0.25 < action["x"] < 0.75 and 0.28 < action["y"] < 0.72):
            raise AssertionError(f"Unexpected model input: {action}")
        self.actions += 1

    def checkpoint(self):
        return False

    def announce(self, action):
        pass

    def finish(self, word):
        pass

    def wait(self, seconds):
        time.sleep(seconds)


@contextlib.contextmanager
def record(path):
    with subprocess.Popen([
        "ffmpeg", "-loglevel", "error", "-y", "-f", "x11grab", "-video_size", "640x640",
        "-framerate", "20", "-i", os.environ["DISPLAY"], "-pix_fmt", "yuv420p",
        "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", str(path)
    ]) as recorder:
        try:
            yield
        finally:
            recorder.send_signal(signal.SIGINT)


def editor():
    from x11 import X11
    note = Path.home() / "sample.txt"
    note.write_text("")
    with launch("mousepad", "--disable-server", str(note)):
        check(["xdotool", "search", "--sync", "--onlyvisible", "--name", "sample.txt", "windowactivate", "--sync"])
        time.sleep(0.6)
        with X11(None) as desktop:
            desktop.perform(dict(kind="type", text="A disposable note"))
            desktop.perform(dict(kind="key", keys=["Control", "s"]))
            time.sleep(0.6)
            assert note.read_text().strip() == "A disposable note"
            print("Mousepad file verified", flush=True)
            with launch("xcalc", "-geometry", "420x550+60+50"):
                check(["xdotool", "search", "--sync", "--name", "Calculator", "windowactivate", "--sync"])
                time.sleep(0.5)
                desktop.perform(dict(kind="key", keys=["Alt", "Tab"]))
                time.sleep(0.5)
                assert "sample.txt" in check(["xdotool", "getactivewindow", "getwindowname"])
                desktop.perform(dict(kind="key", keys=["Control", "a"]))
                desktop.perform(dict(kind="type", text="Back in the editor"))
                desktop.perform(dict(kind="key", keys=["Control", "s"]))
                time.sleep(0.5)
                assert note.read_text().strip() == "Back in the editor"
                print("Alt+Tab returned to the editor and saved the right file", flush=True)


def exercise(output, model):
    from x11 import X11
    from controller import run
    with launch("openbox"):
        time.sleep(1)
        editor()
        with launch("xcalc", "-geometry", "420x550+60+50"):
            check(["xdotool", "search", "--sync", "--name", "Calculator", "windowactivate", "--sync"])
            time.sleep(0.5)
            desktop = X11(None)
            try:
                for key in ("7", "KP_Add", "5", "Return"):
                    desktop.perform(dict(kind="key", keys=[key]))
                desktop.perform(dict(kind="click", x=410/640, y=100/640))
                assert check(["xclip", "-o"]) == "12"
                desktop.capture().save(output / "calculator.png")
                print("XCalc selected result = 12", flush=True)
            finally:
                desktop.close()
        with launch(sys.executable, str(HERE / "player.py")) as player:
            assert read(player.stdout) == "ready"
            time.sleep(0.5)
            surface = X11(None)
            before = surface.capture()
            before.save(output / "before.png")
            if model:
                with launch("node", str(HERE / "live-model.mjs"), model) as llm:
                    def decide(frame):
                        start = time.monotonic()
                        llm.stdin.write(json.dumps(frame) + "\n")
                        llm.stdin.flush()
                        answer = json.loads(read(llm.stdout, 185))
                        print(f"{time.monotonic()-start:.2f}s", answer, flush=True)
                        return answer
                    report = run(surface, TestSupervisor(), "Click Start once. When Playing is visible, report success.",
                                 "desktop", decide, lambda _: [])
                    print(report, flush=True)
                    assert report.startswith("Model report:")
                surface = X11(None)
            else:
                surface.perform(dict(kind="click", x=0.5, y=0.5))
            try:
                assert read(player.stdout) == "playing"
                time.sleep(0.35)
                surface.capture().save(output / "playing.png")
                surface.perform(dict(kind="key", keys=["space"]))
                assert read(player.stdout) == "paused"
                time.sleep(0.35)
                surface.capture().save(output / "paused.png")
                print("GStreamer confirmed playing and paused", flush=True)
            finally:
                surface.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--model")
    parser.add_argument("--record", action="store_true")
    parser.add_argument("--output", type=Path, default=Path("artifacts/computer-use"))
    args = parser.parse_args()
    args.output.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory() as home, subprocess.Popen(
        ["Xvfb", "-displayfd", "1", "-screen", "0", "640x640x24", "-nolisten", "tcp"],
        stdout=subprocess.PIPE, text=True,
    ) as display:
        try:
            os.environ.update(HOME=home, DISPLAY=":" + read(display.stdout), GDK_BACKEND="x11")
            for name in ("WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "XDG_CONFIG_HOME"):
                os.environ.pop(name, None)
            os.environ.update(DBUS_SESSION_BUS_ADDRESS="disabled:", GSETTINGS_BACKEND="memory", NO_AT_BRIDGE="1", GTK_USE_PORTAL="0")
            with record(args.output / "native.mp4") if args.record else contextlib.nullcontext():
                exercise(args.output, args.model)
        finally:
            display.terminate()
