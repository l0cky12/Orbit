"""Run the real supervisor on a Windows desktop with two Notepad windows. Uses its own test files."""

import ctypes as c
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

user = c.windll.user32
VK = {"ctrl": 0x11, "alt": 0x12, "escape": 0x1B}


def until(check, what, seconds=15):
    end = time.monotonic() + seconds
    while not (value := check()):
        assert time.monotonic() < end, f"Timed out: {what}"
        time.sleep(.1)
    return value


def window(text):
    found = []

    @c.WINFUNCTYPE(c.c_bool, c.c_void_p, c.c_void_p)
    def look(hwnd, _):
        title = c.create_unicode_buffer(300)
        user.GetWindowTextW(c.c_void_p(hwnd), title, 300)
        if text in title.value and user.IsWindowVisible(c.c_void_p(hwnd)):
            found.append(hwnd)
        return True

    user.EnumWindows(look, None)
    return found[0] if found else None


def main():
    user.SetProcessDpiAwarenessContext(c.c_void_p(-4))
    width, height = user.GetSystemMetrics(0), user.GetSystemMetrics(1)
    print(f"{sys.getwindowsversion()} {width}x{height}", flush=True)
    folder = Path(tempfile.mkdtemp())
    processes = []
    try:
        for index, name in enumerate(("First.txt", "Second.txt")):
            (folder / name).write_bytes(b"")
            processes.append(subprocess.Popen(["notepad.exe", str(folder / name)]))
            hwnd = until(lambda: window(name), f"{name} opens")
            user.MoveWindow(c.c_void_p(hwnd), index * width // 2, 0, width // 2, height * 3 // 4, True)
        session = subprocess.Popen([sys.executable, "-B", "-u", "-X", "utf8", "-m", "computer_use.windows"],
                                   cwd=Path(__file__).resolve().parents[2],
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8")
        processes.append(session)
        watchdog = threading.Timer(120, session.kill)
        watchdog.daemon = True
        watchdog.start()

        steps = []

        def send(**payload):
            print(json.dumps(payload), file=session.stdin, flush=True)

        def receive(expected="plan"):
            while (event := json.loads(session.stdout.readline() or '{"event": "nothing"}'))["event"] == "step":
                steps.append(event["text"])
            assert event["event"] == expected, event
            return event.get("observation") or event["message"]

        def act(**action):
            for _ in range(5):  # An unrelated repaint discards a plan, as it does for a model.
                send(action=action)
                seen = receive()
                last = seen["history"][-1]
                if last.startswith("{"):
                    return seen
                print("retry:", last, flush=True)
            raise AssertionError(f"{action} never went through")

        send(draft="Write two notes", direct_desktop=True)
        seen = receive()
        for name, x, text in (("First.txt", .25, "Friday, 9:30 é"), ("Second.txt", .75, "Thursday")):
            act(kind="focus", app=next(i for i, title in enumerate(seen["apps"], 1) if name in title))
            act(kind="click", x=x, y=.4)
            act(kind="type", text=text)
            seen = act(kind="key", keys=["Control", "s"])
            until(lambda: (folder / name).read_text("utf-8").strip() == text, f"{name} holds {text!r}")
        print("ok   switches apps, clicks, types and saves", flush=True)
        assert any(step.startswith("Typing in ") and "First.txt" in step for step in steps), steps
        print("ok   names each step and its window", flush=True)

        send(action=dict(kind="wait"))
        receive()
        for flags in (0, 2):
            user.keybd_event(VK["escape"], 0, flags, 0)
        assert receive("finished") == "Computer Use stopped."
        assert session.wait(timeout=10) == 0
        print("ok   Escape stops it", flush=True)
    finally:
        for process in processes:
            process.kill()


if __name__ == "__main__":
    main()
