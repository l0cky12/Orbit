"""The parts of the portal backend that need no desktop. desktop.sh runs the whole thing."""

import sys
from pathlib import Path
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from computer_use.portal import MutterIdle  # noqa: E402


class MutterIdleTests(unittest.TestCase):
    def setUp(self):
        self.now, self.touched, self.seen = 100.0, 90.0, []
        clock = mock.patch("computer_use.portal.time.monotonic", lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        session = mock.Mock()
        session.call.side_effect = lambda *_, **__: [round((self.now - self.touched) * 1000)]
        self.idle = MutterIdle(session, 100, self.seen.append)

    def test_notices_a_tap_that_was_over_before_the_next_look(self):
        self.assertTrue(self.idle.idle)
        self.now, self.touched = 100.4, 100.1
        self.assertTrue(self.idle.idle)
        self.assertEqual([round(at, 2) for at in self.seen], [100.1])

    def test_rounding_is_not_a_tap(self):
        for step in range(50):
            self.now = 100.0 + step * 0.0173
            self.idle.idle
        self.assertEqual(self.seen, [])


if __name__ == "__main__":
    unittest.main()
