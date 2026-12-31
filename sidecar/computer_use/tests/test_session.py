"""The real supervisor in a disposable desktop with a scripted model and reviewer."""
import os
import shutil
import subprocess
import sys
import time
import unittest
from pathlib import Path

from test_x11_support import Server, tools_available


@unittest.skipUnless(tools_available(), "needs Xvfb, Openbox and xdotool")
class SessionTest(unittest.TestCase):
    @unittest.skipUnless(shutil.which("awesome"), "needs awesome")
    def test_a_tiling_window_manager_leaves_the_strip_and_the_focus_alone(self):
        script = """
import subprocess, time
from unittest.mock import Mock
from computer_use.session import Monitor
def focus():
    return subprocess.run(["xdotool", "getwindowfocus", "getwindowname"], capture_output=True, text=True).stdout.strip()
app = subprocess.Popen(["xmessage", "-geometry", "880x700", "app"])
while focus() != "xmessage":
    time.sleep(0.1)
ui = Monitor(Mock(spec=["interrupted", "reset"], **{"interrupted.return_value": None}), "desktop", hands_free=True)
ui.wait(0.6)
_, left, top = ui.window.get_window().get_origin()
width, height = ui.window.get_size()
focused = focus()
app.kill()
assert abs(left + width / 2 - 450) <= 2 and 600 < top < 740 - height, (left, top)
assert focused == "xmessage", "The strip took the keyboard focus"
"""
        with Server("900x740x24", wm=False) as server:
            server.spawn("awesome")
            server._wait(lambda: "window id" in server.run("xprop", "-root", "_NET_SUPPORTING_WM_CHECK").stdout, 20)
            env = dict(server.env, PYTHONPATH=os.pathsep.join(sys.path))
            result = subprocess.run([sys.executable, "-c", script], env=env, timeout=20, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)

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
        assert ui.touched is None, "Moving the mouse must not interrupt"
        assert not ui.checkpoint()
        assert [b.get_accessible().get_name() for b in ui.buttons] == ["Stop"]
        _, left, top = ui.window.get_window().get_origin()
        width, height = ui.window.get_size()
        assert abs(left + width / 2 - 450) <= 1 and 370 < top < 740 - height
        subprocess.run(["xdotool", "mousemove", "20", "20", "click", "1"], check=True)
        ui.wait(0.2)
        assert ui.touched is not None, "A click must be noticed"
        assert ui.checkpoint() and not ui.checkpoint()
        # A long drag: the bot waits for the drop and one quiet second.
        subprocess.Popen(["xdotool", "mousedown", "1", "sleep", "1.6", "mouseup", "1"])
        start = time.monotonic()
        ui.wait(0.3)
        assert ui.checkpoint() and time.monotonic() - start > 2.4, "The bot resumed during a drag"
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
