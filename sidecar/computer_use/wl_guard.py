"""Safety plumbing: compositor IPC, the emergency-stop shortcut, input-idle watching.

* Emergency stop = Escape on the person's own keyboards, bound in the running
  compositor for the length of the session. The compositor tells us when it is
  pressed, whatever window has focus. The bot's virtual keyboard is left out, so
  the bot can press Escape in an app. The user's configuration files are never
  touched. A configuration reload drops the shortcut, so it is checked again all
  the time.
* Physical-input detection = ext-idle-notify-v1. The compositor tells us when
  *anyone* sent input after a quiet period, which is how we notice a human.
* Pointer drift (Hyprland IPC cursor position) catches the mouse moving
  between our own steps.
"""

from __future__ import annotations

import json
import os
import re
import signal
import socket
import struct
import time
from contextlib import contextmanager
from typing import Any, Callable

from .wl_wire import Connection, Proxy, WaylandError, WaylandUnsupported

APP_ID = "computer-use"
SHORTCUT_ID = "emergency-stop"
SHORTCUT_ARG = f"{APP_ID}:{SHORTCUT_ID}"
# The only changes we ever ask Hyprland for: {name: (argument, hyprlang, Lua)}. Its socket can run
# arbitrary commands (exec, exit, ...), so nothing outside this table is sent.
_FLAGS = ("locked = true, submap_universal = true, dont_inhibit = true, non_consuming = true, ignore_mods = true, "
          "device = {{ inclusive = false, list = {{ {0} }} }}")
VIRTUAL_KEYBOARD = r"hl-virtual-keyboard[-.\w]*"
HYPR_COMMANDS = {
    # The argument lists the virtual keyboards. Only Lua can leave them out of a bind, so hyprlang keeps keys
    # that a bot never needs. One Lua command replaces an older bind, also one that a killed session left.
    "bind": (rf'"{VIRTUAL_KEYBOARD}"(?:, "{VIRTUAL_KEYBOARD}")*',
             f"keyword binddlpu CTRL ALT, Escape, {SHORTCUT_ARG}, global, {SHORTCUT_ARG}",
             "eval if computer_use_stop then computer_use_stop:remove() end "
             f'computer_use_stop = hl.bind("Escape", hl.dsp.global("{SHORTCUT_ARG}"), '
             f'{{{{ description = "{SHORTCUT_ARG}", ' + _FLAGS + " }})"),
    "unbind": ("", "keyword unbind CTRL ALT, Escape",
               "eval if computer_use_stop then computer_use_stop:remove() computer_use_stop = nil end"),
    "global": (re.escape(SHORTCUT_ARG), "dispatch global {0}", 'dispatch hl.dsp.global("{0}")'),
    "movecursor": (r"(-?\d+) (-?\d+)", "dispatch movecursor {1} {2}",
                   "dispatch hl.dsp.cursor.move({{ x = {1}, y = {2} }})"),
    "focuswindow": (r"0x[0-9a-f]+", "dispatch focuswindow address:{0}",
                    'dispatch hl.dsp.focus({{ window = "address:{0}" }})'),
}


def protected(pid, *names) -> bool:
    """Skydocked's own windows never receive the bot's input."""
    return pid in (os.getpid(), os.getppid()) or any(
        own in (name or "").lower() for name in names for own in ("orbit", "skydocked"))


class Unsent(WaylandError):
    """Nothing reached the application. The model hears why and can try something else."""

    reason = "unsent"


OWN_WINDOW = "Skydocked cannot send input to its own windows. Use another app."


class HyprIPC:
    def __init__(self, path: str):
        self.path = path
        # Hyprland 0.55 and later can use a Lua configuration, which changes every command.
        try:
            self.lua = json.loads(self.request("j/status")).get("configProvider") == "lua"
        except ValueError:
            self.lua = False

    @classmethod
    def detect(cls) -> "HyprIPC | None":
        sig = os.environ.get("HYPRLAND_INSTANCE_SIGNATURE")
        if not sig:
            return None
        runtime = os.environ.get("XDG_RUNTIME_DIR", "")
        for base in (os.path.join(runtime, "hypr"), "/tmp/hypr"):
            path = os.path.join(base, sig, ".socket.sock")
            if os.path.exists(path):
                return cls(path)
        return None

    def request(self, command: str, timeout: float = 2.0) -> str:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM | socket.SOCK_CLOEXEC)
        s.settimeout(timeout)
        try:
            s.connect(self.path)
            s.sendall(command.encode())
            chunks = []
            while True:
                data = s.recv(65536)
                if not data:
                    break
                chunks.append(data)
        except OSError as e:
            raise WaylandError(f"Hyprland IPC failed ({command.split()[0]}): {e}") from e
        finally:
            s.close()
        return b"".join(chunks).decode(errors="replace")

    def json(self, what: str) -> Any:
        text = self.request(f"j/{what}")
        try:
            return json.loads(text)
        except ValueError as e:
            raise WaylandError(f"Hyprland IPC {what}: unparseable reply {text[:80]!r}") from e

    def windows(self) -> list[tuple[tuple, str]]:
        """Windows the bot may switch to, on any workspace. Scratchpads stay private."""
        return [((w["address"], w.get("pid")), w["title"]) for w in self.json("clients")
                if w.get("mapped") and not w.get("hidden") and w.get("title")
                and not w.get("workspace", {}).get("name", "").startswith("special")
                and not protected(w.get("pid"), w.get("class"), w["title"])]

    def active(self) -> tuple[tuple, str]:
        w = self.json("activewindow")
        return (w.get("address"), w.get("pid")), w.get("title") or ""

    def focus(self, identity: tuple) -> None:
        self.command("focuswindow", identity[0])

    def guard_input(self, x=None, y=None):
        if x is None:
            w = self.json("activewindow")
            if protected(w.get("pid"), w.get("class"), w.get("title")):
                raise Unsent(OWN_WINDOW)
            return
        here = []
        for window in self.json("clients"):
            left, top = window["at"]
            width, height = window["size"]
            if window.get("mapped") and not window.get("hidden") and left <= x < left + width and top <= y < top + height:
                here.append(window)
        own = [w for w in here if protected(w.get("pid"), w.get("class"), w.get("title"))]
        if not own:
            return
        monitors = self.json("monitors")
        # By name, because special workspaces have no ID in some versions.
        shown = {m.get(kind, {}).get("name") for m in monitors for kind in ("activeWorkspace", "specialWorkspace")}

        def on_top(w):
            return w.get("floating") or w.get("fullscreen") or w.get("pinned")

        for window in own:
            workspace = window.get("workspace", {}).get("name", "")
            if workspace and workspace not in shown and not window.get("pinned"):
                continue
            # Only a tiled window of a normal workspace is certain to be below another one.
            if on_top(window) or workspace.startswith("special") or not any(
                    on_top(w) and w not in own and w.get("monitor") == window.get("monitor")
                    and w.get("acceptsInput", True)
                    and (w.get("pinned") or w.get("workspace", {}).get("name") in shown - {None, ""}) for w in here):
                raise Unsent(OWN_WINDOW)

    def arm(self, conn: Connection) -> "StopChannel":
        return HyprlandStop(conn, self)

    def cursor_pos(self) -> tuple[float, float]:
        d = self.json("cursorpos")
        return float(d["x"]), float(d["y"])

    def command(self, name: str, arg: str = "") -> str:
        if name not in HYPR_COMMANDS:
            raise WaylandError(f"refusing to send Hyprland command {name!r}")
        pattern, hyprlang, lua = HYPR_COMMANDS[name]
        match = re.fullmatch(pattern, arg)
        if not match:
            raise WaylandError("unsafe Hyprland argument")
        return self.request((lua if self.lua else hyprlang).format(arg, *match.groups())).strip()

    def move_cursor(self, x: int, y: int) -> None:
        reply = self.command("movecursor", f"{x} {y}")
        if reply != "ok":
            raise WaylandError(f"Hyprland movecursor failed: {reply}")


@contextmanager
def _sigterm_waits():
    """A stop in the middle of binding would leave a key bound that nobody removes."""
    before = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM})
    try:
        yield
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, before)


class StopChannel:
    """Latches `triggered` when the user fires the emergency-stop shortcut."""

    touch = False  # The person's mouse and keyboard stop a hands-free session.
    keys = "Esc"

    def __init__(self) -> None:
        self.triggered = False

    def keep(self) -> None:
        """Bind the shortcut again if the compositor dropped it. Raises if that fails."""

    def prove(self, press: Callable[[], None]) -> None:
        """Check that the shortcut arrives. `press` types it on the bot's own keyboard."""

    def close(self) -> None:
        return None


class TouchStop(StopChannel):
    """For compositors where a program cannot bind a key. In a hands-free session any input of the person
    is the stop. Wayland reports that through ext-idle-notify."""

    touch = True

    def prove(self, press: Callable[[], None]) -> None:
        return None  # The backend checks idle notifications itself.


class HyprlandStop(StopChannel):
    def __init__(self, conn: Connection, ipc: HyprIPC):
        super().__init__()
        if not conn.has_global("hyprland_global_shortcuts_manager_v1"):
            raise WaylandUnsupported(
                "no emergency stop available: this Hyprland does not offer hyprland_global_shortcuts_manager_v1"
            )
        mgr = conn.bind("hyprland_global_shortcuts_manager_v1", max_version=1)
        self.conn, self.ipc = conn, ipc
        self.ours = False
        self.keys = "Esc" if ipc.lua else "Ctrl+Alt+Esc"
        self.left_out: list[str] = []
        self.shortcut = mgr.register_shortcut(
            SHORTCUT_ID, APP_ID, "Emergency stop for AI desktop control", "Escape" if ipc.lua else "Ctrl+Alt+Escape"
        )
        self.shortcut.on("pressed", lambda *_: setattr(self, "triggered", True))
        conn.roundtrip()
        try:
            with _sigterm_waits():
                self.keep()
            self._self_test()
        except BaseException:
            self.close()
            raise

    def _on_shortcut_keys(self) -> list[dict]:
        mods = 0 if self.ipc.lua else 0xC
        return [b for b in self.ipc.json("binds") if b.get("modmask") == mods and b.get("key", "").lower() == "escape"]

    @staticmethod
    def _stops(bind: dict) -> bool:
        # Only our own bind counts, by its description. One from the user's configuration may be off
        # in a submap, and a Lua bind reports an internal number as its argument.
        return bind.get("description") == SHORTCUT_ARG

    def _virtual_keyboards(self) -> list[str]:
        names = {k["name"] for k in self.ipc.json("devices")["keyboards"]} if self.ipc.lua else set()
        # An empty list would mean every keyboard, so the first name is always there.
        return sorted({"hl-virtual-keyboard", *(n for n in names if re.fullmatch(VIRTUAL_KEYBOARD, n))})

    def keep(self) -> None:
        left_out = self._virtual_keyboards()
        if left_out == self.left_out and any(map(self._stops, self._on_shortcut_keys())):
            return
        reply = self.ipc.command("bind", ", ".join(f'"{name}"' for name in left_out))
        self.ours, self.left_out = True, left_out
        if not any(map(self._stops, self._on_shortcut_keys())):
            raise WaylandUnsupported(
                f"Hyprland did not accept the emergency stop shortcut ({reply}). Update Hyprland and try again."
            )

    def prove(self, press: Callable[[], None]) -> None:
        self.keep()  # The bot's own keyboard is new and has to be left out.

    def _self_test(self) -> None:
        # Runs exactly what the key bind runs.
        self.ipc.command("global", SHORTCUT_ARG)
        if not self.conn.wait_until(lambda: self.triggered, 2.0):
            raise WaylandUnsupported(
                "emergency stop shortcut is registered and bound, but Hyprland did not deliver it; refusing to continue"
            )
        self.triggered = False

    def close(self) -> None:
        # hyprlang removes every bind on these keys at once. Leave ours if the user has one there too.
        if self.ours and (self.ipc.lua or all(map(self._stops, self._on_shortcut_keys()))):
            self.ipc.command("unbind")
        self.ours = False


class SwayIPC:
    """Sway's i3-style IPC: length-prefixed JSON messages."""

    RUN, SUBSCRIBE, TREE, STATE, INPUTS = 0, 2, 4, 12, 100
    BINDING = 0x80000005
    KEYS = "Ctrl+Mod1+Escape"

    def __init__(self, path: str):
        self.path = path
        self.sock = self._connect()

    @classmethod
    def detect(cls) -> "SwayIPC | None":
        path = os.environ.get("SWAYSOCK")
        return cls(path) if path and os.path.exists(path) else None

    def _connect(self) -> socket.socket:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM | socket.SOCK_CLOEXEC)
        s.settimeout(2.0)
        try:
            s.connect(self.path)
        except OSError as e:
            s.close()
            raise WaylandError(f"Sway IPC failed: {e}") from e
        return s

    @staticmethod
    def send(sock: socket.socket, kind: int, payload: str = "") -> None:
        data = payload.encode()
        sock.sendall(b"i3-ipc" + struct.pack("=II", len(data), kind) + data)

    @staticmethod
    def receive(sock: socket.socket) -> tuple[int, Any]:
        def exactly(n: int) -> bytes:
            data = b""
            while len(data) < n:
                part = sock.recv(n - len(data))
                if not part:
                    raise OSError("connection closed")
                data += part
            return data

        size, kind = struct.unpack("=II", exactly(14)[6:])
        return kind, json.loads(exactly(size))

    def ask(self, kind: int, payload: str = "") -> Any:
        try:
            self.send(self.sock, kind, payload)
            return self.receive(self.sock)[1]
        except (OSError, ValueError) as e:
            raise WaylandError(f"Sway IPC failed: {e}") from e

    def _run(self, command: str) -> bool:
        return all(reply.get("success") for reply in self.ask(self.RUN, command))

    def _views(self) -> list[dict]:
        """Every window. `above` marks those that are above all tiled ones."""
        found, pending = [], [(self.ask(self.TREE), False)]
        while pending:
            node, above = pending.pop(0)
            if node.get("name") == "__i3":  # Scratchpads stay private.
                continue
            window = node.get("type") in ("con", "floating_con")
            above = above or window and bool(node["type"] == "floating_con" or node.get("fullscreen_mode"))
            pending += [(child, above) for child in node.get("nodes", []) + node.get("floating_nodes", [])]
            if node.get("pid") and window:
                found.append({**node, "above": above})
        return found

    @staticmethod
    def _names(view: dict) -> tuple:
        return view.get("app_id"), view.get("window_properties", {}).get("class"), view.get("name")

    def windows(self) -> list[tuple[tuple, str]]:
        return [((v["id"], v["pid"]), v["name"]) for v in self._views()
                if v.get("name") and not protected(v["pid"], *self._names(v))]

    def active(self) -> tuple[tuple, str]:
        for v in self._views():
            if v.get("focused"):
                return (v["id"], v["pid"]), v.get("name") or ""
        return (None, None), ""

    def focus(self, identity: tuple) -> None:
        self._run(f"[con_id={int(identity[0])}] focus")

    def cursor_pos(self) -> None:
        return None  # Sway does not report it.

    def guard_input(self, x=None, y=None) -> None:
        views = self._views()
        if x is None:
            here = [v for v in views if v.get("focused")]
        else:
            here = [v for v in views if v.get("visible") and (r := v["rect"])["x"] <= x < r["x"] + r["width"]
                    and r["y"] <= y < r["y"] + r["height"]]
        own = [v for v in here if protected(v["pid"], *self._names(v))]
        if own and (any(v["above"] for v in own) or not any(v["above"] for v in here)):
            raise Unsent(OWN_WINDOW)

    def arm(self, conn: Connection) -> StopChannel:
        return SwayStop(self)

    def close(self) -> None:
        self.sock.close()


class SwayStop(StopChannel):
    # Bound for each keyboard by name. Sway prefers that to a general binding, so ours wins and the
    # user's stays. Among bindings for one keyboard it prefers the flags that match the current state.
    FLAGS = ("", "--locked", "--inhibited", "--locked --inhibited")
    # Every virtual keyboard has this name, the bot's too.
    VIRTUAL = "0:0:wlr_virtual_keyboard_v1"
    SHELL_SAFE = re.compile(r"[\w :.+-]+", re.ASCII)

    def __init__(self, ipc: SwayIPC):
        self.ipc = ipc
        self._pressed = False
        self.bound: set[tuple[str, str, str]] = set()
        self.events = ipc._connect()
        try:
            ipc.send(self.events, ipc.SUBSCRIBE, '["binding"]')
            if not ipc.receive(self.events)[1].get("success"):
                raise WaylandUnsupported("Sway does not report key bindings, so there is no emergency stop")
            with _sigterm_waits():
                self.keep()
        except BaseException:
            self.close()
            raise

    @property
    def triggered(self) -> bool:
        while not self._pressed:
            self.events.setblocking(False)
            try:
                waiting = self.events.recv(1, socket.MSG_PEEK)
            except BlockingIOError:
                break
            except OSError:
                waiting = b""
            self.events.settimeout(2.0)
            try:
                kind, event = self.ipc.receive(self.events) if waiting else (0, {})
            except (OSError, ValueError):
                waiting = b""
            # A lost connection counts as a stop.
            self._pressed = not waiting or (kind == self.ipc.BINDING
                                            and event["binding"]["command"].endswith(SHORTCUT_ARG))
        return self._pressed

    @triggered.setter
    def triggered(self, value: bool) -> None:
        self._pressed = value

    def keep(self) -> None:
        # Binding the same keys again replaces the binding, so this also repairs a reload.
        # A binding belongs to one mode. "resize" and the like need their own.
        mode = self.ipc.ask(self.ipc.STATE).get("name", "default")
        # Sway handles most plugged-in keyboards a second time as one group, which it does not list.
        keyboards = {i["identifier"] for i in self.ipc.ask(self.ipc.INPUTS) if i.get("type") == "keyboard"}
        for keyboard in keyboards | {"0:0:wlr_keyboard_group"}:
            # The bot types on a virtual keyboard and may need Escape there. KEYS on it prove that the stop arrives.
            for keys in (self.ipc.KEYS,) if keyboard == self.VIRTUAL else (self.ipc.KEYS, "Escape"):
                self.bound.add((mode, keyboard, keys))
                action = f" nop {SHORTCUT_ARG}"
                # Sway does not pass a bound key on to apps. After a crash nobody would remove this binding, so its
                # first press does. The names go through a shell.
                if keys == "Escape" and self.SHELL_SAFE.fullmatch(mode + keyboard):
                    action = f" exec swaymsg -q '{self._commands(mode, keyboard, keys, 'unbindsym')}' # {SHORTCUT_ARG}"
                if not self._each(mode, keyboard, keys, "bindsym --no-repeat --no-warn", action):
                    raise WaylandUnsupported(f"Sway did not accept the emergency stop shortcut {keys}")

    def _each(self, mode: str, keyboard: str, keys: str, command: str, action: str = "") -> bool:
        return self.ipc._run(self._commands(mode, keyboard, keys, command, action))

    def _commands(self, mode: str, keyboard: str, keys: str, command: str, action: str = "") -> str:
        return "; ".join(f'mode {json.dumps(mode)} {command} {flags} --input-device="{keyboard}" {keys}{action}'
                         for flags in self.FLAGS)

    def prove(self, press: Callable[[], None]) -> None:
        self.keep()  # The bot's own keyboard is new.
        press()
        deadline = time.monotonic() + 2.0
        while not self.triggered:
            if time.monotonic() > deadline:
                raise WaylandUnsupported("Sway did not deliver the emergency stop shortcut; refusing to continue")
            time.sleep(0.01)
        self.triggered = False

    def close(self) -> None:
        try:
            for binding in self.bound:
                self._each(*binding, "unbindsym")
        finally:
            self.events.close()
            self.ipc.close()


class WlrWindows:
    """Window list of any compositor with wlr-foreign-toplevel-management, such as labwc and Wayfire."""

    ACTIVATED = 2

    def __init__(self, conn: Connection):
        self.conn = conn
        self.path = "wlr-foreign-toplevel-management"
        self.handles: dict[int, dict] = {}
        self.seat = conn.bind("wl_seat", max_version=1)
        self.manager = conn.bind("zwlr_foreign_toplevel_manager_v1", max_version=3)
        self.manager.on("toplevel", self._add)
        conn.roundtrip()
        conn.roundtrip()

    def _add(self, handle: Proxy) -> None:
        window = self.handles[handle.id] = {"handle": handle, "title": "", "app": "", "active": False}
        handle.on("title", lambda title: window.update(title=title or ""))
        handle.on("app_id", lambda app: window.update(app=app or ""))
        handle.on("state", lambda states: window.update(
            active=self.ACTIVATED in struct.unpack(f"={len(states) // 4}I", states)))
        handle.on("closed", lambda: self.handles.pop(handle.id, None))

    def windows(self) -> list[tuple[tuple, str]]:
        self.conn.roundtrip()
        return [((i, w["app"]), w["title"]) for i, w in self.handles.items()
                if w["title"] and not protected(None, w["app"], w["title"])]

    def active(self) -> tuple[tuple, str]:
        self.conn.roundtrip()
        for i, w in self.handles.items():
            if w["active"]:
                return (i, w["app"]), w["title"]
        return (None, None), ""

    def focus(self, identity: tuple) -> None:
        self.handles[identity[0]]["handle"].activate(self.seat)

    def cursor_pos(self) -> None:
        return None

    def guard_input(self, x=None, y=None) -> None:
        # The protocol has no positions, so only typing can be checked.
        if x is None and any(w["active"] and protected(None, w["app"], w["title"]) for w in self.handles.values()):
            raise Unsent(OWN_WINDOW)

    def arm(self, conn: Connection) -> StopChannel:
        return TouchStop()


def detect(conn: Connection) -> "HyprIPC | SwayIPC | WlrWindows | None":
    return HyprIPC.detect() or SwayIPC.detect() or (
        WlrWindows(conn) if conn.has_global("zwlr_foreign_toplevel_manager_v1") else None)


class IdleWatcher:
    """Wraps ext-idle-notify. `idle` is True once input has been quiet for the timeout."""

    poll_s = 0.05
    last_input = None  # Not reported. MutterIdle knows it.

    def __init__(self, conn: Connection, seat: Proxy, timeout_ms: int, on_resumed: Callable[[], None]):
        notifier = conn.bind("ext_idle_notifier_v1", max_version=2)
        self.input_only = notifier.version >= 2  # v1 can be blinded by idle inhibitors
        if self.input_only:
            self.note = notifier.get_input_idle_notification(timeout_ms, seat)
        else:
            self.note = notifier.get_idle_notification(timeout_ms, seat)
        self.notifier = notifier
        self.idle = False
        self.on_resumed = on_resumed
        self.note.on("idled", self._idled)
        self.note.on("resumed", self._resumed)

    def _idled(self) -> None:
        self.idle = True

    def _resumed(self) -> None:
        self.idle = False
        self.on_resumed()

    def close(self) -> None:
        for p in (self.note, self.notifier):
            try:
                p.destroy()
            except (WaylandError, AttributeError, OSError):
                pass


def wait_ms(ms: float) -> None:
    time.sleep(ms / 1000.0)


def places_windows() -> bool:
    """Whether the compositor tells where every window is. Only then can the bot avoid Skydocked's own windows."""
    if HyprIPC.detect():
        return True
    sway = SwayIPC.detect()
    if sway:
        sway.close()
    return sway is not None
