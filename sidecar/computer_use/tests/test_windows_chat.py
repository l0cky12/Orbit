"""No capture, real window enumeration, activation or OS input in these tests."""
import sys
import unittest
from unittest.mock import Mock, patch

if sys.platform == "win32":
    from computer_use import windows_apps as apps, windows


@unittest.skipUnless(sys.platform == "win32", "Windows controller")
class WindowsChat(unittest.TestCase):
    def setUp(self):
        self.path = apps.candidates("Helium")[0]
        self.window = ((801, 77), "Disposable")
        self.check = Mock()
        self.wait = Mock()
        self.image = patch.object(apps, "image_path", return_value=self.path)
        self.image.start()
        self.addCleanup(self.image.stop)
        self.open = patch.object(apps.os, "startfile").start()
        self.addCleanup(patch.stopall)

    def resolve(self, windows, goal="Open Helium"):
        return apps.resolve("Helium", windows, self.check, self.wait, goal)

    def test_existing_window_is_not_launched(self):
        self.assertEqual(self.resolve(lambda: [self.window]), self.window[0])
        self.open.assert_not_called()
        self.assertFalse(apps.matches("Chrome", self.path))

    def test_closed_application_opens_fixed_exe_once(self):
        with patch.object(apps, "candidates", return_value=[self.path]), patch.object(apps.Path, "is_file", return_value=True):
            self.assertEqual(self.resolve(Mock(side_effect=[[], [], [self.window]])), self.window[0])
        self.open.assert_called_once_with(self.path)
        self.check.assert_called()

    def test_missing_app_and_gui_only_no_launch(self):
        with patch.object(apps.Path, "is_file", return_value=False), self.assertRaisesRegex(RuntimeError, "installed"):
            self.resolve(lambda: [])
        with self.assertRaisesRegex(RuntimeError, "visible controls"):
            self.resolve(lambda: [], "Open Helium using GUI only")
        self.open.assert_not_called()

    def test_multiple_windows_ask_without_input(self):
        with self.assertRaisesRegex(RuntimeError, "Which Helium window"):
            self.resolve(lambda: [self.window, ((802, 77), "Other")])
        self.open.assert_not_called()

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
        desktop = windows.Desktop.__new__(windows.Desktop)
        desktop.chat = True
        desktop.bound = self.window[0]
        desktop.verify_window = Mock()
        desktop.identity = Mock(return_value="same")
        desktop.observed = "same"
        desktop.typed = False
        desktop.expected_text = "Sample"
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

    def test_failure_after_initialization_removes_controls(self):
        import io
        with patch.object(windows, "Desktop") as factory, patch.object(windows, "user"), patch.object(
                sys, "stdin", io.StringIO('{"chat": true, "draft": "Open Helium", "direct_desktop": true}')):
            factory.return_value.prepare.side_effect = RuntimeError("unavailable")
            with self.assertRaisesRegex(RuntimeError, "unavailable"):
                windows.main()
            factory.return_value.close.assert_called_once()
            factory.return_value.capture.assert_not_called()
