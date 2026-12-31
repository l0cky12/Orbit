"""Plays the person on desktops that keep their input protocols private.

    person.py mutter|portal move|ctrl+s|x|wait ...

"mutter" uses GNOME's own remote desktop service and can also answer its permission dialog.
"portal" needs a desktop where the portal is allowed without a dialog.
"""

import sys
import time

KEYS = {"Tab": 0xFF09, "space": 0x20, "ctrl": 0xFFE3, "Shift": 0xFFE1}


def mutter():
    from gi.repository import Gio, GLib

    bus, name = Gio.bus_get_sync(Gio.BusType.SESSION), "org.gnome.Mutter.RemoteDesktop"

    def call(path, interface, method, signature="()", *args):
        return bus.call_sync(name, path, interface, method, GLib.Variant(signature, args), None, 0, 8000, None)

    session = call("/org/gnome/Mutter/RemoteDesktop", name, "CreateSession").unpack()[0]
    call(session, name + ".Session", "Start")
    return (lambda sym, down: call(session, name + ".Session", "NotifyKeyboardKeysym", "(ub)", sym, down),
            lambda dx, dy: call(session, name + ".Session", "NotifyPointerMotionRelative", "(dd)", dx, dy))


def portal():
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from computer_use import portal as desktop

    remote = desktop.RemoteDesktop(desktop.Session())
    return (lambda sym, down: remote.notify("NotifyKeyboardKeysym", "iu", sym, int(down)),
            lambda dx, dy: remote.notify("NotifyPointerMotion", "dd", dx, dy))


def main(kind, *actions):
    key, move = {"mutter": mutter, "portal": portal}[kind]()

    def chord(names):
        syms = [KEYS.get(name) or ord(name) for name in names.split("+")]
        for sym in syms:
            key(sym, True)
        time.sleep(.05)
        for sym in reversed(syms):
            key(sym, False)
        time.sleep(.25)

    chord("Shift")  # GNOME swallows the first key of a session.
    for action in actions:
        if action == "move":
            for _ in range(12):
                move(6.0, -4.0)
                time.sleep(.02)
        elif action == "wait":  # Unplugging these devices would count as input.
            time.sleep(200)
        else:
            chord(action)


if __name__ == "__main__":
    main(*sys.argv[1:])
