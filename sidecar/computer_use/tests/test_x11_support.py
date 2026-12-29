"""Fixtures for the x11 tests: a private Xvfb + Openbox, and disposable probe apps.

This module contains no tests. It is also the probe application itself:

    python test_x11_support.py LOGFILE TITLE X Y W H [--class NAME] [--no-title-protect]

The probe is a plain Xlib window split into four colour quadrants (red, green / blue, yellow). It
writes one JSON line per event it receives (button, motion, key, enter/leave, focus, configure),
including whether the event was a synthetic XSendEvent. The tests read that log as the
independent record of what the application actually received.
"""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
PARENT = HERE.parent
sys.path.insert(0, str(PARENT))

RED, GREEN, BLUE, YELLOW = (255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 0)


def tools_available() -> bool:
    return all(shutil.which(t) for t in ("Xvfb", "openbox", "xdotool"))


# --------------------------------------------------------------------------- Xvfb / Openbox


class Server:
    """A throwaway X server (with a window manager) on a free display number."""

    def __init__(self, screen: str = "1280x800x24", composite: bool = True, wm: bool = True):
        self.procs: list[subprocess.Popen] = []
        self.apps: list[subprocess.Popen] = []
        self.dir = Path(os.environ.get("TMPDIR", "/tmp")) / f"x11test-{os.getpid()}-{time.monotonic_ns()}"
        self.dir.mkdir(parents=True)
        try:
            self._start(screen, composite, wm)
        except BaseException:
            self.close()
            raise

    def _start(self, screen: str, composite: bool, wm: bool) -> None:
        self.display = self._start_xvfb(screen, composite)
        self.env = {**os.environ, "DISPLAY": self.display}
        for name in ("WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_CONFIG_HOME"):
            self.env.pop(name, None)
        self.env.update(GDK_BACKEND="x11", HOME=str(self.dir), DBUS_SESSION_BUS_ADDRESS="disabled:", NO_AT_BRIDGE="1")
        if wm:
            self.procs.append(subprocess.Popen(["openbox"], env=self.env, stdout=subprocess.DEVNULL,
                                               stderr=subprocess.DEVNULL))
            self._wait(lambda: self.run("xprop", "-root", "_NET_SUPPORTING_WM_CHECK").stdout.count("window id"))

    def _start_xvfb(self, screen: str, composite: bool) -> str:
        for n in range(90, 190):
            if Path(f"/tmp/.X11-unix/X{n}").exists() or Path(f"/tmp/.X{n}-lock").exists():
                continue
            ext = ["+extension", "Composite"] if composite else ["-extension", "Composite"]
            p = subprocess.Popen(["Xvfb", f":{n}", "-screen", "0", screen, "-nolisten", "tcp",
                                  "+extension", "RANDR", *ext],
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.procs.append(p)
            for _ in range(100):
                if Path(f"/tmp/.X11-unix/X{n}").exists():
                    time.sleep(0.2)
                    if p.poll() is None:
                        return f":{n}"
                if p.poll() is not None:
                    break
                time.sleep(0.05)
            self._stop(p)
            self.procs.pop()
        raise RuntimeError("could not start Xvfb")

    @staticmethod
    def _wait(cond, timeout: float = 10.0):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if cond():
                return True
            time.sleep(0.05)
        raise TimeoutError("condition not met")

    def run(self, *cmd: str, check: bool = False) -> subprocess.CompletedProcess:
        return subprocess.run(cmd, env=self.env, capture_output=True, text=True, timeout=20, check=check)

    def probe(self, title: str = "probe", x: int = 100, y: int = 100, w: int = 400, h: int = 300,
              cls: str = "probeapp", pid: int | None = None) -> "Probe":
        return Probe(self, title, x, y, w, h, cls, pid)

    def gtk(self, title: str = "gtkapp"):
        """Start the GTK3 app; returns (process, logfile)."""
        log = self.dir / f"gtk-{time.monotonic_ns()}.log"
        log.write_text("")
        p = self.spawn(sys.executable, str(Path(__file__).resolve()), "gtk", str(log), title)
        self._wait(lambda: '"ready"' in log.read_text() and any(
            w["title"] == title for w in self.window_list()))
        time.sleep(0.5)
        return p, log

    def window_list(self) -> list[dict]:
        import x11

        return x11.windows(self.display)

    def spawn(self, *cmd: str, **kw) -> subprocess.Popen:
        p = subprocess.Popen(cmd, env=self.env, stdout=kw.get("stdout", subprocess.DEVNULL),
                             stderr=subprocess.DEVNULL)
        self.apps.append(p)
        return p

    @staticmethod
    def _stop(p: subprocess.Popen) -> None:
        if p.poll() is None:
            p.terminate()
        try:
            p.wait(timeout=5)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()

    def close(self) -> None:
        for p in reversed(self.procs + self.apps):
            self._stop(p)
        shutil.rmtree(self.dir, ignore_errors=True)

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.close()


def xdo(server: Server, *args: str) -> str:
    return server.run("xdotool", *args).stdout.strip()


class Probe:
    def __init__(self, server: Server, title: str, x: int, y: int, w: int, h: int, cls: str,
                 pid: int | None = None):
        self.server, self.title = server, title
        self.log = server.dir / f"{abs(hash((title, time.monotonic_ns())))}.log"
        self.log.write_text("")
        self.proc = server.spawn(
            sys.executable, str(Path(__file__).resolve()), str(self.log), title,
            str(x), str(y), str(w), str(h), "--class", cls, *(["--pid", str(pid)] if pid else []))
        Server._wait(lambda: any(e["t"] == "ready" for e in self.events()))
        self.id = int(next(e for e in self.events() if e["t"] == "ready")["id"])
        Server._wait(lambda: self.mapped_geometry() is not None)
        # the window manager decorates and places the window: put the client where we asked
        xdo(server, "windowmove", str(self.id), str(x), str(y))
        xdo(server, "windowsize", str(self.id), str(w), str(h))
        time.sleep(0.3)

    @property
    def wid(self) -> str:
        return f"{self.id:#x}"

    def events(self, kinds: tuple[str, ...] | None = None) -> list[dict]:
        out = []
        for line in self.log.read_text().splitlines():
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if kinds is None or e["t"] in kinds:
                out.append(e)
        return out

    def count(self, kinds: tuple[str, ...]) -> int:
        return len(self.events(kinds))

    def clear(self) -> None:
        self.log.write_text("")

    def mapped_geometry(self):
        """(x, y, w, h) of the client area in root coordinates, or None. Independent connection."""
        from Xlib import display, X

        d = display.Display(self.server.display)
        try:
            w = d.create_resource_object("window", self.id)
            a = w.get_attributes()
            if a.map_state != X.IsViewable:
                return None
            g = w.get_geometry()
            pos = d.screen().root.translate_coords(w, 0, 0)
            return pos.x, pos.y, g.width, g.height
        except Exception:
            return None
        finally:
            d.close()

    def focus(self) -> None:
        xdo(self.server, "windowfocus", str(self.id))
        time.sleep(0.2)

    def point(self, fx: float, fy: float) -> tuple[int, int]:
        x, y, w, h = self.mapped_geometry()
        return x + int(fx * w), y + int(fy * h)

    def wait_for(self, kinds: tuple[str, ...], n: int = 1, timeout: float = 5.0) -> list[dict]:
        Server._wait(lambda: self.count(kinds) >= n, timeout)
        return self.events(kinds)

    def stop(self) -> None:
        if self.proc.poll() is None:
            self.proc.terminate()
            self.proc.wait(timeout=5)


def pointer_state(server: Server) -> dict:
    """Pointer position, button/modifier mask and the keys that are down, from a fresh connection."""
    from Xlib import display

    d = display.Display(server.display)
    try:
        p = d.screen().root.query_pointer()
        keys = [i * 8 + b for i, byte in enumerate(d.query_keymap()) for b in range(8) if byte & (1 << b)]
        return {"x": p.root_x, "y": p.root_y, "mask": p.mask, "keys": keys}
    finally:
        d.close()


# --------------------------------------------------------------------------- the probe app


def _run_probe(argv: list[str]) -> None:
    from Xlib import X, XK, display, Xatom

    log_path, title, x, y, w, h = argv[0], argv[1], *map(int, argv[2:6])
    cls = argv[argv.index("--class") + 1] if "--class" in argv else "probeapp"
    pid = int(argv[argv.index("--pid") + 1]) if "--pid" in argv else os.getpid()
    d = display.Display()
    scr = d.screen()
    win = scr.root.create_window(
        x, y, w, h, 0, scr.root_depth, X.InputOutput, X.CopyFromParent,
        background_pixel=0x808080,
        event_mask=(X.ExposureMask | X.ButtonPressMask | X.ButtonReleaseMask | X.PointerMotionMask
                    | X.KeyPressMask | X.KeyReleaseMask | X.EnterWindowMask | X.LeaveWindowMask
                    | X.StructureNotifyMask | X.FocusChangeMask))
    win.set_wm_name(title)
    win.change_property(d.intern_atom("_NET_WM_NAME"), d.intern_atom("UTF8_STRING"), 8, title.encode())
    win.change_property(d.intern_atom("_NET_WM_PID"), Xatom.CARDINAL, 32, [pid])
    win.set_wm_class(cls, cls)
    win.set_wm_normal_hints(flags=0x5, x=x, y=y)  # USPosition|PPosition style hint
    win.map()
    gc = win.create_gc()
    log = open(log_path, "a", buffering=1)

    def rec(t: str, **kw) -> None:
        log.write(json.dumps({"t": t, "time": time.time(), **kw}) + "\n")

    def paint() -> None:
        g = win.get_geometry()
        cw, ch = g.width, g.height
        for (qx, qy, rgb) in ((0, 0, (255, 0, 0)), (1, 0, (0, 255, 0)), (0, 1, (0, 0, 255)),
                              (1, 1, (255, 255, 0))):
            gc.change(foreground=(rgb[0] << 16) | (rgb[1] << 8) | rgb[2])
            win.fill_rectangle(gc, qx * (cw // 2), qy * (ch // 2),
                               cw - cw // 2 if qx else cw // 2, ch - ch // 2 if qy else ch // 2)
        d.flush()

    def keysym_of(ev) -> int:
        shift = 1 if ev.state & X.ShiftMask else 0
        ks = d.keycode_to_keysym(ev.detail, shift)
        return ks or d.keycode_to_keysym(ev.detail, 0)

    rec("ready", id=win.id, pid=os.getpid())
    signal.signal(signal.SIGTERM, lambda *a: sys.exit(0))
    while True:
        ev = d.next_event()
        t = ev.type
        sent = bool(getattr(ev, "send_event", 0))
        if t == X.Expose:
            paint()
        elif t == X.ButtonPress:
            rec("press", b=ev.detail, x=ev.event_x, y=ev.event_y, rx=ev.root_x, ry=ev.root_y,
                state=ev.state, sent=sent)
        elif t == X.ButtonRelease:
            rec("release", b=ev.detail, x=ev.event_x, y=ev.event_y, rx=ev.root_x, ry=ev.root_y,
                state=ev.state, sent=sent)
        elif t == X.MotionNotify:
            rec("motion", x=ev.event_x, y=ev.event_y, rx=ev.root_x, ry=ev.root_y, state=ev.state, sent=sent)
        elif t == X.KeyPress:
            rec("key", down=True, code=ev.detail, keysym=keysym_of(ev), state=ev.state, sent=sent)
        elif t == X.KeyRelease:
            rec("key", down=False, code=ev.detail, keysym=keysym_of(ev), state=ev.state, sent=sent)
        elif t == X.EnterNotify:
            rec("enter", sent=sent)
        elif t == X.LeaveNotify:
            rec("leave", sent=sent)
        elif t == X.FocusIn:
            rec("focus", sent=sent)
        elif t == X.FocusOut:
            rec("unfocus", sent=sent)
        elif t == X.MappingNotify:
            d.refresh_keyboard_mapping(ev)
        elif t == X.ConfigureNotify:
            rec("configure", w=ev.width, h=ev.height)
            paint()


def _run_gtk(argv: list[str]) -> None:
    """GTK3 app: an entry that logs its text and a button that logs clicks (XInput2 toolkit)."""
    import gi

    gi.require_version("Gtk", "3.0")
    from gi.repository import Gtk

    log = open(argv[0], "a", buffering=1)
    win = Gtk.Window(title=argv[1])
    win.set_default_size(300, 120)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
    entry, button = Gtk.Entry(), Gtk.Button(label="press me")
    entry.connect("changed", lambda e: log.write(json.dumps({"t": "text", "value": e.get_text()}) + "\n"))
    button.connect("clicked", lambda b: log.write(json.dumps({"t": "clicked"}) + "\n"))
    box.pack_start(entry, True, True, 0)
    box.pack_start(button, True, True, 0)
    win.add(box)
    win.connect("destroy", Gtk.main_quit)
    win.show_all()
    log.write(json.dumps({"t": "ready"}) + "\n")
    Gtk.main()


if __name__ == "__main__":
    if sys.argv[1] == "gtk":
        _run_gtk(sys.argv[2:])
    else:
        _run_probe(sys.argv[1:])
