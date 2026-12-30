import base64
import io
import json
import os
import socket
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from PIL import Image

from controller import Stopped, changed, picture, run
from tab import Tab, TabInterrupted


class Surface:
    def __init__(self):
        self.frame = Image.new("RGB", (500, 400), "white")
        self.actions = []
        self.closed = False

    def capture(self):
        return self.frame.copy()

    def perform(self, action):
        self.actions.append(action)
        self.frame.paste("green", (50, 50, 150, 150))

    def close(self):
        self.closed = True


class Supervisor:
    def __init__(self):
        self.review = []
        self.announced = []
        self.ending = None

    def checkpoint(self):
        return False

    def approve(self, action, frame):
        self.review.append(action)

    def announce(self, action):
        self.announced.append(action["kind"])

    def finish(self, word):
        self.ending = word

    def wait(self, seconds):
        pass


class ControllerTest(unittest.TestCase):
    def setUp(self):
        self.surface = Surface()
        self.ui = Supervisor()
        self.click = dict(kind="click", x=0.2, y=0.25)
        self.done = dict(kind="done", message="Green")
        self.requests = []

    def play(self, *actions, scope="window"):
        def plan(observation):
            self.requests.append(observation)
            return {"action": actions[len(self.requests)-1]}
        return run(self.surface, self.ui, "Make green", scope, plan, lambda _: [])

    def test_input_that_was_never_sent_can_be_tried_again(self):
        class Unsent(RuntimeError):
            reason = "unsent"

        perform, refusals = self.surface.perform, [Unsent("Another control has the keyboard now.")]

        def refuse_once(action):
            if refusals:
                raise refusals.pop()
            perform(action)

        self.surface.perform = refuse_once
        self.assertEqual(self.play(self.click, self.click, self.done), "Model report: Green")
        self.assertEqual(self.surface.actions, [self.click])
        self.assertIn("Nothing was sent. Another control", self.requests[1]["history"][-1])
        self.requests.clear()
        self.surface.perform = lambda action: (_ for _ in ()).throw(Unsent("Moved."))
        with self.assertRaisesRegex(RuntimeError, "Moved"):
            self.play(*[self.click] * 9)
        self.assertEqual(len(self.requests), 5)

    def test_a_playing_video_does_not_block_a_verified_tab(self):
        frames = (Image.new("RGB", (500, 400), color) for color in ["white", "black"] * 40)
        self.surface.capture = lambda: next(frames)
        self.surface.steady = lambda action: action["kind"] == "done"
        self.assertEqual(self.play(self.done), "Model report: Green")

    def test_desktop_review_maps_title_to_local_window(self):
        self.surface.apps = lambda: [(123, "Editor"), (456, "Notes")]
        self.surface.focus_app = self.surface.actions.append
        self.play(dict(kind="focus", app=2), self.done, scope="desktop")
        self.assertEqual(self.requests[0]["apps"], ["Editor", "Notes"])
        self.assertEqual(self.ui.review, [dict(kind="focus", app=2, title="Notes")])
        self.assertEqual(self.surface.actions, [456])

    def test_window_replaced_or_renamed_during_review(self):
        for replacement in [(456, "Editor"), (123, "Notes")]:
            self.requests.clear()
            self.surface.apps = lambda: [(123, "Editor")]
            self.ui.approve = lambda *_: setattr(self.surface, "apps", lambda: [replacement])
            self.play(dict(kind="focus", app=1), self.done, scope="desktop")
            self.assertIn("Nothing was sent", self.requests[-1]["history"][0])
            self.assertFalse(self.surface.actions)

    def test_narrow_scope_never_enumerates_or_switches_apps(self):
        self.surface.apps = lambda: self.fail("enumerated other apps")
        for scope in ("window", "tab"):
            self.requests.clear()
            with self.assertRaisesRegex(RuntimeError, "current desktop"):
                self.play(dict(kind="focus", app=1), scope=scope)
            self.assertNotIn("apps", self.requests[0])
            self.assertFalse(self.ui.review)

    def test_new_frame_after_action(self):
        self.assertIn("Green", self.play(self.click, self.done))
        self.assertEqual(self.ui.review, [self.click])
        self.assertEqual(self.surface.actions, [self.click])
        self.assertTrue(self.surface.closed)
        data = self.requests[-1]["image"]["data"]
        self.assertEqual(Image.open(io.BytesIO(base64.b64decode(data))).getpixel((100, 100))[1], 128)
        self.assertEqual(json.loads(self.requests[-1]["history"][0]), self.click)

    def test_ending_is_shown_while_the_controls_still_exist(self):
        seen = []
        self.ui.finish = lambda word: seen.append((word, self.surface.closed))
        for action, word in ((self.done, "Done"), (dict(kind="stop", message="No"), "Stopped")):
            self.surface.closed = False
            self.requests.clear()
            self.play(action)
            self.assertEqual(seen.pop(), (word, False))
            self.assertTrue(self.surface.closed)

    def test_failure_is_not_shown_as_done_and_a_failed_goodbye_still_reports(self):
        self.surface.perform = Mock(side_effect=RuntimeError("Broken"))
        with self.assertRaisesRegex(RuntimeError, "Broken"):
            self.play(self.click)
        self.assertIsNone(self.ui.ending)
        self.requests.clear()
        self.ui.finish = Mock(side_effect=RuntimeError("No display"))
        self.assertIn("Green", self.play(self.done))
        self.assertTrue(self.surface.closed)

    def test_desktop_announces_only_what_it_performs(self):
        self.surface.apps = lambda: []
        self.play(self.click, self.done, scope="desktop")
        self.assertEqual(self.ui.announced, ["click"])

    def test_target_moves_during_approval(self):
        self.ui.approve = lambda *_: self.surface.frame.putpixel((100, 100), (0, 0, 0))
        self.play(self.click, self.done)
        self.assertFalse(self.surface.actions)
        self.assertIn("Nothing was sent", self.requests[-1]["history"][0])

    def test_stale_display_and_drag_target(self):
        before = self.surface.capture()
        self.assertTrue(changed(before, before.resize((601, 400)), self.click))
        self.surface.frame.putpixel((300, 200), (0, 0, 0))
        self.assertTrue(changed(before, self.surface.frame, dict(self.click, toX=0.6, toY=0.5)))

    def test_stop_during_review(self):
        def deny(*_):
            raise Stopped()
        self.ui.approve = deny
        with self.assertRaises(Stopped):
            self.play(self.click)
        self.assertFalse(self.surface.actions)
        self.assertTrue(self.surface.closed)

    def test_human_input_invalidates_pending_action(self):
        checks = iter([False, False, True, False, False, False, False])
        self.ui.checkpoint = lambda: next(checks)
        self.play(self.click, self.done)
        self.assertFalse(self.surface.actions)
        self.assertFalse(self.ui.review)

    def test_stop_before_upload(self):
        def check():
            if self.surface.taken:
                raise Stopped()
        self.surface.taken = False
        self.ui.checkpoint = check
        def capture():
            self.surface.taken = True
            return self.surface.frame
        self.surface.capture = capture
        with self.assertRaises(Stopped):
            self.play(self.click)
        self.assertFalse(self.requests)

    def test_wayland_takeover_discards_input_and_replans(self):
        from computer_use.wayland import WaylandInterrupted
        def interrupted(_):
            raise WaylandInterrupted("pause")
        self.surface.perform = interrupted
        self.assertIn("Green", self.play(self.click, self.done))
        self.assertIn("Interrupted", self.requests[-1]["history"][0])

    def test_after_the_user_interferes_a_click_can_be_repeated_but_a_text_cannot(self):
        class Interrupted(RuntimeError):
            reason = "pause"

        def interrupted_once(perform):
            def attempt(action):
                self.surface.perform = perform
                raise Interrupted()
            return attempt

        self.surface.perform = interrupted_once(self.surface.perform)
        self.assertIn("Green", self.play(self.click, self.click, self.done))
        self.assertEqual(self.surface.actions, [self.click])
        self.requests.clear()
        self.surface.perform = interrupted_once(self.surface.perform)
        typing = dict(kind="type", text="hello")
        self.assertIn("before repeating", self.play(typing, typing))
        self.assertEqual(self.surface.actions, [self.click])

    def test_unrelated_animation_does_not_block_pointer(self):
        before = self.surface.capture()
        self.surface.frame.paste("blue", (320, 200, 420, 300))
        self.assertFalse(changed(before, self.surface.frame, self.click))
        self.assertTrue(changed(before, self.surface.frame, dict(kind="type", text="test")))

    def test_loop_limit(self):
        self.assertIn("32 step", self.play(*[dict(kind="wait")]*32))
        self.assertFalse(self.surface.actions)

    def test_repeated_action(self):
        self.assertIn("before repeating", self.play(self.click, self.click))
        self.assertEqual(len(self.surface.actions), 1)

    def test_tab_pause_requires_new_frame(self):
        tab = Tab.__new__(Tab)
        tab.has_frame = True
        with patch.object(tab, "_request", return_value={"valid": False}):
            with self.assertRaises(TabInterrupted):
                tab.capture()
        self.assertFalse(tab.has_frame)

    @unittest.skipUnless(hasattr(socket, "AF_UNIX"), "Linux Chrome bridge requires Unix domain sockets")
    def test_chrome_bridge(self):
        with tempfile.TemporaryDirectory() as runtime, patch.dict(os.environ, XDG_RUNTIME_DIR=runtime):
            with self.assertRaisesRegex(RuntimeError, "Skydrop Chrome Extension"):
                Tab()
            with socket.socket(socket.AF_UNIX) as listener:
                path = Path(runtime) / "orbital-chrome.sock"
                listener.bind(str(path))
                path.chmod(0o600)
                listener.listen()
                requests = []

                def serve():
                    conn, _ = listener.accept()
                    with conn, conn.makefile("rb") as lines:
                        for line in lines:
                            requests.append(json.loads(line))
                            reply = dict(ok=True, image=picture(self.surface.capture())["data"])
                            conn.sendall(json.dumps(reply).encode() + b"\n")
                thread = threading.Thread(target=serve, daemon=True)
                thread.start()
                tab = Tab()
                self.assertEqual(tab.capture().size, (500, 400))
                tab.perform(self.click)
                tab.close()
                thread.join(2)
                self.assertEqual(requests, [{"op": "capture"}, {"op": "action", "action": self.click}])
                path.chmod(0o666)
                with self.assertRaisesRegex(RuntimeError, "private"):
                    Tab()
