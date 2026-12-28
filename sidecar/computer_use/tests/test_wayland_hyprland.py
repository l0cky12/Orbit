"""Hyprland-specific logic, against a fake Hyprland IPC socket.

No Hyprland exists in this environment, so the IPC conversation is scripted. What is real
here is the compositor underneath (sway): the fake reports the pointer position sway
actually has, so the cursor checks are compared against ground truth.
"""

from __future__ import annotations

import json
import os
import socket
import tempfile
import threading
import time
import unittest

from test_wayland_harness import SwayCase

from computer_use import wl_guard
from computer_use.wayland import Wayland, WaylandError, WaylandInterrupted, WaylandOptions, WaylandUnsupported
from computer_use.wl_guard import SHORTCUT_ARG, HyprIPC, HyprlandStop, StopChannel


class FakeHypr:
    """Answers the handful of Hyprland IPC requests the backend makes."""

    def __init__(self, pointer=lambda: (0.0, 0.0)):
        self.tmp = tempfile.TemporaryDirectory(prefix="fakehypr-")
        self.dir = self.tmp.name
        self.path = os.path.join(self.dir, ".socket.sock")
        self.calls: list[str] = []
        self.pointer = pointer
        self.offset = (0.0, 0.0)
        self.binds = [{"dispatcher": "global", "arg": SHORTCUT_ARG, "modmask": 12, "key": "Escape"}]
        self.on_global = lambda arg: None
        self.on_move = lambda x, y: None
        self.on_cursor_call = lambda n: None
        self._cursor_calls = 0
        self.srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.srv.bind(self.path)
        self.srv.listen(8)
        self.alive = True
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self) -> None:
        while self.alive:
            try:
                conn, _ = self.srv.accept()
            except OSError:
                return
            with conn:
                cmd = conn.recv(4096).decode()
                self.calls.append(cmd)
                conn.sendall(self._answer(cmd).encode())

    def _answer(self, cmd: str) -> str:
        if cmd == "j/cursorpos":
            self._cursor_calls += 1
            x, y = self.pointer()
            answer = json.dumps({"x": x + self.offset[0], "y": y + self.offset[1]})
            self.on_cursor_call(self._cursor_calls)  # takes effect from the next call
            return answer
        if cmd == "j/clients":
            return json.dumps(getattr(self, "clients", []))
        if cmd == "j/activewindow":
            return json.dumps(getattr(self, "active", {}))
        if cmd == "j/binds":
            return json.dumps(self.binds)
        if cmd.startswith("dispatch global "):
            self.on_global(cmd.split(" ", 2)[2])
            return "ok"
        if cmd.startswith("dispatch movecursor "):
            x, y = (int(v) for v in cmd.split()[2:4])
            self.on_move(x, y)
            return "ok"
        return "unknown request"

    def close(self) -> None:
        self.alive = False
        self.srv.close()
        self.tmp.cleanup()

    def moves(self) -> list[str]:
        return [c for c in self.calls if c.startswith("dispatch movecursor")]


class FakeShortcut:
    def __init__(self):
        self.handlers = {}

    def on(self, name, fn):
        self.handlers[name] = fn


class FakeManager:
    version = 1

    def __init__(self):
        self.shortcut = FakeShortcut()
        self.registered = []

    def register_shortcut(self, *args):
        self.registered.append(args)
        return self.shortcut


class FakeConn:
    def __init__(self, offers=True):
        self.offers, self.mgr = offers, FakeManager()

    def has_global(self, iface, min_version=1):
        return self.offers

    def bind(self, iface, max_version=None, min_version=1):
        return self.mgr

    def roundtrip(self, timeout=5.0):
        return None

    def wait_until(self, pred, timeout):
        return pred()


class StopBindTests(unittest.TestCase):
    def setUp(self):
        self.hypr = FakeHypr()
        self.addCleanup(self.hypr.close)
        self.ipc = HyprIPC(self.hypr.path)

    def test_armed_when_bound_and_the_shortcut_really_fires(self):
        conn = FakeConn()
        self.hypr.on_global = lambda arg: conn.mgr.shortcut.handlers["pressed"](0, 0, 0)
        stop = HyprlandStop(conn, self.ipc)
        self.assertIn("CTRL+ALT+Escape", stop.description)
        self.assertFalse(stop.triggered, "the self-test must not leave the stop latched")
        self.assertEqual(conn.mgr.registered[0][:2], ("emergency-stop", "computer-use"))
        self.assertEqual(self.hypr.calls.count(f"dispatch global {SHORTCUT_ARG}"), 1)
        conn.mgr.shortcut.handlers["pressed"](0, 0, 0)
        self.assertTrue(stop.triggered)

    def test_refuses_when_the_bind_is_missing_and_says_what_to_add(self):
        self.hypr.binds = []
        with self.assertRaises(WaylandUnsupported) as cm:
            HyprlandStop(FakeConn(), self.ipc)
        self.assertIn(wl_guard.SUGGESTED_BIND, str(cm.exception))

    def test_ignores_binds_for_other_shortcuts(self):
        self.hypr.binds = [{"dispatcher": "global", "arg": "other:thing", "modmask": 0, "key": "F1"}]
        with self.assertRaises(WaylandUnsupported):
            HyprlandStop(FakeConn(), self.ipc)

    def test_refuses_when_the_bind_exists_but_nothing_is_delivered(self):
        with self.assertRaises(WaylandUnsupported) as cm:
            HyprlandStop(FakeConn(), self.ipc)  # on_global never calls the handler
        self.assertIn("did not deliver", str(cm.exception))

    def test_refuses_without_the_shortcuts_protocol(self):
        with self.assertRaises(WaylandUnsupported) as cm:
            HyprlandStop(FakeConn(offers=False), self.ipc)
        self.assertIn("hyprland_global_shortcuts_manager_v1", str(cm.exception))

    def test_refuses_without_ipc(self):
        with self.assertRaises(WaylandUnsupported):
            HyprlandStop(FakeConn(), None)


class IpcSafetyTests(unittest.TestCase):
    def setUp(self):
        self.hypr = FakeHypr(pointer=lambda: (10.5, 20.0))
        self.addCleanup(self.hypr.close)
        self.ipc = HyprIPC(self.hypr.path)

    def test_cursor_pos_parses(self):
        self.assertEqual(self.ipc.cursor_pos(), (10.5, 20.0))

    def test_only_allowlisted_dispatchers_are_sent(self):
        for bad in ("exec", "exit", "killactive", "movewindow"):
            with self.assertRaises(WaylandError):
                self.ipc.dispatch(bad, "x")
        self.assertEqual(self.hypr.calls, [])

    def test_argument_cannot_smuggle_a_second_command(self):
        with self.assertRaises(WaylandError):
            self.ipc.dispatch("movecursor", "1 2 ; dispatch exec touch /tmp/x")
        with self.assertRaises(WaylandError):
            self.ipc.dispatch("global", "a\nb")
        self.assertEqual(self.hypr.calls, [])

    def test_missing_socket_is_a_clear_error(self):
        with self.assertRaises(WaylandError):
            HyprIPC("/nonexistent/.socket.sock").json("cursorpos")

    def test_detect_uses_the_instance_signature(self):
        old = dict(os.environ)
        try:
            os.environ["XDG_RUNTIME_DIR"] = self.hypr.dir
            os.environ["HYPRLAND_INSTANCE_SIGNATURE"] = "sig"
            os.makedirs(os.path.join(self.hypr.dir, "hypr", "sig"))
            os.symlink(self.hypr.path, os.path.join(self.hypr.dir, "hypr", "sig", ".socket.sock"))
            self.assertEqual(HyprIPC.detect().cursor_pos(), (10.5, 20.0))
            del os.environ["HYPRLAND_INSTANCE_SIGNATURE"]
            self.assertIsNone(HyprIPC.detect())
        finally:
            os.environ.clear()
            os.environ.update(old)


class CursorVerificationTests(SwayCase):
    """The Hyprland cursor checks, with sway's real pointer as ground truth."""

    def setUp(self):
        self.hypr = FakeHypr(pointer=self.pointer_global)
        self.addCleanup(self.hypr.close)
        self.stop = StopChannel()
        self.drain()

    def make(self) -> Wayland:
        w = Wayland(None, options=WaylandOptions(
            stop_channel=self.stop, ipc=HyprIPC(self.hypr.path), socket_path=self.sway.socket))
        self.addCleanup(w.close)
        return w

    def test_orbit_windows_are_protected(self):
        w = self.make()
        self.hypr.active = {"title": "Skydocked Computer Use", "mapped": True, "at": [0, 0], "size": [800, 600]}
        self.hypr.clients = [self.hypr.active]
        for action in ({"kind": "type", "text": "x"}, {"kind": "click", "x": 0.3, "y": 0.4}):
            with self.assertRaisesRegex(WaylandError, "own windows"):
                w.perform(action)
        self.assertNotIn("j/cursorpos", self.hypr.calls)
        self.assertEqual(self.events(0, "key"), [])
        self.assertEqual(self.events(0, "button"), [])

    def test_consistent_cursor_needs_no_correction(self):
        w = self.make()
        w.perform({"kind": "click", "x": 0.3, "y": 0.4})
        self.assertEqual(self.hypr.moves(), [])
        self.assertEqual(len(self.events(0, "button")), 2)
        self.assertIsNone(w.interrupted())

    def test_first_placement_is_corrected_through_the_compositor(self):
        w = self.make()
        self.hypr.offset = (25.0, 0.0)  # compositor mapped the absolute move elsewhere
        self.hypr.on_move = lambda x, y: setattr(self.hypr, "offset", (0.0, 0.0))
        w.perform({"kind": "click", "x": 0.3, "y": 0.4})
        self.assertEqual(self.hypr.moves(), [f"dispatch movecursor {int(0.3 * 2080)} {int(0.4 * 720)}"])
        self.assertEqual(len(self.events(0, "button")), 2)

    def test_cursor_that_will_not_land_refuses_to_click(self):
        w = self.make()
        self.hypr.offset = (200.0, 0.0)
        with self.assertRaises(WaylandError) as cm:
            w.perform({"kind": "click", "x": 0.3, "y": 0.4})
        self.assertNotIsInstance(cm.exception, WaylandInterrupted)
        self.assertEqual(self.events(0, "button"), [])

    def test_mouse_moved_between_placement_and_press_pauses_without_clicking(self):
        w = self.make()
        # cursorpos calls: 1 = after placement (clean), 2 = right before the press
        self.hypr.on_cursor_call = lambda n: setattr(self.hypr, "offset", (40.0, 0.0)) if n == 1 else None
        with self.assertRaises(WaylandInterrupted) as cm:
            w.perform({"kind": "click", "x": 0.3, "y": 0.4})
        self.assertEqual(cm.exception.reason, "pause")
        self.assertEqual(self.events(0, "button"), [])
        self.assertEqual(w.interrupted(), "pause")
        self.assertIn("mouse moved", w.pause_reason)

    def test_mouse_moved_mid_drag_pauses_and_releases_the_button(self):
        w = self.make()
        self.hypr.on_cursor_call = lambda n: setattr(self.hypr, "offset", (60.0, 0.0)) if n == 4 else None
        with self.assertRaises(WaylandInterrupted) as cm:
            w.perform({"kind": "drag", "x": 0.05, "y": 0.1, "toX": 0.5, "toY": 0.7})
        self.assertEqual(cm.exception.reason, "pause")
        buttons = [e[2] for e in self.events(0, "button")]
        self.assertEqual(buttons, [1, 0], "the button must be pressed once and released")

    def test_reset_after_pause_allows_the_next_action(self):
        w = self.make()
        self.hypr.on_cursor_call = lambda n: setattr(self.hypr, "offset", (40.0, 0.0)) if n == 1 else None
        with self.assertRaises(WaylandInterrupted):
            w.perform({"kind": "click", "x": 0.3, "y": 0.4})
        self.hypr.on_cursor_call = lambda n: None
        self.hypr.offset = (0.0, 0.0)
        w.reset()
        time.sleep(0.2)
        w.perform({"kind": "click", "x": 0.3, "y": 0.4})
        self.assertEqual(len(self.events(0, "button")), 2)


if __name__ == "__main__":
    unittest.main()
