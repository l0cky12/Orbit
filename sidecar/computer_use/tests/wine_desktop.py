"""Run the Windows supervisor under Wine in a disposable Xvfb display and prefix.

Pass a Windows python.exe with Pillow installed. The interpreter must be able
to import computer_use from sidecar (add it to python311._pth for embedded Python).
"""

import json
import os
from pathlib import Path
import select
import subprocess
import sys
import time

from test_x11_support import Server


def exercise(server, python, stop):
    wine = os.getenv("WINELOADER", "wine")
    server.env.update(WINEPREFIX=str(server.dir / "wine"), WINEDLLOVERRIDES="mscoree,mshtml=")
    server.spawn("xcompmgr", "-n")

    def mouse(*args):
        return server.run("xdotool", *args, check=True).stdout

    def editor(name, program, x):
        note = server.dir / name
        note.write_bytes(b"Test\r\n")
        server.spawn(wine, program, "Z:" + str(note).replace("/", "\\"))
        server._wait(lambda: server.run("xdotool", "search", "--onlyvisible", "--name", name).stdout, 30)
        window = mouse("search", "--onlyvisible", "--name", name).splitlines()[-1]
        mouse("windowmove", window, x, "100", "windowsize", window, "550", "530", "windowactivate", window)
        time.sleep(.5)
        return note

    first = editor("Notes.txt", "notepad.exe", "64")
    second = editor("Project.txt", r"C:\Program Files\Windows NT\Accessories\wordpad.exe", "666")
    mouse("mousemove", "180", "510")
    session = subprocess.Popen([wine, str(python), "-B", "-u", "-X", "utf8", "-m", "computer_use.windows"],
                               cwd=Path(__file__).resolve().parents[2], env=server.env,
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    server.apps.append(session)

    def send(**payload):
        print(json.dumps(payload), file=session.stdin, flush=True)

    def receive(expected="plan"):
        assert select.select([session.stdout], [], [], 8)[0], "Supervisor timed out"
        while (event := json.loads(session.stdout.readline()))["event"] == "step":
            pass
        assert event["event"] == expected, event.get("message")
        return event.get("observation")

    send(draft="Save two disposable notes", direct_desktop=True)
    observation = receive()
    for file, x, message in ((first, .22, "Friday meeting"), (second, .75, "Thursday agenda")):
        index = next(i for i, title in enumerate(observation["apps"], 1) if file.name in title)
        for action in (dict(kind="focus", app=index), dict(kind="click", x=x, y=.4),
                       dict(kind="type", text=message), dict(kind="key", keys=["Control", "s"])):
            send(action=action)
            observation = receive()
            assert json.loads(observation["history"][-1])["kind"] == action["kind"]
            assert "X=180\nY=510\n" in mouse("getmouselocation", "--shell")
        assert file.read_bytes() == b"Test\r\n" + message.encode()

    # Moving the mouse does not interrupt.
    mouse("mousemove", "375", "440")
    time.sleep(.3)
    send(action=dict(kind="wait"))
    assert "User took over" not in receive()["history"][-1]
    # A click makes the bot wait and look again. Nothing needs to be pressed.
    mouse("click", "1")
    send(action=dict(kind="type", text="Discard this"))
    assert not select.select([session.stdout], [], [], .5)[0]
    assert "User took over" in receive()["history"][-1]
    # A long drag: the bot waits for the drop.
    mouse("mousedown", "1")
    time.sleep(.3)
    send(action=dict(kind="type", text="Discard this"))
    assert not select.select([session.stdout], [], [], 1.6)[0], "The bot resumed during a drag"
    mouse("mouseup", "1")
    assert "User took over" in receive()["history"][-1]
    if stop == "button":
        mouse("mousemove", str(1280 // 2 + 85), str(800 - 58 - 19), "click", "1")
    else:
        mouse("key", "Escape")
    receive("finished")
    assert session.wait(timeout=5) == 0


if __name__ == "__main__":
    with Server() as desktop:
        exercise(desktop, Path(sys.argv[1]).resolve(), "button" if "--button" in sys.argv else "shortcut")
    print("Verified both files, stationary mouse, stale input rejection after a click, and stop.")
