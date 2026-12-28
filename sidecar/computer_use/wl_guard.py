"""Safety plumbing: Hyprland IPC, the emergency-stop shortcut, input-idle watching.

* Emergency stop = a Hyprland *global shortcut* (hyprland-global-shortcuts-v1).
  The user binds a key combo to it in hyprland.conf; the compositor then tells
  us when it is pressed, whatever window has focus. We never edit the user's
  config: we only verify the bind exists and that the shortcut really fires.
* Physical-input detection = ext-idle-notify-v1. The compositor tells us when
  *anyone* sent input after a quiet period, which is how we notice a human.
* Pointer drift (Hyprland IPC cursor position) catches the mouse moving
  between our own steps.
"""

from __future__ import annotations

import json
import os
import socket
import time
from typing import Any, Callable

from .wl_wire import Connection, Proxy, WaylandError, WaylandUnsupported

APP_ID = "computer-use"
SHORTCUT_ID = "emergency-stop"
SHORTCUT_ARG = f"{APP_ID}:{SHORTCUT_ID}"
SUGGESTED_BIND = f"bind = CTRL ALT, Escape, global, {SHORTCUT_ARG}"
# The only compositor commands we ever issue. Hyprland's socket can run arbitrary
# commands (exec, exit, ...); this allowlist keeps the backend to reads plus two
# harmless dispatchers.
ALLOWED_DISPATCH = frozenset({"global", "movecursor"})
_MOD_NAMES = ((0x40, "SUPER"), (0x4, "CTRL"), (0x8, "ALT"), (0x1, "SHIFT"))


class HyprIPC:
    def __init__(self, path: str):
        self.path = path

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

    def guard_input(self, x=None, y=None):
        def protected(client):
            return client.get("pid") in (os.getpid(), os.getppid()) or any(
                name in client.get(field, "").lower() for field in ("class", "title") for name in ("orbit", "skydocked")
            )

        if x is None:
            if protected(self.json("activewindow")):
                raise WaylandError("Skydocked cannot type into its own windows.")
            return
        for window in self.json("clients"):
            if not protected(window) or not window.get("mapped") or window.get("hidden"):
                continue
            left, top = window["at"]
            width, height = window["size"]
            if left <= x < left + width and top <= y < top + height:
                raise WaylandError("Skydocked cannot send input to its own windows.")

    def cursor_pos(self) -> tuple[float, float]:
        d = self.json("cursorpos")
        return float(d["x"]), float(d["y"])

    def dispatch(self, dispatcher: str, arg: str) -> str:
        if dispatcher not in ALLOWED_DISPATCH:
            raise WaylandError(f"refusing to send Hyprland dispatcher {dispatcher!r}")
        if "\n" in arg or ";" in arg:
            raise WaylandError("unsafe dispatcher argument")
        return self.request(f"dispatch {dispatcher} {arg}").strip()

    def move_cursor(self, x: int, y: int) -> None:
        reply = self.dispatch("movecursor", f"{x} {y}")
        if reply != "ok":
            raise WaylandError(f"Hyprland movecursor failed: {reply}")


def describe_bind(b: dict) -> str:
    mods = "+".join(n for bit, n in _MOD_NAMES if b.get("modmask", 0) & bit)
    return f"{mods + '+' if mods else ''}{b.get('key') or b.get('keycode')}"


class StopChannel:
    """Latches `triggered` when the user fires the emergency-stop shortcut."""

    description = "unconfigured"

    def __init__(self) -> None:
        self.triggered = False

    def close(self) -> None:
        return None


class HyprlandStop(StopChannel):
    def __init__(self, conn: Connection, ipc: HyprIPC | None):
        super().__init__()
        if not conn.has_global("hyprland_global_shortcuts_manager_v1"):
            raise WaylandUnsupported(
                "no emergency stop available: the compositor does not offer "
                "hyprland_global_shortcuts_manager_v1 (this backend needs Hyprland)"
            )
        if ipc is None:
            raise WaylandUnsupported(
                "no emergency stop available: Hyprland IPC socket not found "
                "(HYPRLAND_INSTANCE_SIGNATURE unset?), so the stop bind cannot be verified"
            )
        mgr = conn.bind("hyprland_global_shortcuts_manager_v1", max_version=1)
        self.conn, self.ipc = conn, ipc
        self.shortcut = mgr.register_shortcut(
            SHORTCUT_ID, APP_ID, "Emergency stop for AI desktop control", "Ctrl+Alt+Escape"
        )
        self.shortcut.on("pressed", lambda *_: setattr(self, "triggered", True))
        conn.roundtrip()
        binds = [b for b in ipc.json("binds") if b.get("dispatcher") == "global" and b.get("arg") == SHORTCUT_ARG]
        if not binds:
            raise WaylandUnsupported(
                f"emergency stop is not bound. Add this line to hyprland.conf and reload: {SUGGESTED_BIND}"
            )
        self.description = "Hyprland global shortcut " + ", ".join(describe_bind(b) for b in binds)
        self._self_test()

    def _self_test(self) -> None:
        # `dispatch global` runs exactly what the key bind runs.
        self.ipc.dispatch("global", SHORTCUT_ARG)
        if not self.conn.wait_until(lambda: self.triggered, 2.0):
            raise WaylandUnsupported(
                "emergency stop shortcut is registered and bound, but Hyprland did not deliver it; refusing to continue"
            )
        self.triggered = False


class IdleWatcher:
    """Wraps ext-idle-notify. `idle` is True once input has been quiet for the timeout."""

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
