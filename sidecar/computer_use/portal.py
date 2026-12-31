"""Desktop control through xdg-desktop-portal, for GNOME, KDE Plasma, COSMIC and others.

The desktop shows its own permission dialog at the start of every session. Pictures come from
ScreenCast over PipeWire, input goes through RemoteDesktop. Only the parts that differ from the
wlroots protocols live here. Wayland decides when to act, pause and stop.
"""

from __future__ import annotations

import os
import re
import time
from typing import Callable

from PIL import Image

from .wl_capture import Layout, Output
from .wl_guard import IdleWatcher, StopChannel, TouchStop, WlrWindows, protected
from .wl_keys import Key, resolve_key
from .wl_wire import WaylandError, WaylandUnsupported

BUS, PATH = "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop"
PORTAL = "org.freedesktop.portal."
APP_ID = "io.github.l0cky12.Orbit"
KEYBOARD, POINTER, MONITOR, CURSOR_IN_PICTURE = 1, 2, 1, 2
# How to undo the orientation that a desktop attaches to its frames.
TURNS = {"rotate-90": Image.ROTATE_270, "rotate-180": Image.ROTATE_180, "rotate-270": Image.ROTATE_90,
         "flip-rotate-0": Image.FLIP_LEFT_RIGHT, "flip-rotate-90": Image.TRANSVERSE,
         "flip-rotate-180": Image.FLIP_TOP_BOTTOM, "flip-rotate-270": Image.TRANSPOSE}
ANSWER_S = 120.0  # how long the person may take with a permission dialog


class Session:
    """The D-Bus side: one portal session with its requests and signals."""

    def __init__(self, tick: Callable[[], None] = lambda: None) -> None:
        """`tick` runs while a dialog is open."""
        from gi.repository import Gio, GLib

        self.tick = tick

        self.Gio, self.GLib = Gio, GLib
        self.closed = False
        self.count = 0
        try:
            self.bus = Gio.bus_get_sync(Gio.BusType.SESSION)
        except GLib.Error as e:
            raise WaylandUnsupported(f"There is no session bus: {e.message}") from e
        try:  # The desktop then shows the name of the app in its dialog. Only an installed app has one.
            self.call(PORTAL.replace("portal.", "host.portal.") + "Registry", "Register", "(sa{sv})", APP_ID, {})
        except WaylandError:
            pass

    def call(self, interface: str, method: str, signature: str, *args, bus: str = BUS, path: str = PATH, timeout=10000):
        try:
            return self.bus.call_sync(bus, path, interface, method, self.GLib.Variant(signature, args),
                                      None, self.Gio.DBusCallFlags.NONE, timeout, None).unpack()
        except self.GLib.Error as e:
            raise WaylandError(f"{interface}.{method} failed: {e.message}") from e

    def listen(self, interface: str, signal: str, path: str | None, handler: Callable[..., None]) -> int:
        return self.bus.signal_subscribe(BUS, interface, signal, path, None, self.Gio.DBusSignalFlags.NONE,
                                         lambda *a: handler(*a[5].unpack()))

    def pump(self) -> None:
        context = self.GLib.MainContext.default()
        while context.iteration(False):
            pass

    def request(self, portal: str, method: str, signature: str, *args, **options) -> dict:
        """Call a portal method that answers later, perhaps after a dialog."""
        self.count += 1
        token = f"skydocked{self.count}"
        answers: list[tuple] = []
        sender = self.bus.get_unique_name()[1:].replace(".", "_")
        subscription = self.listen(PORTAL + "Request", "Response", f"{PATH}/request/{sender}/{token}",
                                   lambda *answer: answers.append(answer))
        try:
            options["handle_token"] = self.GLib.Variant("s", token)
            self.call(PORTAL + portal, method, signature, *args, options)
            deadline = time.monotonic() + ANSWER_S
            while not answers:
                if time.monotonic() > deadline:
                    raise WaylandUnsupported("The desktop's permission dialog was not answered.")
                self.pump()
                self.tick()
                time.sleep(0.01)
        finally:
            self.bus.signal_unsubscribe(subscription)
        code, results = answers[0]
        if code:
            raise WaylandUnsupported("The desktop did not allow Computer Use." if code == 1
                                     else f"The desktop's portal could not start ({method}).")
        return results


class RemoteDesktop:
    """A portal session that may see every shared monitor and send input."""

    def __init__(self, session: Session) -> None:
        self.session = s = session
        text = lambda value: s.GLib.Variant("s", value)  # noqa: E731
        number = lambda value: s.GLib.Variant("u", value)  # noqa: E731
        self.handle = s.request("RemoteDesktop", "CreateSession", "(a{sv})",
                                session_handle_token=text(f"skydocked{os.getpid()}"))["session_handle"]
        s.listen(PORTAL + "Session", "Closed", self.handle, lambda *_: setattr(s, "closed", True))
        s.request("RemoteDesktop", "SelectDevices", "(oa{sv})", self.handle, types=number(KEYBOARD | POINTER))
        s.request("ScreenCast", "SelectSources", "(oa{sv})", self.handle, types=number(MONITOR),
                  multiple=s.GLib.Variant("b", True), cursor_mode=number(CURSOR_IN_PICTURE))
        try:
            s.call(PORTAL + "Clipboard", "RequestClipboard", "(oa{sv})", self.handle, {})
        except WaylandError:
            pass  # Only needed for characters that the keyboard layout lacks.
        result = s.request("RemoteDesktop", "Start", "(osa{sv})", self.handle, "")
        self.clipboard = bool(result.get("clipboard_enabled"))
        self.streams = result.get("streams") or []
        if result.get("devices", 0) & (KEYBOARD | POINTER) != KEYBOARD | POINTER:
            self.close()
            raise WaylandUnsupported("Turn on “Allow Remote Interaction” in the desktop's dialog, then share again.")
        if not self.streams:
            self.close()
            raise WaylandUnsupported("Choose at least one screen in the desktop's dialog.")

    def notify(self, method: str, signature: str, *args) -> None:
        self.session.call(PORTAL + "RemoteDesktop", method, f"(oa{{sv}}{signature})", self.handle, {}, *args)

    def pipewire(self) -> int:
        s = self.session
        try:
            reply, fds = s.bus.call_with_unix_fd_list_sync(
                BUS, PATH, PORTAL + "ScreenCast", "OpenPipeWireRemote",
                s.GLib.Variant("(oa{sv})", (self.handle, {})), None, s.Gio.DBusCallFlags.NONE, 10000, None, None)
        except s.GLib.Error as e:
            raise WaylandError(f"The desktop did not share its picture: {e.message}") from e
        return fds.get(reply.unpack()[0])

    def close(self) -> None:
        try:
            self.session.call(PORTAL + "Session", "Close", "()", path=self.handle)
        except WaylandError:
            pass  # The person already ended it.


class Capturer:
    """The newest frame of every shared monitor, placed as on the desktop."""

    def __init__(self, remote: RemoteDesktop):
        import gi

        try:
            gi.require_version("Gst", "1.0")
            from gi.repository import Gst
            Gst.init(None)
            if not Gst.ElementFactory.find("pipewiresrc") or not Gst.ElementFactory.find("videoconvert"):
                raise ValueError
        except (ImportError, ValueError):
            raise WaylandUnsupported(
                "Computer Use on this desktop needs GStreamer with PipeWire. Install gst-plugin-pipewire and "
                "gst-plugins-base on Arch, or gir1.2-gstreamer-1.0, gstreamer1.0-pipewire and "
                "gstreamer1.0-plugins-base on Debian and Ubuntu.") from None
        self.Gst = Gst
        outputs = []
        self.pipes = []
        self.last: dict[int, Image.Image] = {}
        for node, info in remote.streams:
            (x, y), (w, h) = info.get("position", (0, 0)), info["size"]
            pipe = Gst.parse_launch(
                f"pipewiresrc fd={remote.pipewire()} path={node} always-copy=true do-timestamp=true ! videoconvert ! "
                "video/x-raw,format=RGB ! appsink name=out max-buffers=1 drop=true sync=false")
            pipe.set_state(Gst.State.PLAYING)
            self.pipes.append(pipe)
            outputs.append(Output(node, None, str(node), x, y, w, h))
        left, top = min(o.x for o in outputs), min(o.y for o in outputs)
        self._layout = Layout(tuple(outputs), left, top, max(o.x + o.w for o in outputs) - left,
                              max(o.y + o.h for o in outputs) - top)

    def layout(self) -> Layout:
        return self._layout

    def capture(self) -> Image.Image:
        canvas = Image.new("RGB", (self._layout.w, self._layout.h))
        for output, pipe in zip(self._layout.outputs, self.pipes):
            canvas.paste(self._frame(output, pipe), (output.x - self._layout.x, output.y - self._layout.y))
        return canvas

    def _frame(self, output: Output, pipe) -> Image.Image:
        # A compositor only sends a frame when something changed. No news means the last one still holds.
        first = output.wl not in self.last
        sample = pipe.get_by_name("out").emit("try-pull-sample", (10 if first else 0.15) * self.Gst.SECOND)
        while sample and (newer := pipe.get_by_name("out").emit("try-pull-sample", 0)):
            sample = newer
        if sample:
            shape = sample.get_caps().get_structure(0)
            w, h = shape.get_value("width"), shape.get_value("height")
            buffer = sample.get_buffer()
            ok, data = buffer.map(self.Gst.MapFlags.READ)
            try:
                image = Image.frombytes("RGB", (w, h), bytes(data.data), "raw", "RGB", (w * 3 + 3) & ~3, 1)
            finally:
                buffer.unmap(data)
            tags = pipe.get_by_name("out").get_static_pad("sink").get_sticky_event(self.Gst.EventType.TAG, 0)
            turn = TURNS.get(tags.parse_tag().get_string("image-orientation")[1]) if tags else None
            if turn is not None:
                image = image.transpose(turn)
            self.last[output.wl] = image if image.size == (output.w, output.h) else image.resize((output.w, output.h))
        elif first:
            raise WaylandError("The desktop shared a screen but sent no picture.")
        return self.last[output.wl]

    def close(self) -> None:
        for pipe in self.pipes:
            pipe.set_state(self.Gst.State.NULL)


class PointerDevice:
    """The requests that wl_input.Pointer sends to a wlr virtual pointer, as portal calls."""

    def __init__(self, remote: RemoteDesktop, layout: Layout):
        self.remote, self.layout = remote, layout

    def motion(self, _time, dx: float, dy: float) -> None:
        self.remote.notify("NotifyPointerMotion", "dd", dx, dy)

    def motion_absolute(self, _time, x: int, y: int, _w: int, _h: int) -> None:
        x, y = x + self.layout.x, y + self.layout.y
        output = next(o for o in self.layout.outputs if o.x <= x < o.x + o.w and o.y <= y < o.y + o.h)
        self.remote.notify("NotifyPointerMotionAbsolute", "udd", output.wl, float(x - output.x), float(y - output.y))

    def button(self, _time, code: int, state: int) -> None:
        self.remote.notify("NotifyPointerButton", "iu", code, state)

    def axis_discrete(self, _time, axis: int, _value: float, steps: int) -> None:
        self.remote.notify("NotifyPointerAxisDiscrete", "ui", axis, steps)

    def axis(self, *_) -> None:
        return None

    axis_source = frame = destroy = axis


class Keyboard:
    """Same calls as wl_input.Keyboard. The desktop turns each keysym into a key of the person's layout."""

    HOLD, GAP, CHUNK = 0.012, 0.004, 8

    def __init__(self, remote: RemoteDesktop, sleep: Callable[[float], None], tick: Callable[[], None],
                 typeable: Callable[[str], bool]):
        self.remote, self.sleep, self.tick, self.typeable = remote, sleep, tick, typeable
        self.down: list[int] = []

    # COSMIC does not apply a modifier that is sent as a symbol.
    MODIFIERS = {0xFFE3: 29, 0xFFE1: 42, 0xFFE9: 56, 0xFFEB: 125}

    def _key(self, sym: int, down: bool) -> None:
        if sym in self.MODIFIERS:
            self.remote.notify("NotifyKeyboardKeycode", "iu", self.MODIFIERS[sym], int(down))
        else:
            self.remote.notify("NotifyKeyboardKeysym", "iu", sym, int(down))
        self.down.append(sym) if down else self.down.remove(sym)

    def warm_up(self) -> None:
        """GNOME swallows the first key of a session."""
        self.chord([resolve_key("Shift")])

    def chord(self, keys: list[Key]) -> None:
        try:
            for key in keys:
                self.tick()
                self._key(key.sym, True)
                self.sleep(self.HOLD)
        finally:
            self.release_all()

    def type_text(self, text: str, gap: Callable[[], None]) -> None:
        # Split into runs that the layout has and runs that it lacks.
        runs = re.findall(r"\x01+|[^\x01]+", "".join(c if c in "\n\t" or self.typeable(c) else "\x01" for c in text))
        at = 0
        for run in runs:
            part = text[at:at + len(run)]
            at += len(run)
            if run[0] == "\x01":
                self._paste(part)
                gap()
                continue
            for start in range(0, len(part), self.CHUNK):
                if start:
                    gap()
                for char in part[start:start + self.CHUNK]:
                    self.tick()
                    sym = {"\n": 0xFF0D, "\t": 0xFF09}.get(char) or (ord(char) if ord(char) < 256 else 0x1000000 + ord(char))
                    try:
                        self._key(sym, True)
                        self.sleep(self.GAP)
                    finally:
                        self.release_all()
                    self.sleep(self.GAP)

    def _paste(self, text: str) -> None:
        if not self.remote.clipboard:
            raise WaylandError(f"Your keyboard layout has no key for {text[0]!r}, and the clipboard is not shared.")
        s, clipboard = self.remote.session, PORTAL + "Clipboard"
        served: list[int] = []

        def serve(_session, _mime, serial):
            reply, fds = s.bus.call_with_unix_fd_list_sync(
                BUS, PATH, clipboard, "SelectionWrite", s.GLib.Variant("(ou)", (self.remote.handle, serial)),
                None, s.Gio.DBusCallFlags.NONE, 5000, None, None)
            with os.fdopen(fds.get(reply.unpack()[0]), "wb") as pipe:
                pipe.write(text.encode())
            s.call(clipboard, "SelectionWriteDone", "(oub)", self.remote.handle, serial, True)
            served.append(serial)

        subscription = s.listen(clipboard, "SelectionTransfer", PATH, serve)
        try:
            kinds = s.GLib.Variant("as", ["text/plain;charset=utf-8", "text/plain", "UTF8_STRING"])
            s.call(clipboard, "SetSelection", "(oa{sv})", self.remote.handle, {"mime_types": kinds})
            self.sleep(0.05)
            self.chord([resolve_key("Control"), resolve_key("v")])
            deadline = time.monotonic() + 2.0
            while not served and time.monotonic() < deadline:
                self.sleep(0.02)
            if not served:
                raise WaylandError(f"The application did not accept {text!r}.")
            self.sleep(0.1)
        finally:
            s.bus.signal_unsubscribe(subscription)

    def release_all(self) -> None:
        for sym in reversed(list(self.down)):
            self._key(sym, False)

    def destroy(self) -> None:
        self.release_all()


class MutterIdle:
    """Idle time from GNOME's own monitor, with the interface of wl_guard.IdleWatcher."""

    input_only = True
    poll_s = 0.005  # It has to be asked. ext-idle-notify reports by itself.

    def __init__(self, session: Session, timeout_ms: int, on_resumed: Callable[[], None]):
        self.session, self.timeout_ms, self.on_resumed = session, timeout_ms, on_resumed
        self.was_idle = False
        self._read()

    def _read(self) -> int:
        name = "org.gnome.Mutter.IdleMonitor"
        return self.session.call(name, "GetIdletime", "()", bus=name, path="/org/gnome/Mutter/IdleMonitor/Core")[0]

    @property
    def idle(self) -> bool:
        idle = self._read() >= self.timeout_ms
        if self.was_idle and not idle:
            self.was_idle = False
            self.on_resumed()
        self.was_idle = idle
        return idle

    def close(self) -> None:
        return None


class KWinWindows:
    """KDE Plasma's window list, from the service behind its search box."""

    path = "KWin"

    def __init__(self, session: Session):
        self.session = session

    def _all(self) -> dict[tuple, str]:
        found = self.session.call("org.kde.krunner1", "Match", "(s)", "", bus="org.kde.KWin", path="/WindowsRunner")[0]
        return {(match[0], match[2]): match[1] for match in found if match[0].startswith("0_")}

    def windows(self) -> list[tuple[tuple, str]]:
        return [(key, title) for key, title in self._all().items() if title and not protected(None, key[1], title)]

    def focus(self, identity: tuple) -> None:
        self.session.call("org.kde.krunner1", "Run", "(ss)", identity[0], "", bus="org.kde.KWin", path="/WindowsRunner")

    def active(self) -> tuple[None, str]:
        return None, ""  # KWin does not say. The next screenshot shows it.

    def cursor_pos(self) -> None:
        return None

    def guard_input(self, x=None, y=None) -> None:
        for (window, app), title in self._all().items() if x is not None else ():
            info = self.session.call("org.kde.KWin", "getWindowInfo", "(s)", window[2:], bus="org.kde.KWin", path="/KWin")[0]
            # Our own border and pill are in the list too. They let clicks through or only offer to stop.
            if info.get("pid") != os.getpid() and protected(info.get("pid"), app, title) and not info.get("minimized") \
                    and info["x"] <= x < info["x"] + info["width"] and info["y"] <= y < info["y"] + info["height"]:
                raise WaylandError("Skydocked cannot send input to its own windows.")


class PortalStop(StopChannel):
    """Ctrl+Alt+Escape through the GlobalShortcuts portal."""

    def __init__(self, session: Session):
        super().__init__()
        self.session = session
        text = lambda value: session.GLib.Variant("s", value)  # noqa: E731
        self.handle = session.request("GlobalShortcuts", "CreateSession", "(a{sv})",
                                      session_handle_token=text(f"skydockedstop{os.getpid()}"))["session_handle"]
        session.listen(PORTAL + "GlobalShortcuts", "Activated", PATH, self._pressed)
        shortcut = ("emergency-stop", {"description": text("Stop Computer Use"), "preferred_trigger": text("CTRL+ALT+Escape")})
        bound = session.request("GlobalShortcuts", "BindShortcuts", "(oa(sa{sv})sa{sv})", self.handle, [shortcut], "")
        if not bound.get("shortcuts"):
            raise WaylandUnsupported("The desktop did not bind the stop shortcut.")

    def _pressed(self, handle: str, name: str, *_) -> None:
        if handle == self.handle and name == "emergency-stop":
            self.triggered = True

    def prove(self, press: Callable[[], None]) -> None:
        press()
        deadline = time.monotonic() + 2.0
        while not self.triggered:
            if time.monotonic() > deadline:
                raise WaylandUnsupported("The desktop did not deliver the stop shortcut.")
            self.session.pump()
            time.sleep(0.01)
        self.triggered = False


def idle_watcher(conn, seat, session: Session, timeout_ms: int, on_resumed: Callable[[], None]):
    if conn.has_global("ext_idle_notifier_v1"):
        return IdleWatcher(conn, seat, timeout_ms, on_resumed)
    try:
        return MutterIdle(session, timeout_ms, on_resumed)
    except WaylandError:
        raise WaylandUnsupported("This desktop does not report when you use the mouse or keyboard, "
                                 "so Computer Use could not step aside. Log in to an X11 session.") from None


def stop_channel(session: Session) -> StopChannel:
    """A real shortcut if the desktop and the person allow one. Otherwise touching anything is the stop."""
    try:
        return PortalStop(session)
    except WaylandError:
        return TouchStop()


def window_list(conn, session: Session):
    if conn.has_global("zwlr_foreign_toplevel_manager_v1"):
        return WlrWindows(conn)
    try:
        windows = KWinWindows(session)
        windows.windows()
        return windows
    except WaylandError:
        return None  # GNOME keeps its list private. The bot can still click its way to another window.


def typeable(idle) -> Callable[[str], bool]:
    """Whether the desktop can type a character. GNOME only types what the person's keyboard layout has."""
    if not isinstance(idle, MutterIdle):
        return lambda char: True
    from gi.repository import Gdk

    keymap = Gdk.Keymap.get_for_display(Gdk.Display.get_default())
    return lambda char: keymap.get_entries_for_keyval(Gdk.unicode_to_keyval(ord(char)))[0]


def offered() -> bool:
    from . import wl_portal

    report = wl_portal.probe()
    return report.capabilities.get("remote_desktop", 0) & 3 == 3 and report.capabilities.get("screencast", 0) & 1 == 1

