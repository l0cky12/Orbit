import os
import unittest
from unittest.mock import Mock

from PIL import Image


@unittest.skipUnless(os.environ.get("ORBIT_TEST_XVFB") == "1", "requires isolated Xvfb")
class MonitorTest(unittest.TestCase):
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
            states.append(start.get_sensitive())
            scope.set_active_id("desktop")
            states.append(start.get_sensitive())
            dialog.response(Gtk.ResponseType.OK)
            return False

        states = []
        GLib.timeout_add(100, inspect)
        goal, scope, target = setup("Find a track", {"provider": "ollama", "model": "vision"})
        self.assertEqual((goal, scope, target), ("Find a track", "desktop", None))
        self.assertEqual(states, [False, True])
        surface = Mock(spec=["interrupted", "reset", "show_desktop_border"])
        surface.interrupted.return_value = None
        scoped = Monitor(surface, "window")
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
        surface.interrupted.return_value = "stop"
        with self.assertRaises(Stopped):
            monitor.checkpoint()
        monitor.window.destroy()
