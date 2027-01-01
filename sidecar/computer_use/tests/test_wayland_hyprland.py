"""Hyprland-specific logic, against a fake Hyprland IPC socket.

No Hyprland runs here, so the IPC conversation is scripted from the replies of Hyprland
0.53.3 (hyprlang) and 0.57.2 (Lua). wayland_desktop.py checks the real ones. What is real
here is the compositor underneath (sway): the fake reports the pointer position sway
actually has, so the cursor checks are compared against ground truth.
"""

from __future__ import annotations

import json
import os
import re
import socket
import tempfile
import threading
import time
import unittest

from test_wayland_harness import SwayCase

from computer_use.wayland import Wayland, WaylandError, WaylandInterrupted, WaylandOptions, WaylandUnsupported
from computer_use.wl_guard import SHORTCUT_ARG, HyprIPC, HyprlandStop, StopChannel


class FakeHypr:
    """Answers the handful of Hyprland IPC requests the backend makes."""

    def __init__(self, pointer=lambda: (0.0, 0.0), lua=False):
        self.tmp = tempfile.TemporaryDirectory(prefix="fakehypr-")
        self.dir = self.tmp.name
        self.path = os.path.join(self.dir, ".socket.sock")
        self.calls: list[str] = []
        self.pointer = pointer
        self.offset = (0.0, 0.0)
        self.lua = lua
        self.binds: list[dict] = []
        self.keyboards = ["at-translated-set-2-keyboard"]
        self.accepts_binds = True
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
        if cmd == "j/monitors":
            return json.dumps([{"activeWorkspace": {"id": 1, "name": "1"},
                                "specialWorkspace": {"name": getattr(self, "special", "")}}])
        if cmd == "j/devices":
            return json.dumps({"keyboards": [{"name": name} for name in self.keyboards]})
        if cmd == "j/binds":
            return json.dumps(self.binds)
        if cmd == "j/status" and self.lua:
            return '{"configProvider": "lua", "backend": "drm"}'
        return self._change(cmd)

    def _change(self, cmd: str) -> str:
        bind = "eval if computer_use_stop then computer_use_stop:remove() end computer_use_stop = hl.bind(" if self.lua \
            else "keyword bind"
        unbind = "eval if computer_use_stop" if self.lua else "keyword unbind CTRL ALT, Escape"
        fire = 'dispatch hl.dsp.global("' if self.lua else "dispatch global "
        move = "dispatch hl.dsp.cursor.move(" if self.lua else "dispatch movecursor "
        if cmd.startswith(bind):
            if self.lua:
                self.binds = [b for b in self.binds if b.get("description") != SHORTCUT_ARG]
            if self.accepts_binds:
                self.binds.append({"modmask": 0 if self.lua else 12, "key": "Escape", "description": SHORTCUT_ARG,
                                   **({"dispatcher": "HL.Dispatcher(global)", "arg": "6"} if self.lua
                                      else {"dispatcher": "global", "arg": SHORTCUT_ARG})})
            return "ok" if self.accepts_binds else "invalid flag"
        if cmd.startswith(unbind):
            self.binds = [b for b in self.binds if self.lua and b.get("description") != SHORTCUT_ARG]
        elif cmd.startswith(fire):
            self.on_global(SHORTCUT_ARG)
        elif cmd.startswith(move):
            self.on_move(*(int(v) for v in re.findall(r"-?\d+", cmd)))
        else:
            return "error: ')' expected near 'computer'"
        return "ok"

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
    lua = False

    def setUp(self):
        self.hypr = FakeHypr(lua=self.lua)
        self.addCleanup(self.hypr.close)
        self.ipc = HyprIPC(self.hypr.path)
        self.conn = FakeConn()
        self.hypr.on_global = lambda arg: self.press()

    def press(self):
        self.conn.mgr.shortcut.handlers["pressed"](0, 0, 0)

    def test_binds_the_keys_itself_and_removes_them_at_the_end(self):
        stop = HyprlandStop(self.conn, self.ipc)
        self.assertEqual(len(self.hypr.binds), 1)
        self.assertFalse(stop.triggered, "the self-test must not leave the stop latched")
        self.press()
        self.assertTrue(stop.triggered)
        stop.close()
        self.assertEqual(self.hypr.binds, [])

    def test_a_configuration_reload_does_not_lose_the_stop(self):
        stop = HyprlandStop(self.conn, self.ipc)
        stop.keep()
        self.assertEqual(len(self.hypr.binds), 1, "one bind is enough")
        self.hypr.binds = []
        stop.keep()
        self.assertEqual(len(self.hypr.binds), 1)

    def test_adds_its_own_bind_beside_one_of_the_person_and_keeps_theirs(self):
        # A plain bind to the same shortcut is not enough. It is off in a submap.
        for dispatcher, arg in (("exec", "lock"), ("global", SHORTCUT_ARG)):
            mine = {"modmask": 0 if self.lua else 12, "key": "Escape", "dispatcher": dispatcher, "arg": arg, "description": ""}
            self.hypr.binds = [mine]
            stop = HyprlandStop(self.conn, self.ipc)
            self.assertEqual(len(self.hypr.binds), 2)
            stop.close()
            self.assertIn(mine, self.hypr.binds)

    def test_refuses_when_the_bind_is_not_accepted(self):
        self.hypr.accepts_binds = False
        with self.assertRaises(WaylandUnsupported):
            HyprlandStop(self.conn, self.ipc)

    def test_refuses_when_the_bind_exists_but_nothing_is_delivered(self):
        self.hypr.on_global = lambda arg: None
        with self.assertRaises(WaylandUnsupported) as cm:
            HyprlandStop(self.conn, self.ipc)
        self.assertIn("did not deliver", str(cm.exception))
        self.assertEqual(self.hypr.binds, [])

    def test_refuses_without_the_shortcuts_protocol(self):
        with self.assertRaises(WaylandUnsupported):
            HyprlandStop(FakeConn(offers=False), self.ipc)


class LuaStopBindTests(StopBindTests):
    lua = True

    def test_leaves_out_the_keyboard_of_the_bot_and_no_other(self):
        stop = HyprlandStop(self.conn, self.ipc)
        self.hypr.keyboards += ["hl-virtual-keyboard-python3.14", 'odd" }) os.execute("x']
        stop.prove(lambda: None)
        self.assertEqual(len(self.hypr.binds), 1, "the new bind replaces the old one")
        sent = [c for c in self.hypr.calls if "hl.bind(" in c][-1]
        self.assertIn('inclusive = false, list = { "hl-virtual-keyboard", "hl-virtual-keyboard-python3.14" }', sent)

    def test_replaces_the_bind_that_a_killed_session_left(self):
        HyprlandStop(self.conn, self.ipc)
        HyprlandStop(self.conn, self.ipc).close()
        self.assertEqual(self.hypr.binds, [])


class IpcSafetyTests(unittest.TestCase):
    def setUp(self):
        self.hypr = FakeHypr(pointer=lambda: (10.5, 20.0))
        self.addCleanup(self.hypr.close)
        self.ipc = HyprIPC(self.hypr.path)

    def test_cursor_pos_parses(self):
        self.assertEqual(self.ipc.cursor_pos(), (10.5, 20.0))

    def test_only_known_commands_with_plain_arguments_are_sent(self):
        self.hypr.calls.clear()
        for name, arg in (("exec", "x"), ("exit", ""), ("killactive", ""),
                          ("movecursor", "1 2 ; dispatch exec touch /tmp/x"), ("global", "a\nb"),
                          ("bind", '"hl-virtual-keyboard" } }) os.execute("x")'), ("bind", ""),
                          ("focuswindow", '0x1" }) os.execute("touch /tmp/x")')):
            with self.assertRaises(WaylandError):
                self.ipc.command(name, arg)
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

    def own(self, **more):
        return {"title": "Skydocked", "mapped": True, "at": [0, 0], "size": [800, 600], "monitor": 0, "workspace": {"id": 1, "name": "1"}, **more}

    def clicks(self, *clients):
        w = self.make()
        self.hypr.clients = list(clients)
        try:
            w.perform({"kind": "click", "x": 0.3, "y": 0.4})
            return True
        except WaylandError as refused:
            self.assertEqual(refused.reason, "unsent")
            return False

    def test_clicks_an_app_that_is_visible_where_skydocked_is_not(self):
        self.assertTrue(self.clicks(self.own(workspace={"id": 2, "name": "2"})))
        app = self.own(title="Notes")
        self.assertTrue(self.clicks(self.own(), dict(app, floating=True)))
        self.assertTrue(self.clicks(self.own(), dict(app, fullscreen=2)))

    def test_never_clicks_where_skydocked_may_be_on_top(self):
        app = self.own(title="Notes")
        self.assertFalse(self.clicks(self.own(floating=True), app))
        self.assertFalse(self.clicks(self.own(fullscreen=2), app))
        self.assertFalse(self.clicks(self.own(floating=True), dict(app, floating=True)))
        self.assertFalse(self.clicks(self.own(), dict(app, floating=True, workspace={"id": 2, "name": "2"})))
        self.assertFalse(self.clicks(self.own(), dict(app, floating=True, monitor=1)))
        self.assertFalse(self.clicks(self.own(), dict(app, floating=True, acceptsInput=False)), "The click falls through")

    def test_special_workspaces(self):
        special = {"name": "special:notes"}  # Hyprland leaves out the ID.
        app = self.own(title="Notes", floating=True)
        self.assertTrue(self.clicks(self.own(workspace=special), app), "Skydocked is in a closed scratchpad")
        self.assertFalse(self.clicks(self.own(), dict(app, workspace=special)), "The app is in a closed scratchpad")
        self.hypr.special = special["name"]
        self.assertTrue(self.clicks(self.own(), dict(app, workspace=special)))
        self.assertFalse(self.clicks(self.own(workspace=special), app), "A scratchpad is above every other window")

    def test_skydocked_windows_are_protected(self):
        w = self.make()
        self.hypr.active = self.own()
        self.hypr.clients = [self.hypr.active]
        for action in ({"kind": "type", "text": "x"}, {"kind": "click", "x": 0.3, "y": 0.4}):
            with self.assertRaisesRegex(WaylandError, "own windows") as refused:
                w.perform(action)
            self.assertEqual(refused.exception.reason, "unsent", "The model can choose something else")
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
