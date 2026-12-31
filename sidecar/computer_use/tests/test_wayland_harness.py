"""Test support: a disposable headless sway (wlroots) with two outputs, plus probe clients.

Sway stands in for Hyprland because Hyprland is not packaged for the CI image and a
nested compositor must not touch the real desktop. It speaks the same wlroots
protocols this backend uses (screencopy, virtual pointer/keyboard, ext-idle-notify).

Find the binary with $WL_TEST_SWAY (plus $WL_TEST_SWAY_LIBS for LD_LIBRARY_PATH) or
`sway` on PATH. Without one, the integration tests skip.
"""

from __future__ import annotations

import atexit
import ctypes
import ctypes.util
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

SIDECAR = Path(__file__).resolve().parents[2]
if str(SIDECAR) not in sys.path:
    sys.path.insert(0, str(SIDECAR))

from computer_use.wl_wire import Connection, ShmBuffer  # noqa: E402

OUT0 = (0, 0, 1280, 720)
OUT1 = (1280, 0, 800, 600)  # leaves a 800x120 gap below it in the 2080x720 bounding box

SWAY_CONF = """\
default_border none
focus_follows_mouse no
output HEADLESS-1 mode 1280x720 pos 0 0
output HEADLESS-2 mode 800x600 pos 1280 0
workspace 1 output HEADLESS-1
workspace 2 output HEADLESS-2
assign [app_id="probe0"] workspace number 1
assign [app_id="probe1"] workspace number 2
for_window [app_id="probe0"] fullscreen enable
for_window [app_id="probe1"] fullscreen enable
"""


def find_sway() -> tuple[str, str | None] | None:
    exe = os.environ.get("WL_TEST_SWAY") or shutil.which("sway")
    if not exe:
        return None
    libs = os.environ.get("WL_TEST_SWAY_LIBS")
    return exe, libs


class Sway:
    def __init__(self, exe: str, libs: str | None, inside: "Sway | None" = None):
        """In another Sway, the virtual devices there arrive here as real ones."""
        self.dir = tempfile.mkdtemp(prefix="wltest-")
        self.proc = None
        try:
            self._start(exe, libs, inside)
        except BaseException:
            self.stop()
            raise

    def _start(self, exe: str, libs: str | None, inside: "Sway | None") -> None:
        os.chmod(self.dir, 0o700)
        conf = os.path.join(self.dir, "sway.conf")
        Path(conf).write_text(SWAY_CONF)
        env = {
            "PATH": os.environ.get("PATH", ""),
            "XDG_RUNTIME_DIR": self.dir,
            "WLR_BACKENDS": "headless",
            "WLR_HEADLESS_OUTPUTS": "2",
            "WLR_RENDERER": "pixman",
            "WLR_LIBINPUT_NO_DEVICES": "1",
            "HOME": self.dir,
        }
        if inside:
            env.update(WLR_BACKENDS="wayland", WAYLAND_DISPLAY=inside.socket)
        if libs:
            env["LD_LIBRARY_PATH"] = libs
        self.env = env
        self.exe = exe
        with open(os.path.join(self.dir, "sway.log"), "w") as log:
            self.proc = subprocess.Popen(
                [exe, "-c", conf, "--unsupported-gpu"], env=env, stdout=log, stderr=log,
            )
        self.socket = os.path.join(self.dir, "wayland-1")
        deadline = time.monotonic() + 10
        while not os.path.exists(self.socket):
            if self.proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError("sway did not start:\n" + Path(self.dir, "sway.log").read_text())
            time.sleep(0.05)
        time.sleep(0.3)
        self.swaymsg_exe = os.path.join(os.path.dirname(exe), "swaymsg")

    def msg(self, *args: str) -> str:
        sock = next(p for p in Path(self.dir).glob("sway-ipc.*.sock"))
        env = dict(self.env, SWAYSOCK=str(sock))
        return subprocess.run([self.swaymsg_exe, *args], env=env, capture_output=True, text=True, timeout=10).stdout

    def connect(self) -> Connection:
        return Connection(self.socket)

    def stop(self) -> None:
        if self.proc is not None:
            self.proc.terminate()
            try:
                self.proc.wait(5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
        shutil.rmtree(self.dir, ignore_errors=True)


# -- libxkbcommon, to read what a client would really receive --------------------


def _xkb():
    lib = ctypes.CDLL(ctypes.util.find_library("xkbcommon"))
    vp, u32, cp = ctypes.c_void_p, ctypes.c_uint32, ctypes.c_char_p
    lib.xkb_context_new.restype = vp
    lib.xkb_context_new.argtypes = [ctypes.c_int]
    lib.xkb_keymap_new_from_string.restype = vp
    lib.xkb_keymap_new_from_string.argtypes = [vp, cp, ctypes.c_int, ctypes.c_int]
    lib.xkb_state_new.restype = vp
    lib.xkb_state_new.argtypes = [vp]
    lib.xkb_state_update_mask.argtypes = [vp, u32, u32, u32, u32, u32, u32]
    lib.xkb_state_key_get_one_sym.restype = u32
    lib.xkb_state_key_get_one_sym.argtypes = [vp, u32]
    lib.xkb_keysym_get_name.argtypes = [u32, cp, ctypes.c_size_t]
    lib.xkb_state_key_get_utf8.argtypes = [vp, u32, cp, ctypes.c_size_t]
    return lib


_XKB = None


def xkb():
    global _XKB
    if _XKB is None:
        _XKB = _xkb()
    return _XKB


def sym_name(sym: int) -> str:
    buf = ctypes.create_string_buffer(64)
    xkb().xkb_keysym_get_name(sym, buf, 64)
    return buf.value.decode()


class Probe(threading.Thread):
    """A fullscreen client on one output that records the input it receives."""

    def __init__(self, sway: Sway, index: int, color: tuple[int, int, int]):
        super().__init__(daemon=True)
        self.sway, self.index, self.color = sway, index, color
        self.offset = (OUT0, OUT1)[index][0]
        self.lock = threading.Lock()
        self.events: list[tuple] = []
        self.last: tuple[float, float, float] | None = None
        self.mods = 0
        self.mapped = threading.Event()
        self.error: BaseException | None = None
        self._closing = False
        self.sync_requests: queue.SimpleQueue[threading.Event] = queue.SimpleQueue()
        self._state = None
        self._ctx = None
        self._pointer = self._keyboard = None
        self._bufs: list[ShmBuffer] = []
        self._bufsize = (0, 0)
        self._size = (0, 0)
        self.start()

    def note(self, *ev) -> None:
        with self.lock:
            self.events.append(ev)
            if ev[0] in ("enter", "motion"):
                self.last = (time.monotonic(), self.offset + ev[1], ev[2])

    def take(self) -> list[tuple]:
        with self.lock:
            out, self.events = self.events, []
        return out

    def run(self) -> None:
        try:
            self._main()
        except BaseException as e:  # surfaced by the test that waits for `mapped`
            self.error = e

    def _main(self) -> None:
        c = self.conn = self.sway.connect()
        comp = c.bind("wl_compositor", 4)
        wm = c.bind("xdg_wm_base", 1)
        self.shm = c.bind("wl_shm", 1)
        seat = c.bind("wl_seat", 5)
        wm.on("ping", lambda serial: wm.pong(serial))
        seat.on("capabilities", lambda caps: self._caps(seat, caps))
        surface = comp.create_surface()
        xs = wm.get_xdg_surface(surface)
        top = xs.get_toplevel()
        top.set_title(f"probe{self.index}")
        top.set_app_id(f"probe{self.index}")
        top.on("configure", lambda w, h, states: setattr(self, "_size", (w, h)))
        xs.on("configure", lambda serial: self._configure(xs, surface, serial))
        surface.commit()
        try:
            while not self._closing:
                c.dispatch(0.01)
                if not self.sync_requests.empty():
                    ready = self.sync_requests.get()
                    c.roundtrip()
                    ready.set()
        finally:
            c.close()

    def _configure(self, xs, surface, serial: int) -> None:
        xs.ack_configure(serial)
        w, h = self._size if all(self._size) else (640, 480)  # 0x0: client picks until fullscreen arrives
        if (w, h) != self._bufsize:
            self._bufsize = (w, h)
            buf = ShmBuffer(self.conn, self.shm, w, h, w * 4, 1)
            r, g, b = self.color
            buf.map[:] = bytes((b, g, r, 255)) * (w * h)
            self._bufs.append(buf)
            surface.attach(buf.buffer, 0, 0)
            surface.damage_buffer(0, 0, w, h)
        surface.commit()
        if all(self._size):
            self.mapped.set()

    def _caps(self, seat, caps: int) -> None:
        if caps & 1 and self._pointer is None:
            self._pointer = p = seat.get_pointer()
            p.on("enter", lambda serial, surf, x, y: self.note("enter", x, y))
            p.on("leave", lambda serial, surf: self.note("leave"))
            p.on("motion", lambda t, x, y: self.note("motion", x, y))
            p.on("button", lambda serial, t, button, state: self.note("button", button, state))
            p.on("axis", lambda t, axis, value: self.note("axis", axis, value))
            p.on("axis_discrete", lambda axis, discrete: self.note("discrete", axis, discrete))
        elif not caps & 1:
            self._pointer = None
        if caps & 2 and self._keyboard is None:
            self._keyboard = k = seat.get_keyboard()
            k.on("keymap", self._keymap)
            k.on("modifiers", self._modifiers)
            k.on("key", self._key)
        elif not caps & 2:
            self._keyboard = None

    def _keymap(self, fmt: int, fd: int, size: int) -> None:
        data = os.pread(fd, size, 0) if fmt == 1 else b""
        os.close(fd)
        if fmt != 1:  # 0 = "no keymap" (the last keyboard went away)
            self._state = None
            return
        x = xkb()
        if self._ctx is None:
            self._ctx = x.xkb_context_new(0)
        km = x.xkb_keymap_new_from_string(self._ctx, data.split(b"\0", 1)[0], 1, 0)
        if not km:
            self.note("badkeymap")
            return
        self._state = x.xkb_state_new(km)
        self.note("keymap")

    def _modifiers(self, serial: int, dep: int, lat: int, lock: int, group: int) -> None:
        self.mods = dep
        if self._state:
            xkb().xkb_state_update_mask(self._state, dep, lat, lock, 0, 0, group)
        self.note("mods", dep)

    def _key(self, serial: int, t: int, code: int, state: int) -> None:
        if not self._state:
            self.note("key-nokeymap", code, state)
            return
        x = xkb()
        sym = x.xkb_state_key_get_one_sym(self._state, code + 8)
        buf = ctypes.create_string_buffer(16)
        x.xkb_state_key_get_utf8(self._state, code + 8, buf, 16)
        self.note("key", sym_name(sym), buf.value.decode(), state, self.mods)

    def close(self) -> None:
        self._closing = True
        self.join(2)


_SHARED: dict = {}


def _shared() -> tuple[Sway, list[Probe]]:
    """One sway + probe windows for the whole run (starting a compositor per class is slow)."""
    if "sway" not in _SHARED:
        found = find_sway()
        if not found:
            raise unittest.SkipTest("no sway binary (set WL_TEST_SWAY)")
        try:
            sway = Sway(*found)
        except RuntimeError as e:
            raise unittest.SkipTest(f"sway could not start headless: {e}") from e
        probes = []
        _SHARED.update(sway=sway, probes=probes)
        try:
            xkb()  # Resolve the shared library once before either probe handles a keymap.
            probes.append(Probe(sway, 0, (255, 0, 0)))
            probes.append(Probe(sway, 1, (0, 0, 255)))
            for p in probes:
                if not p.mapped.wait(10):
                    raise RuntimeError(f"probe {p.index} never mapped: {p.error!r}")
            time.sleep(0.3)
        except BaseException:
            _shutdown()
            raise
        atexit.register(_shutdown)
    return _SHARED["sway"], _SHARED["probes"]


def _shutdown() -> None:
    for p in _SHARED.pop("probes", []):
        p.close()
    sway = _SHARED.pop("sway", None)
    if sway:
        sway.stop()


class SwayCase(unittest.TestCase):
    """Shared two-output sway + two probe windows (red on output 0, blue on output 1)."""

    sway: Sway
    probes: list[Probe]

    @classmethod
    def setUpClass(cls) -> None:
        cls.sway, cls.probes = _shared()

    def drain(self) -> None:
        for p in self.probes:
            p.take()

    def events(self, probe: int, kind: str | None = None, settle: float = 0.15) -> list[tuple]:
        time.sleep(settle)
        with self.probes[probe].lock:
            evs = list(self.probes[probe].events)
        return [e for e in evs if kind is None or e[0] == kind]

    def pointer_global(self) -> tuple[float, float]:
        """Where the compositor currently has the pointer, in desktop pixels."""
        # The injector's roundtrip does not drain the two independent probe connections.
        ready = [threading.Event() for _ in self.probes]
        for probe, event in zip(self.probes, ready):
            probe.sync_requests.put(event)
        for probe, event in zip(self.probes, ready):
            if not event.wait(0.8):
                raise RuntimeError(f"probe {probe.index} failed to sync: {probe.error!r}")
        lasts = [p.last for p in self.probes if p.last]
        _, x, y = max(lasts)
        return x, y

    def focus(self, probe: int) -> None:
        self.sway.msg(f'[app_id="probe{probe}"]', "focus")
        time.sleep(0.2)
