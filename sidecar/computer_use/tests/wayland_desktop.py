"""Run the real supervisor inside a disposable Hyprland, Sway or other wlroots session.

Start it from that session with Mousepad installed. The bot's part is scripted. A second set of virtual
devices plays the person. In a virtual machine, PERSON can name a command that uses the emulated keyboard
and mouse instead. It takes "move" or keys such as "ctrl+s". In a nested session, PERSON_DISPLAY can name the
display around it, and the devices there play the person. On a desktop with portals, DIALOG names a command
that answers the permission dialog.
"""

import json
import os
from pathlib import Path
import select
import shlex
import subprocess
import sys
import tempfile
import time

SIDECAR = Path(__file__).resolve().parents[2]
HYPRLAND = "HYPRLAND_INSTANCE_SIGNATURE" in os.environ
SWAY = "SWAYSOCK" in os.environ
sys.path.insert(0, str(SIDECAR))


def control(*args):
    return subprocess.run(["hyprctl" if HYPRLAND else "swaymsg", *args], capture_output=True, text=True, timeout=20).stdout


def until(check, what, seconds=20):
    end = time.monotonic() + seconds
    while not (value := check()):
        assert time.monotonic() < end, f"Timed out: {what}"
        time.sleep(.1)
    return value


def open_titles():
    if HYPRLAND:
        return control("clients")
    if SWAY:
        return control("-t", "get_tree")
    from computer_use.wl_guard import WlrWindows
    from computer_use.wl_wire import Connection
    conn = Connection()
    listed = conn.has_global("zwlr_foreign_toplevel_manager_v1")
    titles = str(WlrWindows(conn).windows()) if listed else None
    conn.close()
    return titles


def inside(name):
    """A point in the window, as a share of the whole desktop."""
    if not HYPRLAND and not SWAY:
        return {"x": .5, "y": .5}
    if HYPRLAND:
        screens = [(m["x"], m["y"], m["width"] / m["scale"], m["height"] / m["scale"])
                   for m in json.loads(control("monitors", "-j"))]
        window = next(w["at"] + w["size"] for w in json.loads(control("clients", "-j")) if name in w["title"])
    else:
        def box(node):
            return [node["rect"][k] for k in ("x", "y", "width", "height")]

        screens = [box(output) for output in json.loads(control("-t", "get_outputs"))]
        pending = [json.loads(control("-t", "get_tree"))]
        while not (pending[0].get("pid") and name in (pending[0]["name"] or "")):
            node = pending.pop(0)
            pending += node["nodes"] + node["floating_nodes"]
        window = box(pending[0])
    left, top = (min(screen[i] for screen in screens) for i in (0, 1))
    right, bottom = (max(screen[i] + screen[i + 2] for screen in screens) for i in (0, 1))
    return {"x": (window[0] + window[2] / 2 - left) / (right - left),
            "y": (window[1] + window[3] / 2 - top) / (bottom - top)}


def virtual_person():
    from computer_use.wl_input import Keyboard, Pointer
    from computer_use.wl_keys import resolve_key
    from computer_use.wl_wire import Connection, now_ms

    def sleep(seconds):
        conn.roundtrip()
        time.sleep(seconds)

    conn = Connection(os.environ.get("PERSON_DISPLAY"))
    seat = conn.bind("wl_seat", max_version=7)
    pointer, keyboard = (device(conn, seat, sleep, lambda: None) for device in (Pointer, Keyboard))

    def act(what):
        if what == "move":
            for _ in range(12):
                pointer.dev.motion(now_ms(), 6.0, -4.0)
                pointer.dev.frame()
                sleep(.02)
        else:
            names = {"ctrl": "Control", "alt": "Alt"}
            keyboard.chord([resolve_key(names.get(k, k)) for k in what.split("+")])
        sleep(.2)

    return act


def exercise(person, picture=None):
    folder = Path(tempfile.mkdtemp())
    editors = []
    try:
        unseen = open_titles() is None
        # Without any window list, a slow first editor could open over the second one unnoticed. KDE has a list of its own.
        alone = unseen and "KDE" not in os.environ.get("XDG_CURRENT_DESKTOP", "")
        for name in ("Second.txt",) if alone else ("First.txt", "Second.txt"):
            (folder / name).write_text("")
            editors.append(subprocess.Popen(["mousepad", "--disable-server", str(folder / name)]))
            if unseen:
                time.sleep(float(os.environ.get("OPENS_IN", 10)))
            else:
                until(lambda: name in open_titles(), f"{name} opens", 40)
        time.sleep(1)
        session = subprocess.Popen([sys.executable, "-B", "-u", "-m", "computer_use.session"], cwd=SIDECAR,
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        editors.append(session)

        def send(**payload):
            print(json.dumps(payload), file=session.stdin, flush=True)

        def receive(expected="plan"):
            assert select.select([session.stdout], [], [], 40)[0], "Supervisor timed out"
            while (event := json.loads(session.stdout.readline()))["event"] == "step":
                assert event["text"], "Every step has a line for the chat"
            if event["event"] == "hideWindow":
                assert not HYPRLAND and not SWAY, "Skydocked has to stay visible here"
                send()
                return receive(expected)
            assert event["event"] == expected, event.get("message")
            return event.get("observation") or event["message"]

        def act(**action):
            for _ in range(5):  # An unrelated repaint discards a plan, as it does for a model.
                send(action=action)
                seen = receive()
                last = seen["history"][-1]
                if last.startswith("{"):
                    assert json.loads(last)["kind"] == action["kind"], last
                    return seen
                print("retry:", last, flush=True)
            raise AssertionError(f"{action} never went through")

        def saved(name, text):
            until(lambda: (folder / name).read_text().strip() == text, f"{name} is {text!r}, not {(folder / name).read_text()!r}", 5)

        def stopped_by_touch():
            send(action=dict(kind="type", text="z" * 2000))
            step = json.loads(session.stdout.readline())
            assert step["event"] == "step", step  # The bot is typing now.
            assert not select.select([session.stdout], [], [], 1)[0], "It stopped before the person did anything"
            person("move")
            moved = time.monotonic()
            message = receive("finished")
            took = time.monotonic() - moved
            assert "you used the mouse" in message, message
            assert took < 4, f"It took {took:.1f} s to stop"  # The farewell on the pill takes one second of this.
            assert session.wait(timeout=10) == 0
            person("x")
            person("ctrl+s")
            note = until(lambda: "z" in (t := (folder / "Second.txt").read_text()) and t, "the note is saved")
            assert note.strip().endswith("x") and 0 < note.count("z") < 2000, note
            print(f"ok   stops when the person moves the mouse, {took:.1f} s later", flush=True)

        send(draft="Write two notes", selection={}, direct_desktop=True)
        if dialog := os.environ.get("DIALOG"):
            subprocess.Popen(shlex.split(dialog))
        seen = receive()
        print("apps:", seen.get("apps"), flush=True)
        if not seen.get("apps"):  # GNOME keeps its window list private.
            act(kind="click", x=.5, y=.5)
            text = os.environ.get("TEXT", "Thursday, 9:30 é€")  # Cinnamon and Pantheon only type what the layout has.
            act(kind="type", text=text)
            act(kind="key", keys=["Control", "s"])
            saved("Second.txt", text)
            print("ok   clicks, types and saves", flush=True)
            return stopped_by_touch()
        for name, text in (("First.txt", "Friday, 9:30 é"), ("Second.txt", "Thursday")):
            act(kind="focus", app=next(i for i, title in enumerate(seen["apps"], 1) if name in title))
            act(kind="type", text=text)
            seen = act(kind="key", keys=["Control", "s"])
            saved(name, text)
        print("ok   switches apps, types and saves", flush=True)
        for name, text in (("First.txt", "Friday, 9:30 é"), ("Second.txt", "Thursday")):
            if not HYPRLAND and not SWAY:  # Windows overlap and their places are unknown.
                seen = act(kind="focus", app=next(i for i, title in enumerate(seen["apps"], 1) if name in title))
            act(kind="click", **inside(name))
            act(kind="key", keys=["End"])
            act(kind="type", text="!")
            act(kind="key", keys=["Control", "s"])
            saved(name, text + "!")
        print("ok   clicks each window", flush=True)

        if not HYPRLAND and not SWAY:
            return stopped_by_touch()

        person("move")
        send(action=dict(kind="type", text="Discard this"))
        last = receive()["history"][-1]
        assert last.startswith(("User took over", "Interrupted")), last
        print("ok   waits after the person moves the mouse", flush=True)

        control("reload")
        time.sleep(2.5)
        send(action=dict(kind="wait"))
        receive()
        send(action=dict(kind="type", text="z" * 250))
        time.sleep(1.5)
        # Escape of a virtual keyboard is the bot's.
        person("Escape" if "PERSON_DISPLAY" in os.environ or "PERSON" in os.environ else "ctrl+alt+Escape")
        assert receive("finished") == "Computer Use stopped."
        assert session.wait(timeout=10) == 0
        print("ok   stops while typing, after a configuration reload", flush=True)

        person("x")
        person("ctrl+s")
        note = until(lambda: "z" in (t := (folder / "Second.txt").read_text()) and t, "the note is saved")
        assert note.strip().endswith("x") and 0 < note.count("z") < 250 and "Discard" not in note, note
        print(f"ok   {note.count('z')} of 250 letters, then the person's own keys work", flush=True)
        if HYPRLAND:
            assert "emergency-stop" not in control("binds")
            print("ok   removes its shortcut", flush=True)
    finally:
        if picture:
            subprocess.run(["grim", picture])
        for process in editors:
            process.terminate()


if __name__ == "__main__":
    command = shlex.split(os.environ.get("PERSON", ""))
    exercise((lambda what: subprocess.run([*command, what], check=True)) if command else virtual_person(), *sys.argv[1:])
