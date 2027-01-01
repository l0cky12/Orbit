"""Behavior of the Wayland backend against a real wlroots compositor (headless sway).

A 'human' is simulated by a second virtual pointer on its own connection.
"""

from __future__ import annotations

import json
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time
import unittest
from unittest import mock

from test_wayland_harness import OUT0, OUT1, Sway, SwayCase, find_sway  # noqa: F401  (also sets sys.path)

from computer_use.wayland import (
    InvalidAction,
    Wayland,
    WaylandError,
    WaylandInterrupted,
    WaylandOptions,
    WaylandUnsupported,
)
from computer_use.wl_guard import StopChannel, SwayIPC, SwayStop, TouchStop, Unsent
from computer_use.wl_input import Keyboard
from computer_use.wl_keys import resolve_key

TOTAL_W, TOTAL_H = 2080, 720
LEFT_BTN, RIGHT_BTN = 0x110, 0x111


class Human:
    """Someone physically moving a mouse, as the compositor sees it."""

    def __init__(self, sway):
        self.conn = sway.connect()
        seat = self.conn.bind("wl_seat", 5)
        mgr = self.conn.bind("zwlr_virtual_pointer_manager_v1", 2)
        self.dev = mgr.create_virtual_pointer(seat)
        self.conn.roundtrip()

    def close(self) -> None:
        self.dev.destroy()
        self.conn.roundtrip()
        self.conn.close()

    def nudge(self, dx: float = 3.0) -> None:
        self.dev.motion(int(time.monotonic() * 1000) & 0x7FFFFFFF, dx, 0.0)
        self.dev.frame()
        self.conn.roundtrip()


class WaylandCase(SwayCase):
    def options(self, stop=None, **kw):
        return WaylandOptions(stop_channel=stop, detect_ipc=False, socket_path=self.sway.socket, **kw)

    def setUp(self) -> None:
        self.stop = StopChannel()
        self.w = Wayland(None, options=self.options(self.stop))
        self.addCleanup(self.w.close)
        self.drain()

    def global_target(self, nx: float, ny: float) -> tuple[int, int]:
        return int(nx * TOTAL_W), int(ny * TOTAL_H)


class CaptureTests(WaylandCase):
    def test_capture_spans_both_monitors_and_leaves_gap_black(self):
        img = self.w.capture()
        self.assertEqual(img.size, (TOTAL_W, TOTAL_H))
        self.assertEqual(img.mode, "RGB")
        self.assertEqual(img.getpixel((100, 100)), (255, 0, 0))
        self.assertEqual(img.getpixel((1279, 719)), (255, 0, 0))
        self.assertEqual(img.getpixel((1300, 100)), (0, 0, 255))
        self.assertEqual(img.getpixel((2079, 599)), (0, 0, 255))
        self.assertEqual(img.getpixel((1500, 650)), (0, 0, 0))  # below monitor 2: nothing there

    def test_window_argument_is_refused(self):
        with self.assertRaises(WaylandUnsupported) as cm:
            Wayland("Terminal", options=self.options(self.stop))
        self.assertIn("not", str(cm.exception).lower())

    def test_refuses_to_start_without_an_emergency_stop(self):
        with self.assertRaises(WaylandUnsupported) as cm:
            Wayland(None, options=self.options())
        self.assertIn("emergency stop", str(cm.exception))

    def test_refuses_to_start_when_the_stop_keys_do_not_arrive(self):
        class OtherKeys(SwayIPC):
            KEYS = "Ctrl+Mod1+F12"

        ipc = OtherKeys(str(next(Path(self.sway.dir).glob("sway-ipc.*.sock"))))
        with self.assertRaisesRegex(WaylandUnsupported, "did not deliver"):
            Wayland(None, options=WaylandOptions(ipc=ipc, socket_path=self.sway.socket))


class SessionTests(unittest.TestCase):
    """The whole supervisor, driven as the desktop app drives it."""

    @unittest.skipUnless(find_sway() and shutil.which("mousepad") and shutil.which("dbus-run-session"),
                         "needs sway, Mousepad and D-Bus")
    def test_writes_two_notes_and_obeys_the_person(self):
        sway = Sway(*find_sway())
        self.addCleanup(sway.stop)
        env = dict(sway.env, WAYLAND_DISPLAY="wayland-1", GDK_BACKEND="wayland", GSETTINGS_BACKEND="memory",
                   SWAYSOCK=str(next(Path(sway.dir).glob("sway-ipc.*.sock"))),
                   PYTHONPATH=str(Path(__file__).resolve().parents[2]))
        script = Path(__file__).with_name("wayland_desktop.py")
        result = subprocess.run(["dbus-run-session", sys.executable, str(script)], env=env, timeout=90,
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


class TouchStopTests(WaylandCase):
    """Without a stop shortcut, any input of the person ends a hands-free session."""

    def setUp(self):
        self.human = Human(self.sway)
        self.addCleanup(self.human.close)
        time.sleep(0.4)
        self.drain()

    def start(self) -> Wayland:
        w = Wayland(None, options=self.options(TouchStop()))
        self.addCleanup(w.close)
        w.touch_stops = True
        return w

    def touch_during(self, action, after):
        w = self.start()
        w.perform(action)
        self.assertIsNone(w.interrupted(), "It stopped by itself")

        def tap():  # Like a key: something at the start and at the end, 80 ms apart.
            self.human.nudge()
            time.sleep(0.08)
            self.human.nudge()

        touch = threading.Timer(after, tap)
        touch.start()
        with self.assertRaises(WaylandInterrupted) as stopped:
            w.perform(action)
        touch.join()
        self.assertEqual(stopped.exception.reason, "stop")
        self.assertIn("mouse or keyboard", w.stop_reason)

    def test_a_tap_at_any_moment(self):
        for action, moments in (
            ({"kind": "drag", "x": 0.05, "y": 0.1, "toX": 0.55, "toY": 0.7}, (0.02, 0.06, 0.1, 0.3)),
            ({"kind": "scroll", "x": 0.3, "y": 0.4, "dy": 10}, (0.02, 0.06, 0.1, 0.3)),
            ({"kind": "doubleClick", "x": 0.3, "y": 0.4}, (0.02, 0.05)),
            ({"kind": "type", "text": "z" * 40}, (0.1, 0.13, 0.16, 0.19, 0.22, 0.25)),
        ):
            for after in moments:
                with self.subTest(kind=action["kind"], after=after):
                    self.drain()
                    self.touch_during(action, after)
                    buttons = [e[2] for e in self.events(0, "button")]
                    self.assertEqual(sum(1 if down else -1 for down in buttons), 0, "a button is still held")

    def test_its_own_last_key_is_not_a_touch(self):
        """GNOME reports when the last input was. In a pause while typing, that is the bot's own key."""
        w = self.start()
        time.sleep(0.5)
        w._acting = True
        own_key = time.monotonic()

        def listen():
            w._on_resumed(own_key)
            return True

        with mock.patch.object(w, "_wait_idle_alone", listen):
            w._quiet()
        w._acting = False
        self.assertIsNone(w.interrupted())

    def test_a_tap_while_starting_does_not_dull_the_session(self):
        calm = self.start()._alone_s
        for after in (0.5, 0.65, 0.8):
            touch = threading.Timer(after, self.human.nudge)
            touch.start()
            self.assertLess(self.start()._alone_s, calm + 0.05)
            touch.join()

    def test_refuses_to_start_while_the_mouse_keeps_moving(self):
        done = threading.Event()

        def fidget():
            while not done.wait(0.03):
                self.human.nudge(1.0)

        person = threading.Thread(target=fidget, daemon=True)
        person.start()
        self.addCleanup(person.join)
        self.addCleanup(done.set)
        with mock.patch("computer_use.wayland.HANDS_OFF_S", 2.0):
            with self.assertRaisesRegex(WaylandUnsupported, "Let go"):
                self.start()


class SwayShortcutTests(SwayCase):
    """The stop has to win over what the person bound to the same keys, and give the keys back."""

    KEYS = "Ctrl+Mod1+Escape"

    def setUp(self):
        self.ran = Path(self.sway.dir, "ran")
        self.ran.unlink(missing_ok=True)
        self.addCleanup(self.sway.msg, "reload")
        self.addCleanup(self.sway.msg, 'mode "default"')
        conn = self.sway.connect()
        self.addCleanup(conn.close)
        self.keyboard = Keyboard(conn, conn.bind("wl_seat", 5), lambda s: (conn.roundtrip(), time.sleep(s)), lambda: None)
        conn.roundtrip()

    def start(self) -> Wayland:
        ipc = SwayIPC(str(next(Path(self.sway.dir).glob("sway-ipc.*.sock"))))
        w = Wayland(None, options=WaylandOptions(ipc=ipc, socket_path=self.sway.socket))
        self.addCleanup(w.close)
        return w

    def press(self):
        self.keyboard.chord([resolve_key(k) for k in ("Control", "Alt", "Escape")])
        time.sleep(0.3)

    def assertStopsAndGivesBack(self, w):
        self.press()
        self.assertEqual(w.interrupted(), "stop")
        self.assertFalse(self.ran.exists(), "The proof or the stop ran the person's command")
        w.close()
        self.press()
        self.assertTrue(self.ran.exists(), "The person's shortcut is gone after the session")

    def test_wins_over_a_binding_of_the_person(self):
        self.sway.msg(f"bindsym {self.KEYS} exec touch {self.ran}")
        self.assertStopsAndGivesBack(self.start())

    def test_works_in_another_mode(self):
        self.sway.msg(f'mode "resize" bindsym {self.KEYS} exec touch {self.ran}')
        w = self.start()
        self.sway.msg('mode "resize"')
        time.sleep(1.1)
        self.assertNotEqual(w.interrupted(), "stop")
        self.assertStopsAndGivesBack(w)

    def test_wins_over_a_binding_for_one_keyboard(self):
        name = next(i["identifier"] for i in json.loads(self.sway.msg("-t", "get_inputs")) if i["type"] == "keyboard")
        self.sway.msg(f'bindsym --input-device="{name}" {self.KEYS} exec touch {self.ran}')
        w = self.start()
        self.press()
        self.assertEqual(w.interrupted(), "stop")
        self.assertFalse(self.ran.exists())


class SwayEscapeTests(unittest.TestCase):
    """Plain Escape from a real keyboard. Sway keeps a bound key from the apps, so it has to come back."""

    @classmethod
    def setUpClass(cls):
        found = find_sway()
        if not found:
            raise unittest.SkipTest("needs sway")
        outer = Sway(*found)
        cls.addClassCleanup(outer.stop)
        try:
            cls.sway = Sway(*found, inside=outer)
        except RuntimeError as e:
            raise unittest.SkipTest(f"sway could not start inside sway: {e}") from e
        cls.addClassCleanup(cls.sway.stop)
        cls.person = cls.keyboard(outer)
        cls.bot = cls.keyboard(cls.sway)
        cls.ran = Path(cls.sway.dir, "ran")
        # A general binding of the person shows when Sway handles Escape as usual again.
        cls.sway.msg(f"bindsym Escape exec touch {cls.ran}")

    @classmethod
    def keyboard(cls, sway):
        conn = sway.connect()
        cls.addClassCleanup(conn.close)
        return Keyboard(conn, conn.bind("wl_seat", 5), lambda s: (conn.roundtrip(), time.sleep(s)), lambda: None)

    def setUp(self):
        self.ipc = SwayIPC(str(next(Path(self.sway.dir).glob("sway-ipc.*.sock"))))
        self.stop = SwayStop(self.ipc)
        self.ran.unlink(missing_ok=True)

    def press(self, keyboard):
        keyboard.chord([resolve_key("Escape")])
        time.sleep(0.4)
        try:
            return self.ran.exists()
        finally:
            self.ran.unlink(missing_ok=True)

    def test_stops_for_the_person_and_not_for_the_bot(self):
        self.addCleanup(self.stop.close)
        self.assertTrue(self.press(self.bot))
        self.assertFalse(self.stop.triggered)
        self.assertFalse(self.press(self.person))
        self.assertTrue(self.stop.triggered)

    def test_comes_back_after_the_session(self):
        self.stop.close()
        self.assertTrue(self.press(self.person))

    def test_a_crash_costs_one_press_at_most(self):
        self.stop.events.close()
        self.ipc.close()
        self.assertFalse(self.press(self.person))
        self.assertTrue(self.press(self.person))


class SwayGuardTests(unittest.TestCase):
    def clicks(self, *nodes, floating=()):
        ipc = SwayIPC.__new__(SwayIPC)
        # Sway gives every workspace the fullscreen mode 1.
        ipc.ask = lambda *_: {"type": "root", "nodes": [
            {"type": "workspace", "fullscreen_mode": 1, "nodes": list(nodes), "floating_nodes": list(floating)}]}
        try:
            ipc.guard_input(5, 5)
            return True
        except Unsent:
            return False

    @staticmethod
    def view(name, kind="con"):
        return {"type": kind, "name": name, "pid": 1, "visible": True, "rect": {"x": 0, "y": 0, "width": 9, "height": 9}}

    def test_clicks_only_where_an_app_is_certainly_above_skydocked(self):
        own, app = self.view("Skydocked"), self.view("Notes", "floating_con")
        self.assertTrue(self.clicks(own, floating=[app]))
        self.assertTrue(self.clicks(own, {"type": "con", "fullscreen_mode": 1, "nodes": [self.view("Notes")]}))
        self.assertFalse(self.clicks(own, self.view("Notes")))
        self.assertFalse(self.clicks(floating=[app, {"type": "floating_con", "nodes": [own]}]), "A split that floats")


class PointerTests(WaylandCase):
    def assertPointerAt(self, probe: int, sx: float, sy: float):
        pos = [e for e in self.events(probe) if e[0] in ("enter", "motion")]
        self.assertTrue(pos, "pointer never reached the window")
        self.assertAlmostEqual(pos[-1][1], sx, delta=1.5)
        self.assertAlmostEqual(pos[-1][2], sy, delta=1.5)

    def test_click_on_first_monitor(self):
        self.w.perform({"kind": "click", "x": 0.25, "y": 0.5})
        gx, gy = self.global_target(0.25, 0.5)
        self.assertPointerAt(0, gx, gy)
        self.assertEqual([e[1:] for e in self.events(0, "button")], [(LEFT_BTN, 1), (LEFT_BTN, 0)])

    def test_click_on_second_monitor_uses_desktop_coordinates(self):
        self.w.perform({"kind": "click", "x": 0.9, "y": 0.5})
        gx, gy = self.global_target(0.9, 0.5)
        self.assertPointerAt(1, gx - OUT1[0], gy)
        self.assertEqual([e[1:] for e in self.events(1, "button")], [(LEFT_BTN, 1), (LEFT_BTN, 0)])
        self.assertEqual(self.events(0, "button"), [])

    def test_click_in_gap_between_monitors_is_refused(self):
        with self.assertRaises(WaylandError) as cm:
            self.w.perform({"kind": "click", "x": 0.9, "y": 0.95})
        self.assertIn("gap", str(cm.exception))
        self.assertEqual(self.events(0, "button") + self.events(1, "button"), [])
        self.assertIsNone(self.w.interrupted())

    def test_right_and_double_click(self):
        self.w.perform({"kind": "rightClick", "x": 0.1, "y": 0.1})
        self.assertEqual([e[1:] for e in self.events(0, "button")], [(RIGHT_BTN, 1), (RIGHT_BTN, 0)])
        self.drain()
        self.w.perform({"kind": "doubleClick", "x": 0.1, "y": 0.1})
        self.assertEqual([e[1:] for e in self.events(0, "button")], [(LEFT_BTN, 1), (LEFT_BTN, 0)] * 2)

    def test_move_does_not_press_anything(self):
        self.w.perform({"kind": "move", "x": 0.5, "y": 0.5})
        self.assertPointerAt(0, *self.global_target(0.5, 0.5))
        self.assertEqual(self.events(0, "button"), [])

    def test_drag_presses_moves_and_releases(self):
        self.w.perform({"kind": "drag", "x": 0.1, "y": 0.1, "toX": 0.4, "toY": 0.6})
        evs = self.events(0)
        kinds = [e[0] for e in evs]
        down = kinds.index("button")
        self.assertEqual(evs[down][1:], (LEFT_BTN, 1))
        self.assertEqual(evs[-1][1:], (LEFT_BTN, 0))
        moves_while_held = [e for e in evs[down:] if e[0] == "motion"]
        self.assertGreaterEqual(len(moves_while_held), 3)
        tx, ty = self.global_target(0.4, 0.6)
        self.assertAlmostEqual(moves_while_held[-1][1], tx, delta=1.5)
        self.assertAlmostEqual(moves_while_held[-1][2], ty, delta=1.5)

    def test_scroll_down_is_positive_and_up_is_negative(self):
        self.w.perform({"kind": "scroll", "x": 0.3, "y": 0.3, "dy": 3})
        axis = [e[2] for e in self.events(0, "axis")]
        self.assertEqual(len(axis), 3)
        self.assertTrue(all(v > 0 for v in axis))
        self.drain()
        self.w.perform({"kind": "scroll", "x": 0.3, "y": 0.3, "dy": -2})
        self.assertTrue(all(e[2] < 0 for e in self.events(0, "axis")))
        self.assertEqual(len(self.events(0, "axis")), 2)


class KeyboardTests(WaylandCase):
    def setUp(self):
        super().setUp()
        self.focus(0)
        self.drain()

    def keys(self):
        return [e for e in self.events(0, "key")]

    def test_ctrl_a_chord_has_control_active_for_a_and_releases_everything(self):
        self.w.perform({"kind": "key", "keys": ["Control", "a"]})
        keys = self.keys()
        self.assertEqual([(k[1], k[3]) for k in keys if k[1] in ("a", "Control_L")].count(("a", 1)), 1)
        a_down = next(k for k in keys if k[1] == "a" and k[3] == 1)
        self.assertTrue(a_down[4] & 0x4, "Control was not active when 'a' went down")
        downs = [k[1] for k in keys if k[3] == 1]
        ups = [k[1] for k in keys if k[3] == 0]
        self.assertCountEqual(downs, ups)
        mods = [e[1] for e in self.events(0, "mods")]
        self.assertEqual(mods[-1], 0)

    def test_named_key(self):
        self.w.perform({"kind": "key", "keys": ["Return"]})
        self.assertEqual([(k[1], k[3]) for k in self.keys()], [("Return", 1), ("Return", 0)])

    def test_type_produces_exact_text_including_non_latin(self):
        text = "Hi there, é € 日本 😀 ok"
        self.w.perform({"kind": "type", "text": text})
        got = "".join(k[2] for k in self.keys() if k[3] == 1)
        self.assertEqual(got, text)
        self.assertEqual(len([k for k in self.keys() if k[3] == 1]), len([k for k in self.keys() if k[3] == 0]))

    def test_newline_and_tab_become_keys(self):
        self.w.perform({"kind": "type", "text": "a\tb\n"})
        names = [k[1] for k in self.keys() if k[3] == 1]
        self.assertEqual(names, ["a", "Tab", "b", "Return"])

    def test_no_keymap_error_events(self):
        self.w.perform({"kind": "type", "text": "x" * 120})
        self.assertEqual(self.events(0, "badkeymap"), [])
        self.assertEqual(self.events(0, "key-nokeymap"), [])


class InvalidActionTests(WaylandCase):
    def test_bad_actions_send_nothing(self):
        bad = [
            {"kind": "click", "x": 1.5, "y": 0.5},
            {"kind": "click", "x": float("nan"), "y": 0.5},
            {"kind": "click", "y": 0.5},
            {"kind": "scroll", "x": 0.5, "y": 0.5, "dy": 0},
            {"kind": "scroll", "x": 0.5, "y": 0.5, "dy": 10_000},
            {"kind": "key", "keys": []},
            {"kind": "key", "keys": ["NotARealKeyName"]},
            {"kind": "key", "keys": ["Caps_Lock"]},
            {"kind": "type", "text": 5},
            {"kind": "type", "text": "x" * 6000},
            {"kind": "type", "text": "bell\x07"},
            {"kind": "teleport"},
            {},
        ]
        for action in bad:
            with self.subTest(action=action):
                with self.assertRaises(InvalidAction):
                    self.w.perform(action)
        self.assertEqual(self.events(0) + self.events(1), [])
        self.assertIsNone(self.w.interrupted())


class EmergencyStopTests(WaylandCase):
    def test_stop_during_capture_discards_image(self):
        capture = self.w._capturer.capture

        def stop_after_frame():
            image = capture()
            self.stop.triggered = True
            return image

        self.w._capturer.capture = stop_after_frame
        with self.assertRaises(WaylandInterrupted):
            self.w.capture()

    def test_stop_before_action_blocks_it(self):
        self.stop.triggered = True
        self.assertEqual(self.w.interrupted(), "stop")
        with self.assertRaises(WaylandInterrupted) as cm:
            self.w.perform({"kind": "click", "x": 0.5, "y": 0.5})
        self.assertEqual(cm.exception.reason, "stop")
        self.assertEqual(self.events(0, "button"), [])
        with self.assertRaises(WaylandInterrupted):
            self.w.capture()

    def test_stop_cannot_be_reset(self):
        self.stop.triggered = True
        self.assertEqual(self.w.interrupted(), "stop")
        self.w.reset()
        self.assertEqual(self.w.interrupted(), "stop")

    def test_stop_during_typing_aborts_and_releases_keys(self):
        self.focus(0)
        self.drain()
        threading.Timer(0.3, lambda: setattr(self.stop, "triggered", True)).start()
        t0 = time.monotonic()
        with self.assertRaises(WaylandInterrupted) as cm:
            self.w.perform({"kind": "type", "text": "abcdefghij" * 400})
        self.assertEqual(cm.exception.reason, "stop")
        self.assertLess(time.monotonic() - t0, 2.0)
        keys = self.events(0, "key")
        self.assertGreater(len([k for k in keys if k[3] == 1]), 0)
        self.assertEqual(len([k for k in keys if k[3] == 1]), len([k for k in keys if k[3] == 0]))
        self.assertEqual(self.events(0, "mods")[-1][1] if self.events(0, "mods") else 0, 0)
        self.assertEqual(self.w.interrupted(), "stop")

    def test_stop_during_drag_releases_button(self):
        threading.Timer(0.25, lambda: setattr(self.stop, "triggered", True)).start()
        with self.assertRaises(WaylandInterrupted):
            self.w.perform({"kind": "drag", "x": 0.0, "y": 0.0, "toX": 0.55, "toY": 0.8})
        buttons = [e[2] for e in self.events(0, "button")]
        self.assertEqual(buttons, [1, 0])

    def test_stop_during_idle_thinking_is_reported(self):
        self.assertIsNone(self.w.interrupted())
        self.stop.triggered = True
        self.assertEqual(self.w.interrupted(), "stop")

    def test_close_reports_stop_and_is_idempotent(self):
        self.w.close()
        self.w.close()
        self.assertEqual(self.w.interrupted(), "stop")
        with self.assertRaises(WaylandInterrupted):
            self.w.perform({"kind": "move", "x": 0.5, "y": 0.5})


class PhysicalInterventionTests(WaylandCase):
    def setUp(self):
        super().setUp()
        self.human = Human(self.sway)
        self.addCleanup(self.human.close)
        time.sleep(0.4)  # desktop quiet

    def test_quiet_desktop_reports_nothing(self):
        time.sleep(0.3)
        self.assertIsNone(self.w.interrupted())

    def test_human_input_while_thinking_pauses(self):
        time.sleep(0.3)
        self.human.nudge()
        self.assertEqual(self.w.interrupted(), "pause")
        self.assertIn("someone else", self.w.pause_reason)
        with self.assertRaises(WaylandInterrupted) as cm:
            self.w.perform({"kind": "click", "x": 0.5, "y": 0.5})
        self.assertEqual(cm.exception.reason, "pause")
        self.assertEqual(self.events(0, "button"), [])

    def test_reset_resumes_after_the_person_stops(self):
        time.sleep(0.3)
        self.human.nudge()
        self.assertEqual(self.w.interrupted(), "pause")
        self.w.reset()
        self.assertIsNone(self.w.interrupted())
        self.w.perform({"kind": "click", "x": 0.5, "y": 0.5})
        self.assertEqual(len(self.events(0, "button")), 2)

    def test_pause_is_sticky_until_reset(self):
        time.sleep(0.3)
        self.human.nudge()
        time.sleep(0.4)
        self.assertEqual(self.w.interrupted(), "pause")
        self.assertEqual(self.w.interrupted(), "pause")

    def test_stop_outranks_pause(self):
        time.sleep(0.3)
        self.human.nudge()
        self.stop.triggered = True
        self.assertEqual(self.w.interrupted(), "stop")

    def test_own_actions_do_not_cause_a_pause(self):
        for _ in range(3):
            self.w.perform({"kind": "click", "x": 0.4, "y": 0.4})
            self.assertIsNone(self.w.interrupted())
        self.w.perform({"kind": "type", "text": "no false alarm"})
        self.assertIsNone(self.w.interrupted())

    def test_human_typing_during_long_text_pauses_between_chunks(self):
        stop = threading.Event()

        def interfere():
            time.sleep(0.25)
            while not stop.is_set():
                self.human.nudge(1.0)
                time.sleep(0.02)

        t = threading.Thread(target=interfere, daemon=True)
        t.start()
        try:
            with self.assertRaises(WaylandInterrupted) as cm:
                self.w.perform({"kind": "type", "text": "z" * 400})
        finally:
            stop.set()
            t.join()
        self.assertEqual(cm.exception.reason, "pause")
        keys = self.events(0, "key")
        self.assertEqual(len([k for k in keys if k[3] == 1]), len([k for k in keys if k[3] == 0]))
        self.assertEqual(self.w.interrupted(), "pause")


if __name__ == "__main__":
    unittest.main()
