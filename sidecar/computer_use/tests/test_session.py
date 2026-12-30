"""The real supervisor in a disposable desktop with a scripted model and reviewer."""
import os
import subprocess
import sys
import time
import unittest
from pathlib import Path

from test_x11_support import Server, tools_available


@unittest.skipUnless(tools_available(), "needs Xvfb, Openbox and xdotool")
class SessionTest(unittest.TestCase):
    def test_wayland_direct_start_never_takes_over_the_shared_mouse(self):
        from unittest.mock import patch
        from computer_use.session import setup
        with patch.dict(os.environ, WAYLAND_DISPLAY="wayland-test"):
            with self.assertRaisesRegex(RuntimeError, "separate pointer"):
                setup("Play and pause", {}, direct_desktop=True)

    def test_review_perform_verify_and_stop(self):
        self.exercise("900x740x24")

    def test_hands_free_perform_verify_and_stop(self):
        self.exercise("900x740x24", hands_free=True)

    def test_fullscreen_player_cannot_hide_controls(self):
        self.exercise("640x640x24", hidden=True)

    def exercise(self, size, hidden=False, hands_free=False):
        with Server(size) as server:
            player = subprocess.Popen([sys.executable, str(Path(__file__).with_name("player.py"))],
                                      env=server.env, stdout=subprocess.PIPE, text=True)
            try:
                from demo import read
                self.assertEqual(read(player.stdout), "ready")
                env = dict(server.env, PYTHONPATH=os.pathsep.join(sys.path))
                mode = "hands-free" if hands_free else "review"
                result = subprocess.run([sys.executable, __file__, mode], env=env, timeout=20,
                                        capture_output=True, text=True)
                if hidden:
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("Computer Use controls are covered", result.stderr)
                    return
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("Stop observed", result.stdout, result.stderr)
                print(result.stdout.strip())
                self.assertEqual(read(player.stdout), "playing")
                self.assertEqual(player.stdout.readline().strip(), "paused")
            finally:
                player.terminate()
                player.wait(timeout=4)
                player.stdout.close()


if __name__ == "__main__":
    from computer_use.controller import run, Stopped
    from computer_use.session import GLib, Gtk, Monitor, setup
    from computer_use.x11 import X11

    def allow():
        for w in Gtk.Window.list_toplevels():
            if w.get_title() == "Review Skydocked input":
                button = next(b for b in w.get_child().get_children()
                              if isinstance(b, Gtk.Button) and b.get_label() == "Allow once")
                _, x, y = w.get_window().get_origin()
                left, top = button.translate_coordinates(w, 0, 0)
                subprocess.Popen(["xdotool", "mousemove", str(x + left + 15), str(y + top + button.get_allocated_height() // 2), "click", "1"])
                return False
        return True

    surface = X11(None)
    goal, scope, hands_free = "Play and pause", "desktop", False
    if "hands-free" in sys.argv:
        goal, scope, _, hands_free = setup(goal, {}, direct_desktop=True)
    ui = Monitor(surface, scope, hands_free=hands_free)
    if hands_free:
        subprocess.run(["xdotool", "mousemove", "370", "350"], check=True)
    ui.wait(0.5)
    if ui.hands_free:
        assert ui.state == "paused"
        assert ui.status.get_visible_child().get_text() == "Paused"
        assert ui.pause_button.get_accessible().get_name() == "Pause"
        assert ui.resume_button.get_accessible().get_name() == "Resume"
        ui.resume_button.clicked()
        assert ui.status.get_visible_child().get_text() == "Hands-free"
        _, left, top = ui.window.get_window().get_origin()
        width, height = ui.window.get_size()
        assert abs(left + width / 2 - 450) <= 1 and 370 < top < 740 - height
        x, y = ui.pause_button.translate_coordinates(ui.window, 10, 10)
        subprocess.run(["xdotool", "mousemove", str(left + x), str(top + y)], check=True)
        ui.wait(0.2)
        assert ui.state == "paused"
        assert ui.pause_button.translate_coordinates(ui.window, 10, 10) == (x, y)
        subprocess.run(["xdotool", "click", "1"], check=True)
        ui.wait(0.2)
        assert ui.state == "paused"
        ui.resume_button.clicked()
    actions = iter([dict(kind="click", x=0.355, y=0.432), dict(kind="key", keys=["space"])])
    def plan(observation):
        if len(observation['history']) == 2:
            start = time.monotonic()
            subprocess.Popen(["xdotool", "key", "ctrl+alt+Escape"])
            try:
                ui.wait(2)
            except Stopped:
                print("Stop observed after %.3fs" % (time.monotonic() - start))
                raise
            raise AssertionError("Stop missed")
        if not ui.hands_free:
            GLib.timeout_add(300, allow)
        return dict(action=next(actions))

    try:
        run(surface, ui, goal, scope, plan, lambda _: [])
    except Stopped:
        pass
    else:
        raise AssertionError("Did not stop")
