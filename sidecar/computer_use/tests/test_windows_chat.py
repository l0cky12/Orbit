"""No capture, real window enumeration, activation or OS input in these tests."""
import sys
import unittest
from unittest.mock import Mock, patch

if sys.platform == "win32":
    from computer_use import windows_apps as apps, windows


@unittest.skipUnless(sys.platform == "win32", "Windows controller")
class WindowsChat(unittest.TestCase):
    def setUp(self):
        self.path = apps.program("Notepad")
        self.window = ((801, 77), "Disposable")
        self.check = Mock()
        self.wait = Mock()
        self.image = patch.object(apps, "image_path", return_value=self.path)
        self.image.start()
        self.addCleanup(self.image.stop)
        self.open = patch.object(apps.os, "startfile").start()
        self.addCleanup(patch.stopall)

    def resolve(self, windows, goal="Open Notepad"):
        return apps.resolve("Notepad", windows, self.check, self.wait, goal)

    def desktop(self, **fields):
        desktop = windows.Desktop.__new__(windows.Desktop)
        desktop.chat, desktop.bound, desktop.tab = True, self.window[0], (42, 801, 5)
        desktop.expected_text, desktop.focused, desktop.view = None, (9,), (0, 0, 900, 700)
        desktop.verify_window = Mock()
        desktop.area = Mock(return_value=desktop.view)
        desktop.identity = Mock(return_value="same")
        desktop.observed = "same"
        vars(desktop).update(fields)
        return desktop

    def test_resume_requires_the_same_window_process_and_selected_tab(self):
        desktop = self.desktop(apps=Mock(return_value=[self.window]), focus_app=Mock())
        browser = {"path": str(self.path)}
        with patch.object(windows, "selected_tab", return_value=(1, 2)):
            with self.assertRaisesRegex(RuntimeError, "tab changed"):
                desktop.resume([801, 77, [1, 3]], None, browser)
            with self.assertRaisesRegex(RuntimeError, "no longer available"):
                desktop.resume([801, 78, [1, 2]], None, browser)
            desktop.focus_app.assert_not_called()
            desktop.resume([801, 77, [1, 2]], None, browser)
        desktop.focus_app.assert_called_once_with((801, 77))
        desktop.verify_window.assert_called_once()

    def test_only_escape_from_the_keyboard_of_the_user_stops(self):
        def packet(key, message=0x100, tag=0):
            return [1, 40, 0, 0, 0, 0, 1, key << 16, message, tag, 0, 0]
        self.assertTrue(windows.is_user_escape(packet(27)))
        self.assertTrue(windows.is_user_escape(packet(27, 0x104)))
        self.assertFalse(windows.is_user_escape(packet(27, tag=windows.INPUT_TAG)))  # The bot closes a dialog.
        self.assertFalse(windows.is_user_escape(packet(27, 0x101)))  # Released, from before the session.
        self.assertFalse(windows.is_user_escape(packet(65)))

    def test_existing_window_is_not_launched(self):
        self.assertEqual(self.resolve(lambda: [self.window]), self.window[0])
        self.open.assert_not_called()
        self.assertFalse(apps.matches("Paint", self.path))

    def test_closed_application_opens_fixed_exe_once(self):
        with patch.object(apps.Path, "is_file", return_value=True):
            self.assertEqual(self.resolve(Mock(side_effect=[[], [], [self.window]])), self.window[0])
        self.open.assert_called_once_with(self.path)
        self.check.assert_called()

    def test_missing_app_and_gui_only_no_launch(self):
        with patch.object(apps.Path, "is_file", return_value=False), self.assertRaisesRegex(RuntimeError, "installed"):
            self.resolve(lambda: [])
        with self.assertRaisesRegex(RuntimeError, "visible controls"):
            self.resolve(lambda: [], "Open Notepad using GUI only")
        self.open.assert_not_called()

    def test_several_windows_use_the_front_one_without_a_question(self):
        self.assertEqual(self.resolve(lambda: [self.window, ((802, 77), "Behind")]), self.window[0])
        self.open.assert_not_called()

    def open_tab(self, *polls, opens=True, front=0):
        """Each poll maps a window to the tab it shows. The first poll is before the page opens."""
        desktop = self.desktop(browser_tabs=Mock(side_effect=polls), reply=Mock(), wait=Mock())
        with patch.object(windows, "emit") as emit, patch.object(windows, "user") as user:
            user.GetForegroundWindow.return_value = front
            found = desktop.open_tab({"name": "Helium", "path": "C:/helium/chrome.exe", "opens": opens})
        return found, [call.args for call in emit.call_args_list]

    def test_new_tab_identifies_the_window_among_several(self):
        a, b = (801, 77), (802, 77)
        before = {a: (1,), b: (2,)}
        after = {a: (1,), b: (3,)}
        self.assertEqual(self.open_tab(before, before, after, after), (b, [("openPage",)]))

    def test_new_window_and_starting_browser_settle_before_input(self):
        a, b = (801, 77), (802, 77)
        self.assertEqual(self.open_tab({a: (1,)}, {a: (1,), b: (2,)}, {a: (1,), b: (2,)})[0], b)
        # A closed browser restores old windows first and shows the page in front.
        self.assertEqual(self.open_tab({}, {a: (1,)}, {b: (2,), a: (1,)}, {b: (2,), a: (1,)}, front=802)[0], b)

    def test_current_tab_opens_nothing(self):
        self.assertEqual(self.open_tab({(801, 77): (1,), (802, 77): (2,)}, opens=False), ((801, 77), []))
        with self.assertRaisesRegex(RuntimeError, "Open Helium first"):
            self.open_tab({}, opens=False)

    def test_page_that_never_appears_stops(self):
        clock = iter(range(0, 1000, 5))
        with patch.object(windows.time, "monotonic", side_effect=lambda: next(clock)):
            with self.assertRaisesRegex(RuntimeError, "could not find its new tab"):
                self.open_tab({}, {}, {}, {}, {}, {}, {})

    def test_renamed_page_is_the_same_target_but_another_control_is_not(self):
        desktop = self.desktop()
        del desktop.identity
        names = iter(["Home / X", "(1) Home / X"])
        with patch.object(windows, "keyboard_target", return_value=(801, 5)), patch.object(windows, "pid", return_value=77), \
                patch.object(windows, "title", side_effect=lambda _: next(names)):
            self.assertEqual(desktop.identity(), desktop.identity())
        desktop.identity = Mock(return_value="same")
        for focus, refused in (((9,), False), ((10,), True)):
            with patch.object(windows, "focused_control", return_value=focus):
                desktop.verify_action({"kind": "click"})
                if refused:
                    with self.assertRaises(windows.Unsent):
                        desktop.verify_action({"kind": "type", "text": "x"})
                else:
                    desktop.verify_action({"kind": "type", "text": "x"})

    def test_moving_pictures_matter_only_without_a_known_target(self):
        desktop = self.desktop()
        self.assertTrue(desktop.steady({"kind": "done"}) and desktop.steady({"kind": "type"}))
        self.assertFalse(desktop.steady({"kind": "click"}))
        desktop.focused = None
        self.assertFalse(desktop.steady({"kind": "type"}))
        desktop.bound = None
        self.assertFalse(desktop.steady({"kind": "done"}))

    def test_stale_focus_or_changed_tab(self):
        desktop = windows.Desktop.__new__(windows.Desktop)
        desktop.bound = self.window[0]
        desktop.tab = (1, 2)
        desktop.foreground = Mock(return_value=802)
        with self.assertRaisesRegex(RuntimeError, "lost focus"):
            desktop.verify_window()
        desktop.foreground.return_value = 801
        with patch.object(windows, "pid", return_value=77), patch.object(windows, "selected_tab", return_value=(1, 3)):
            with self.assertRaisesRegex(RuntimeError, "tab changed"):
                desktop.verify_window()

    def test_gui_no_clipboard_or_shell_shortcuts(self):
        for keys in (["Control", "v"], ["Shift", "Insert"], ["Control", "Shift", "i"], ["Alt", "Tab"]):
            self.assertFalse(apps.allowed({"kind": "key", "keys": keys}))
        self.assertFalse(apps.allowed({"kind": "type", "text": "javascript:alert()"}))

    def test_blank_document_exact_text_recheck(self):
        desktop = self.desktop(typed=False, expected_text="Sample")
        patch.object(windows, "focused_control", return_value=desktop.focused).start()
        desktop.document_text = Mock(return_value="")
        action = {"kind": "type", "text": "Sample"}
        desktop.verify_action(action)
        with self.assertRaisesRegex(RuntimeError, "Could not verify"):
            desktop.verify_action({"kind": "done"})
        desktop.document_text.return_value = "Sample"
        self.assertIn("Verified the exact", desktop.confirm_input(action))
        desktop.verify_action({"kind": "done"})
        with self.assertRaisesRegex(RuntimeError, "once"):
            desktop.verify_action(action)
        desktop.document_text.return_value = "SampleSample"
        with self.assertRaisesRegex(RuntimeError, "could not verify"):
            desktop.confirm_input(action)
        with self.assertRaisesRegex(RuntimeError, "Could not verify"):
            desktop.verify_action({"kind": "done"})

    def drag(self, over, sent):
        """Drag from x 10 to x 90, where the window under the pointer is `over(x)`. Fills in the sent messages."""
        desktop = self.desktop(view=(0, 0, 100, 100), bounds=(0, 0, 100, 100), point=(10, 10), bound=None, chat=False,
                               cursor=1, hotspot=(0, 0), check=Mock(), focus_app=Mock(), ripple=Mock(), wait=Mock())
        with patch.object(windows, "user") as user, patch.object(windows, "pid", return_value=77), \
                patch.object(windows, "protected", side_effect=lambda hwnd: hwnd == 666), \
                patch.object(windows, "require"), patch.object(windows.time, "sleep"), \
                patch.object(windows.w, "RECT", return_value=Mock(right=100, bottom=100)), \
                patch.object(windows.c, "byref", side_effect=lambda value: value):
            user.WindowFromPoint.side_effect = lambda point: over(point.x)
            user.GetAncestor.side_effect = lambda child, _: child
            user.GetForegroundWindow.return_value = 5
            user.PostMessageW.side_effect = lambda _, message, *rest: sent.append(message)
            desktop.perform({"kind": "drag", "x": .1, "y": .1, "toX": .9, "toY": .1})

    def test_a_drag_across_skydocked_never_presses_the_button(self):
        sent = []
        with self.assertRaises(windows.Unsent):
            self.drag(lambda x: 666 if 40 < x < 60 else 5, sent)
        self.assertNotIn(0x201, sent)

    def test_skydocked_in_the_way_after_the_press_is_not_reported_as_unsent(self):
        sent = []
        with self.assertRaises(windows.Paused):
            self.drag(lambda x: 666 if 0x201 in sent and x > 40 else 5, sent)
        self.assertEqual(sent[-1], 0x202, "The button comes up")

    def test_failure_after_initialization_removes_controls(self):
        import io
        with patch.object(windows, "Desktop") as factory, patch.object(windows, "user"), patch.object(
                sys, "stdin", io.StringIO('{"chat": true, "draft": "Open Helium", "direct_desktop": true}')):
            factory.return_value.prepare.side_effect = RuntimeError("unavailable")
            with self.assertRaisesRegex(RuntimeError, "unavailable"):
                windows.main()
            factory.return_value.close.assert_called_once()
            factory.return_value.capture.assert_not_called()
