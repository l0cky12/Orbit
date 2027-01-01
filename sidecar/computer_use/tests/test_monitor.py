import contextlib
import io
import json
import os
import time
import unittest
from unittest.mock import Mock, patch

from PIL import Image


@unittest.skipUnless(os.environ.get("SKYDOCKED_TEST_XVFB") == "1", "requires isolated Xvfb")
class MonitorTest(unittest.TestCase):
    def test_tab_pause_indicates_where_to_resume_without_moving_the_controls(self):
        from computer_use.session import Monitor, Tab

        backend = Mock(spec=Tab)
        backend.interrupted.return_value = None
        monitor = Monitor(backend, "tab")
        self.addCleanup(monitor.window.destroy)
        monitor.wait(0.1)
        size = monitor.window.get_size()
        self.assertEqual(monitor.status.get_visible_child().get_text(), "Chrome tab")
        backend.interrupted.return_value = "pause"
        monitor.wait(0.1)
        self.assertEqual(monitor.status.get_visible_child().get_text(), "Resume in Chrome")
        self.assertFalse(monitor.resume_button.get_sensitive())
        self.assertEqual(monitor.window.get_size(), size)
        backend.interrupted.return_value = None
        monitor.tick()
        self.assertEqual(monitor.status.get_visible_child().get_text(), "Chrome tab")

    def test_direct_desktop_skips_setup_only_with_a_task(self):
        from computer_use.session import setup

        with patch("computer_use.session.Gtk.Dialog", side_effect=AssertionError("unexpected setup")):
            self.assertEqual(setup("  Open the editor  ", {}, direct_desktop=True),
                             ("Open the editor", "desktop", None, True))
            for draft in ("  ", "a" * 2001):
                with self.assertRaises(ValueError):
                    setup(draft, {}, direct_desktop=True)

    def test_review_and_interruption(self):
        from computer_use.session import GLib, Gtk, Monitor, Stopped, setup

        def descendants(widget):
            yield widget
            if isinstance(widget, Gtk.Container):
                for child in widget.get_children():
                    yield from descendants(child)

        def inspect():
            dialog = next(w for w in Gtk.Window.list_toplevels() if w.get_title() == "Computer Use")
            scope = next(w for w in descendants(dialog) if isinstance(w, Gtk.ComboBoxText))
            start = dialog.get_widget_for_response(Gtk.ResponseType.OK)
            auto = dialog.get_widget_for_response(Gtk.ResponseType.APPLY)
            states.append(start.get_sensitive())
            scope.set_active_id("tab")
            states.append(auto.get_visible())
            scope.set_active_id("desktop")
            states.append(start.get_sensitive())
            states.append(auto.get_visible() and auto.get_sensitive())
            dialog.response(Gtk.ResponseType.OK)
            return False

        states = []
        GLib.timeout_add(100, inspect)
        result = setup("Find a track", {"provider": "ollama", "model": "vision"})
        self.assertEqual(result, ("Find a track", "desktop", None, False))
        self.assertEqual(states, [False, False, True, True])
        surface = Mock(spec=["interrupted", "reset", "show_desktop_border"])
        surface.interrupted.return_value = None
        scoped = Monitor(surface, "window", hands_free=True)
        self.assertFalse(scoped.hands_free)
        surface.show_desktop_border.assert_not_called()
        scoped.window.destroy()
        monitor = Monitor(surface, "desktop")
        surface.show_desktop_border.assert_called_once_with()

        def allow():
            dialog = next(w for w in Gtk.Window.list_toplevels() if w.get_title() == "Review Skydocked input")
            for child in descendants(dialog):
                if isinstance(child, Gtk.Button) and child.get_label() == "Allow once":
                    child.clicked()
            return False

        GLib.timeout_add(100, allow)
        monitor.approve(dict(kind="click", x=0.5, y=0.5), Image.new("RGB", (640, 480)))
        self.assertFalse(monitor.checkpoint())
        surface.interrupted.return_value = "pause"
        monitor.tick()
        self.assertEqual(monitor.state, "paused")
        monitor.resume()
        surface.interrupted.return_value = "stop"
        with self.assertRaises(Stopped):
            monitor.approve(dict(kind="click", x=0.5, y=0.5), Image.new("RGB", (640, 480)))
        self.assertNotIn("Review Skydocked input", [w.get_title() for w in Gtk.Window.list_toplevels()])
        with self.assertRaises(Stopped):
            monitor.checkpoint()
        monitor.window.destroy()

    def test_hands_free_requires_desktop_and_continues_after_the_user_steps_in(self):
        from computer_use.session import GLib, Gtk, Monitor, Stopped, setup

        def start():
            dialog = next(w for w in Gtk.Window.list_toplevels() if w.get_title() == "Computer Use")
            scope = next(w for w in dialog.get_content_area() if isinstance(w, Gtk.ComboBoxText))
            scope.set_active_id("desktop")
            dialog.get_widget_for_response(Gtk.ResponseType.APPLY).clicked()
            return False

        GLib.timeout_add(100, start)
        _, scope, _, automatic = setup("Find a track", {"provider": "local", "model": "vision"})
        self.assertTrue(automatic)
        surface = Mock(spec=["interrupted", "reset", "front"])
        surface.interrupted.return_value = None
        surface.front.return_value = "Notes.txt - Notepad"
        monitor = Monitor(surface, scope, hands_free=automatic)
        self.addCleanup(monitor.window.destroy)
        self.assertTrue(surface.ignore_motion)
        self.assertEqual([control.get_accessible().get_name() for control in monitor.buttons], ["Stop"])
        monitor.wait(0.1)
        size = monitor.window.get_size()
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            monitor.announce(dict(kind="type", text="secret"))
        self.assertEqual(monitor.label.get_text(), "Typing in Notepad")
        self.assertEqual(json.loads(output.getvalue()), {"event": "step", "text": "Typing in Notes.txt - Notepad"})
        monitor.wait(0.1)
        self.assertEqual(monitor.window.get_size(), size)
        monitor.approve(dict(kind="click", x=0.5, y=0.5), Image.new("RGB", (640, 480)))
        self.assertFalse(monitor.checkpoint())
        # The user clicks. The bot waits until the user is quiet, then looks again.
        surface.interrupted.side_effect = iter(["pause"] + [None] * 1000)
        start = time.monotonic()
        self.assertTrue(monitor.checkpoint())
        self.assertGreaterEqual(time.monotonic() - start, 0.95)
        surface.reset.assert_called_once_with()
        self.assertFalse(monitor.checkpoint())
        surface.interrupted.side_effect = None
        surface.interrupted.return_value = "stop"
        with self.assertRaises(Stopped):
            monitor.checkpoint()

    def test_finish_fades_the_border_and_then_hides_the_controls(self):
        from computer_use.session import Monitor

        surface = Mock(spec=["interrupted", "reset", "fade"])
        monitor = Monitor(surface, "desktop", hands_free=True)
        self.addCleanup(monitor.window.destroy)
        start = time.monotonic()
        monitor.finish("Done")
        self.assertLess(time.monotonic() - start, 6)
        levels = [call.args[0] for call in surface.fade.call_args_list]
        self.assertEqual(levels, sorted(levels, reverse=True))
        self.assertEqual(levels[-1], 0)
        self.assertEqual(monitor.label.get_text(), "Done")
        self.assertFalse(monitor.window.get_visible())
