"""Failures during display setup must not require a working display to test."""

import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import test_wayland_harness as wl
import test_x11_support as x11


def child():
    proc = mock.Mock()
    proc.poll.return_value = None
    proc.wait.side_effect = [subprocess.TimeoutExpired("display", 5), -9]
    return proc


class DisplayCleanupTests(unittest.TestCase):
    def assert_reaped(self, proc):
        proc.terminate.assert_called_once()
        proc.kill.assert_called_once()
        self.assertEqual(proc.wait.call_count, 2)

    def test_reaps_stalled_xvfb_before_retry_and_unwinds_openbox_timeout(self):
        stalled, display, wm = child(), child(), child()
        with tempfile.TemporaryDirectory() as root, mock.patch.dict("os.environ", TMPDIR=root), \
                mock.patch("time.sleep"), mock.patch.object(Path, "exists", autospec=True) as exists, \
                mock.patch("subprocess.Popen", side_effect=[stalled, display, wm]) as spawn, \
                mock.patch.object(x11.Server, "_wait", side_effect=TimeoutError):
            exists.side_effect = lambda path: spawn.call_count == 2 and path.name == "X91"
            with self.assertRaises(TimeoutError):
                x11.Server()
            self.assert_reaped(stalled)
            self.assert_reaped(display)
            self.assert_reaped(wm)
            self.assertEqual(list(Path(root).iterdir()), [])

    def test_sway_timeout_reaps_child_and_removes_directory(self):
        proc = child()
        with tempfile.TemporaryDirectory() as root, mock.patch.object(tempfile, "tempdir", root), \
                mock.patch("subprocess.Popen", return_value=proc) as spawn, \
                mock.patch("time.monotonic", side_effect=[0, 11]):
            with self.assertRaisesRegex(RuntimeError, "sway did not start"):
                wl.Sway("sway", None)
            self.assertTrue(spawn.call_args.kwargs["stdout"].closed)
            self.assert_reaped(proc)
            self.assertEqual(list(Path(root).iterdir()), [])

    def test_second_probe_failure_closes_first_probe_and_compositor(self):
        sway, first = mock.Mock(), mock.Mock()
        with mock.patch.object(wl, "_SHARED", {}), mock.patch.object(wl, "find_sway", return_value=("sway", None)), \
                mock.patch.object(wl, "Sway", return_value=sway), mock.patch.object(wl, "xkb"), \
                mock.patch.object(wl, "Probe", side_effect=[first, RuntimeError("probe failed")]):
            with self.assertRaisesRegex(RuntimeError, "probe failed"):
                wl._shared()
            first.close.assert_called_once()
            sway.stop.assert_called_once()
            self.assertEqual(wl._SHARED, {})
