"""Compositor-free tests: key resolution, the synthetic keymap, and layout hit-testing."""

from __future__ import annotations

import ctypes
import os
import unittest
from unittest import mock

from test_wayland_harness import sym_name, xkb

from computer_use import wl_portal
from computer_use.wl_capture import Layout, Output
from computer_use.wl_keys import Keymap, char_key, resolve_key
from computer_use.wl_wire import Connection, Proxy, WaylandDisconnected, WaylandError, WaylandUnsupported


class WireWriteTests(unittest.TestCase):
    def setUp(self):
        self.conn = Connection.__new__(Connection)
        self.conn.closed = False
        self.conn.sock = mock.Mock()

    def test_unwritable_socket_disconnects_at_the_roundtrip_deadline(self):
        self.conn.display = Proxy(self.conn, 1, "wl_display", 1)
        self.conn.objects = {}
        self.conn.next_id = 2
        self.conn.sock.sendmsg.side_effect = [BlockingIOError(), AssertionError("retried after timeout")]
        with mock.patch("select.select", return_value=([], [], [])) as wait:
            with self.assertRaises(WaylandDisconnected):
                self.conn.roundtrip(0.1)
        self.assertLessEqual(wait.call_args.args[-1], 0.1)
        self.conn.sock.close.assert_called_once()
        self.assertTrue(self.conn.closed)

    def test_readiness_without_progress_cannot_extend_the_deadline(self):
        self.conn.sock.sendmsg.side_effect = [BlockingIOError(), AssertionError("deadline expired")]
        with mock.patch("time.monotonic", return_value=0) as clock, mock.patch("select.select") as wait:
            def delayed_readiness(read, write, errors, timeout):
                clock.return_value += timeout
                return [], write, []

            wait.side_effect = delayed_readiness
            with self.assertRaises(WaylandDisconnected):
                self.conn._write(b"data", [])
        self.assertTrue(self.conn.closed)

    def test_zero_byte_send_disconnects(self):
        self.conn.sock.sendmsg.side_effect = [0, AssertionError("retried zero byte send")]
        with self.assertRaises(WaylandDisconnected):
            self.conn._write(b"data", [])
        self.assertTrue(self.conn.closed)

    def test_partial_write_retries_only_unsent_bytes_and_sends_the_fd_once(self):
        self.conn.sock.sendmsg.side_effect = [2, BlockingIOError(), 2]
        with mock.patch("select.select", return_value=([], [self.conn.sock], [])) as wait:
            self.conn._write(b"data", [42])
        wait.assert_called_once()
        calls = self.conn.sock.sendmsg.call_args_list
        self.assertEqual([bytes(call.args[0][0]) for call in calls], [b"data", b"ta", b"ta"])
        self.assertEqual([bool(call.args[1]) for call in calls], [True, False, False])
        self.assertFalse(self.conn.closed)


class ResolveKeyTests(unittest.TestCase):
    def test_modifier_aliases_carry_a_modifier_mask(self):
        for token in ("Control", "ctrl", "CONTROL", "Control_L"):
            key = resolve_key(token)
            self.assertEqual(key.name, "Control_L")
            self.assertTrue(key.mask)
        self.assertNotEqual(resolve_key("Shift").mask, resolve_key("Alt").mask)

    def test_plain_keys_have_no_mask(self):
        for token in ("a", "Return", "Escape", "F5", "Left"):
            self.assertEqual(resolve_key(token).mask, 0)

    def test_aliases_land_on_the_same_key(self):
        self.assertEqual(resolve_key("Enter").sym, resolve_key("Return").sym)
        self.assertEqual(resolve_key("esc").sym, resolve_key("Escape").sym)
        self.assertEqual(resolve_key("Page_Down").sym, resolve_key("Next").sym)

    def test_any_xkb_keysym_name_is_accepted(self):
        self.assertEqual(resolve_key("XF86AudioPlay").name, "XF86AudioPlay")

    def test_lock_keys_are_refused_rather_than_silently_ignored(self):
        for token in ("Caps_Lock", "Num_Lock", "Scroll_Lock"):
            with self.assertRaises(WaylandUnsupported):
                resolve_key(token)

    def test_unknown_and_empty_names_are_errors(self):
        for token in ("NotAKeyName", "", None, 5):
            with self.assertRaises(WaylandError):
                resolve_key(token)

    def test_control_characters_cannot_be_typed(self):
        for ch in ("\x00", "\x1b", "\x7f"):
            with self.assertRaises(WaylandError):
                char_key(ch)
        self.assertEqual(char_key("\n").name, "Return")
        self.assertEqual(char_key("\t").name, "Tab")


class KeymapTests(unittest.TestCase):
    def compile(self, km: Keymap):
        lib = xkb()
        text = km.render()
        ctx = lib.xkb_context_new(0)
        keymap = lib.xkb_keymap_new_from_string(ctx, text.rstrip(b"\0"), 1, 0)
        self.assertTrue(keymap, "libxkbcommon rejected the generated keymap:\n" + text.decode(errors="replace"))
        state = lib.xkb_state_new(keymap)
        return lib, state

    def sym_at(self, lib, state, km, key) -> str:
        return sym_name(lib.xkb_state_key_get_one_sym(state, km.code(key) + 8))

    def test_every_key_round_trips_through_libxkbcommon(self):
        keys = [resolve_key(t) for t in ("a", "Return", "Control", "F12", "XF86AudioPlay", "Left")]
        keys += [char_key(c) for c in "Z9 é€日😀-=[]"]
        km = Keymap()
        km.ensure(keys)
        lib, state = self.compile(km)
        for key in keys:
            got = lib.xkb_state_key_get_one_sym(state, km.code(key) + 8)
            self.assertEqual(got, key.sym, f"{key.name}: {sym_name(got)} != {sym_name(key.sym)}")

    def test_codes_are_unique_and_stable(self):
        km = Keymap()
        keys = [char_key(c) for c in "abcdefghij日本語"]
        km.ensure(keys)
        codes = [km.code(k) for k in keys]
        self.assertEqual(len(set(codes)), len(codes))
        km.ensure([char_key("a"), char_key("😀")])
        self.assertEqual([km.code(k) for k in keys], codes)

    def test_ensure_reports_whether_the_keymap_changed(self):
        km = Keymap()
        self.assertTrue(km.ensure([char_key("a")]))
        self.assertFalse(km.ensure([char_key("a")]))

    def test_pool_exhaustion_still_yields_a_valid_keymap(self):
        km = Keymap()
        for start in range(0x4E00, 0x4E00 + 1200, 100):
            keys = [char_key(chr(c)) for c in range(start, start + 100)]
            km.ensure(keys)
            lib, state = self.compile(km)
            for key in keys:
                self.assertEqual(lib.xkb_state_key_get_one_sym(state, km.code(key) + 8), key.sym)


class LayoutTests(unittest.TestCase):
    def layout(self) -> Layout:
        outs = (Output(None, None, "A", 0, 0, 1280, 720), Output(None, None, "B", 1280, 0, 800, 600))
        return Layout(outs, 0, 0, 2080, 720)

    def test_corners_map_inside_the_desktop(self):
        lay = self.layout()
        self.assertEqual(lay.locate(0.0, 0.0), (0, 0))
        self.assertEqual(lay.locate(0.0, 1.0), (0, 719))
        self.assertEqual(lay.locate(1.0, 0.0), (2079, 0))

    def test_monitor_boundary(self):
        lay = self.layout()
        self.assertEqual(lay.locate(1279 / 2080, 0.1)[0], 1279)
        self.assertEqual(lay.locate(1280 / 2080, 0.1)[0], 1280)

    def test_a_point_between_monitors_is_refused(self):
        with self.assertRaises(WaylandError) as cm:
            self.layout().locate(1.0, 1.0)
        self.assertIn("gap", str(cm.exception))

    def test_negative_origin_layouts(self):
        outs = (Output(None, None, "L", -1920, 0, 1920, 1080), Output(None, None, "R", 0, 0, 1920, 1080))
        lay = Layout(outs, -1920, 0, 3840, 1080)
        self.assertEqual(lay.locate(0.0, 0.0), (-1920, 0))
        self.assertEqual(lay.locate(0.5, 0.5), (0, 540))


class PortalProbeTests(unittest.TestCase):
    def test_an_unreachable_bus_is_reported_not_raised(self):
        with mock.patch.dict(os.environ, {"DBUS_SESSION_BUS_ADDRESS": "unix:path=/nonexistent/bus"}):
            report = wl_portal.probe(timeout_ms=500)
        self.assertFalse(report.reachable)
        self.assertFalse(report.offers("screencast"))
        self.assertTrue(report.notes)


if __name__ == "__main__":
    unittest.main()
