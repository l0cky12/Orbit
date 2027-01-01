"""Tests for x11.py against a real Xvfb + Openbox and disposable apps.

Every assertion about "what the application received" reads the app's own log (the probe app,
xmessage's exit status, GTK's entry text) or a fresh X connection, never x11.py's own state.
"""

from __future__ import annotations

import os
import shutil
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_x11_support as S  # noqa: E402  (also puts the deps and x11.py on sys.path)

import x11  # noqa: E402
from x11 import X11, X11Error, X11Interrupted  # noqa: E402

pytestmark = pytest.mark.skipif(not S.tools_available(), reason="needs Xvfb, openbox and xdotool")

W, H = 1280, 800
PURPLE = (138, 66, 255)
INPUT_EVENTS = ("press", "release", "motion", "key")


# --------------------------------------------------------------------------- fixtures


@pytest.fixture(scope="module")
def server():
    with S.Server() as srv:
        yield srv


@pytest.fixture
def stage(server):
    """The shared server with no apps left over and the pointer parked at the centre."""
    server.run("xdotool", "mousemove", "640", "400", "keyup", "Control_L", "Alt_L", "Shift_L")
    yield server
    for p in server.apps:
        if p.poll() is None:
            p.terminate()
    for p in server.apps:
        try:
            p.wait(timeout=5)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
    server.apps.clear()
    time.sleep(0.1)


def desk(server, **kw) -> X11:
    return X11(None, display=server.display, **kw)


def scoped(server, window, **kw) -> X11:
    return X11(window, display=server.display, **kw)


def norm(px: float, py: float, w: int = W, h: int = H) -> dict:
    return {"x": px / w, "y": py / h}


def rgb(img, xy):
    return img.getpixel(xy)


def later(seconds: float, fn) -> threading.Timer:
    t = threading.Timer(seconds, fn)
    t.start()
    return t


def input_log(probe, kinds=INPUT_EVENTS):
    return probe.events(kinds)


def keysyms(probe, down=True) -> list[int]:
    return [e["keysym"] for e in probe.events(("key",)) if e["down"] is down]


# --------------------------------------------------------------------------- action validation


@pytest.mark.parametrize(
    "action",
    [
        None,
        "click",
        {},
        {"kind": "teleport", "x": 0.5, "y": 0.5},
        {"kind": "click", "x": 0.5},
        {"kind": "click", "x": 0.5, "y": 0.5, "extra": 1},
        {"kind": "click", "x": -0.1, "y": 0.5},
        {"kind": "click", "x": 1.01, "y": 0.5},
        {"kind": "click", "x": float("nan"), "y": 0.5},
        {"kind": "click", "x": float("inf"), "y": 0.5},
        {"kind": "click", "x": True, "y": 0.5},
        {"kind": "click", "x": "0.5", "y": 0.5},
        {"kind": "drag", "x": 0.1, "y": 0.1, "toX": 2, "toY": 0.1},
        {"kind": "drag", "x": 0.1, "y": 0.1},
        {"kind": "scroll", "x": 0.5, "y": 0.5, "dy": 0},
        {"kind": "scroll", "x": 0.5, "y": 0.5, "dy": 1.5},
        {"kind": "scroll", "x": 0.5, "y": 0.5, "dy": 10_000},
        {"kind": "scroll", "x": 0.5, "y": 0.5, "dy": True},
        {"kind": "type", "text": ""},
        {"kind": "type", "text": 5},
        {"kind": "type", "text": "a" * 2001},
        {"kind": "type", "text": "bell\x07"},
        {"kind": "key", "keys": []},
        {"kind": "key", "keys": "Return"},
        {"kind": "key", "keys": ["NoSuchKeysymAtAll"]},
        {"kind": "key", "keys": [""]},
        {"kind": "key", "keys": [None]},
        {"kind": "key", "keys": ["a"] * 9},
        {"kind": "key", "keys": ["Control_L", "Alt_L", "Escape"]},
        {"kind": "key", "keys": ["Control", "Alt", "Escape"]},
    ],
)
def test_bad_actions_are_rejected_before_any_input(stage, action):
    probe = stage.probe()
    with desk(stage) as x:
        with pytest.raises(X11Error):
            x.perform(action)
        assert x.interrupted() is None
    time.sleep(0.2)
    assert input_log(probe) == []
    assert S.pointer_state(stage)["keys"] == []


def test_key_aliases_resolve():
    assert x11.canonical_key("Control") == "Control_L"
    assert x11.canonical_key("Alt") == "Alt_L"
    assert x11.canonical_key("Shift") == "Shift_L"
    assert x11.canonical_key("Super") == "Super_L"
    assert x11.canonical_key("Return") == "Return"
    assert x11.canonical_key("a") == "a"
    assert x11.canonical_key("F5") == "F5"


# --------------------------------------------------------------------------- connection failures


def test_no_display_fails_cleanly(monkeypatch):
    monkeypatch.delenv("DISPLAY", raising=False)
    with pytest.raises(X11Error):
        X11(None)
    with pytest.raises(X11Error):
        x11.windows()
    with pytest.raises(X11Error):
        X11(None, display=":9999")
    with pytest.raises(X11Error):
        x11.windows(":9999")


def test_default_display_comes_from_environment(stage, monkeypatch):
    monkeypatch.setenv("DISPLAY", stage.display)
    probe = stage.probe()
    assert any(w["id"] == probe.wid for w in x11.windows())
    with X11(None) as x:
        assert x.capture().size == (W, H)


def test_use_after_close_and_double_close(stage):
    x = desk(stage)
    x.close()
    x.close()
    with pytest.raises(X11Error):
        x.capture()
    with pytest.raises(X11Error):
        x.perform({"kind": "move", "x": 0.5, "y": 0.5})
    assert x.interrupted() in (None, "stop")
    x.reset()


# --------------------------------------------------------------------------- windows()


def test_desktop_switches_only_to_eligible_apps(stage):
    editor = stage.probe("Editor")
    stage.probe("Calculator", x=600)
    stage.probe("Skydocked approval")
    with desk(stage) as desktop:
        desktop.capture()
        apps = {title: identity for identity, title in desktop.apps()}
        assert "Skydocked approval" not in apps
        desktop.focus_app(apps["Editor"])
        assert int(stage.run("xdotool", "getactivewindow").stdout) == editor.id
        stage.run("xdotool", "windowminimize", str(editor.id))
        time.sleep(.3)
        with pytest.raises(X11Error):
            desktop.focus_app(apps["Editor"])
    with scoped(stage, apps["Calculator"][0]) as window:
        assert window.apps() == []
        with pytest.raises(X11Error):
            window.focus_app(apps["Calculator"])


def test_windows_lists_only_visible_app_windows(stage):
    probe = stage.probe("My Editor")
    listing = x11.windows(stage.display)
    assert {"id": probe.wid, "title": "My Editor"} in listing
    for w in listing:
        assert set(w) == {"id", "title"} and isinstance(w["id"], str) and isinstance(w["title"], str)
        int(w["id"], 16)
    stage.run("xdotool", "windowminimize", str(probe.id))
    time.sleep(0.4)
    assert all(w["id"] != probe.wid for w in x11.windows(stage.display))


# --------------------------------------------------------------------------- desktop capture


def test_desktop_capture_is_the_whole_root(stage):
    probe = stage.probe()
    with desk(stage) as x:
        img = x.capture()
        assert img.mode == "RGB" and img.size == (W, H)
        gx, gy, gw, gh = probe.mapped_geometry()
        assert rgb(img, (gx + 5, gy + 5)) == S.RED
        assert rgb(img, (gx + gw - 5, gy + 5)) == S.GREEN
        assert rgb(img, (gx + 5, gy + gh - 5)) == S.BLUE
        assert rgb(img, (gx + gw - 5, gy + gh - 5)) == S.YELLOW


def test_desktop_outline_preserves_focus_and_pointer_input(stage):
    p = stage.probe()
    p.focus()
    gx, gy, _, _ = p.mapped_geometry()
    points = [(0, H // 2), (W - 1, H // 2), (W // 2, 0), (W // 2, H - 1)]
    with desk(stage) as x:
        x.perform({"kind": "move", **norm(1, H // 2)})
        child = x.root.query_pointer().child
        before = x.capture()
        focus = x.d.get_input_focus().focus
        x.show_desktop_border()
        frame = x.capture()
        assert all(rgb(frame, point) == PURPLE for point in points)
        assert x.d.get_input_focus().focus == focus
        assert x.root.query_pointer().child == child
        x.perform({"kind": "click", **norm(gx + 50, gy + 40)})
        assert p.wait_for(("press",))[0]["x"] == 50
    with desk(stage) as observer:
        after = observer.capture()
        assert all(rgb(after, point) == rgb(before, point) for point in points)


def test_outline_passes_edge_clicks_and_follows_resize():
    with S.Server(wm=False) as server:
        probe = server.probe(x=0, y=100)
        with desk(server) as x:
            x.show_desktop_border()
            before = x.capture()
            x.perform({"kind": "click", **norm(1, 150)})
            assert probe.wait_for(("press",))[0]["x"] == 1
            server.run("xrandr", "--output", "screen", "--off", "--fb", "1024x768", check=True)
            after = x.capture()
            assert before.size == (W, H) and after.size == (1024, 768)
            assert rgb(after, (1023, 400)) == rgb(after, (500, 767)) == PURPLE


@pytest.mark.skipif(not shutil.which("xcompmgr"), reason="needs an X11 compositor")
def test_outline_fades_out_over_live_content():
    with S.Server(wm=False) as server:
        compositor = server.spawn("xcompmgr", "-n")
        with desk(server) as x:
            S.Server._wait(lambda: x.d.get_selection_owner(x.atoms("_NET_WM_CM_S0")))
            server.probe(x=0, y=100)
            x.show_desktop_border()
            S.Server._wait(lambda: rgb(x.capture(), (0, 140)) == PURPLE)
            frame = x.capture()
            blue = [rgb(frame, (i, 140))[2] for i in range(4, 129)]
            assert all(a >= b for a, b in zip(blue, blue[1:]))
            assert blue[0] > 100 and 10 < blue[44] < 60
            assert rgb(frame, (128, 140)) == S.RED
            x.fade(0.5)
            S.Server._wait(lambda: 100 < rgb(x.capture(), (0, 140))[2] < 155)
            x.fade(1)
            compositor.terminate()
            compositor.wait(timeout=3)
            S.Server._wait(lambda: rgb(x.capture(), (0, 140)) == PURPLE)
            assert rgb(x.capture(), (12, 140)) == S.RED
            x.fade(0)
            S.Server._wait(lambda: rgb(x.capture(), (0, 140)) == S.RED)


def test_chosen_color_reaches_the_outline_and_pointer(stage):
    with desk(stage) as x:
        x.color = "#ff3b30"
        x.show_desktop_border()
        assert rgb(x.capture(), (0, H // 2)) == (255, 59, 48)
        x.perform({"kind": "move", **norm(500, 300)})
        x._pointer.d.xfixes_query_version()
        assert 0xFFFF3B30 in x._pointer.d.xfixes_get_cursor_image(x._pointer.root).cursor_image


def test_hands_free_ignores_mouse_motion_but_not_clicks_or_keys(stage):
    probe = stage.probe()
    probe.focus()
    with desk(stage) as x:
        x.ignore_motion = True
        stage.run("xdotool", "mousemove", "300", "300", "mousemove", "340", "360", check=True)
        time.sleep(0.3)
        assert x.interrupted() is None
        for event in (("click", "1"), ("click", "4"), ("key", "a")):
            stage.run("xdotool", *event, check=True)
            S.Server._wait(lambda: x.interrupted() == "pause")
            time.sleep(0.1)
            x.reset()
            assert x.interrupted() is None
        for down, up in ((("mousedown", "1"), ("mouseup", "1")), (("keydown", "Control_L"), ("keyup", "Control_L"))):
            stage.run("xdotool", *down, check=True)
            S.Server._wait(lambda: x.interrupted() == "pause")
            x.reset()
            assert x.interrupted() == "pause", f"{down} is still held"
            x.reset()
            stage.run("xdotool", *up, check=True)
            S.Server._wait(lambda: x.interrupted() == "pause")  # A drop can change the screen.
            time.sleep(0.1)
            x.reset()
            assert x.interrupted() is None


def test_desktop_capture_covers_every_monitor():
    with S.Server("2560x800x24") as srv:
        r = srv.run("xrandr", "--setmonitor", "left", "1280/338x800/211+0+0", "screen")
        r2 = srv.run("xrandr", "--setmonitor", "right", "1280/338x800/211+1280+0", "none")
        mons = srv.run("xrandr", "--listmonitors").stdout
        assert "left" in mons and "right" in mons, (r.stderr, r2.stderr, mons)
        far = srv.probe("second monitor", 1700, 100, 400, 300)
        far.focus()
        with desk(srv) as x:
            img = x.capture()
            assert img.size == (2560, 800)
            gx, gy, gw, gh = far.mapped_geometry()
            assert gx > 1280
            assert rgb(img, (gx + 5, gy + 5)) == S.RED
            assert rgb(img, (gx + gw - 5, gy + gh - 5)) == S.YELLOW
            x.perform({"kind": "click", **norm(gx + 50, gy + 40, 2560, 800)})
        press = far.wait_for(("press",))[0]
        assert (press["x"], press["y"]) == (50, 40)


# --------------------------------------------------------------------------- desktop input


def test_desktop_pointer_actions_reach_the_app(stage):
    p = stage.probe()
    p.focus()
    gx, gy, gw, gh = p.mapped_geometry()
    with desk(stage) as x:
        x.perform({"kind": "click", **norm(gx + 50, gy + 40)})
        press, release = p.wait_for(("press", "release"), 2)
        assert (press["b"], press["x"], press["y"], press["sent"]) == (1, 50, 40, False)
        assert (release["b"], release["x"], release["y"]) == (1, 50, 40)
        state = S.pointer_state(stage)
        assert (state["x"], state["y"]) == (640, 400)
        x._pointer.d.xfixes_query_version()
        sprite = x._pointer.d.xfixes_get_cursor_image(x._pointer.root)
        assert (sprite.x, sprite.y) == (gx + 50, gy + 40)
        assert 0xFF8A42FF in sprite.cursor_image
        x.d.xfixes_query_version()
        assert 0xFF8A42FF not in x.d.xfixes_get_cursor_image(x.root).cursor_image

        p.clear()
        x.perform({"kind": "rightClick", **norm(gx + 60, gy + 70)})
        press = p.wait_for(("press",))[0]
        assert (press["b"], press["x"], press["y"]) == (3, 60, 70)

        p.clear()
        x.perform({"kind": "doubleClick", **norm(gx + 80, gy + 90)})
        presses = p.wait_for(("press",), 2)
        assert [e["b"] for e in presses] == [1, 1]
        assert 0.03 < presses[1]["time"] - presses[0]["time"] < 0.6

        p.clear()
        x.perform({"kind": "scroll", **norm(gx + 100, gy + 100), "dy": 3})
        x.perform({"kind": "scroll", **norm(gx + 100, gy + 100), "dy": -2})
        buttons = [e["b"] for e in p.wait_for(("press",), 5)]
        assert buttons == [5, 5, 5, 4, 4]

        p.clear()
        x.perform({"kind": "drag", **norm(gx + 20, gy + 20), "toX": (gx + 300) / W, "toY": (gy + 200) / H})
        press, release = p.wait_for(("press", "release"), 2)
        assert (press["x"], press["y"]) == (20, 20)
        assert (release["x"], release["y"]) == (300, 200)
        moves = [e for e in p.events(("motion",)) if e["state"] & 0x100]  # Button1 held
        assert len(moves) >= 8
        assert x.interrupted() is None
    state = S.pointer_state(stage)
    assert state["mask"] & 0x1F00 == 0 and state["keys"] == []


def test_desktop_pointer_moves_smoothly_and_visibly(stage):
    p = stage.probe()
    gx, gy, gw, gh = p.mapped_geometry()
    with desk(stage) as x:
        x.perform({"kind": "move", **norm(gx + 5, gy + 5)})
        p.clear()
        start = time.monotonic()
        x.perform({"kind": "move", **norm(gx + gw - 10, gy + gh - 10)})
        took = time.monotonic() - start
    moves = p.events(("motion",))
    assert len(moves) >= 15, len(moves)
    assert 0.1 < took < 1.5
    xs = [e["rx"] for e in moves]
    assert xs == sorted(xs) and xs[-1] == gx + gw - 10
    times = [e["time"] for e in moves]
    assert times[-1] - times[0] > 0.08  # spread over time, not one jump
    steps = [b - a for a, b in zip(xs, xs[1:])]
    assert max(steps) < (gw - 15) / 2  # no single teleport covers half the distance
    assert S.pointer_state(stage)["x"] == 640


def test_pointer_loss_never_redirects_input_to_user(stage):
    before = S.pointer_state(stage)
    with desk(stage) as x:
        x.perform({"kind": "move", **norm(640, 400)})
        x._pointer.owner.stdin.close()
        x._pointer.owner.wait(timeout=3)
        with pytest.raises(RuntimeError, match="lost its separate pointer"):
            x.perform({"kind": "click", **norm(200, 300)})
    assert S.pointer_state(stage) == before


def test_pointer_removed_after_supervisor_is_killed(stage):
    with desk(stage) as observer:
        def devices():
            return {d.name for d in observer.d.xinput_query_device(x11.xinput.AllDevices).devices}

        before = devices()
        script = ("import sys, time; sys.path.insert(0, sys.argv[1]); from x11 import X11; "
                  "x = X11(); x.perform(dict(kind='move', x=.5, y=.5)); print('ready', flush=True); time.sleep(10)")
        child = stage.spawn(sys.executable, "-c", script, str(S.PARENT), stdout=subprocess.PIPE)
        assert child.stdout.readline() == b"ready\n"
        assert any(name.startswith("Skydocked-") for name in devices() - before)
        child.kill()
        child.wait(timeout=3)
        stage._wait(lambda: devices() == before, timeout=3)


def test_desktop_type_text_with_shift_symbols_and_unicode(stage):
    p = stage.probe()
    p.focus()
    before_map = _keymap(stage)
    with desk(stage) as x:
        x.perform({"kind": "type", "text": "Hi, Ü é!\n\tz"})
        assert x.interrupted() is None
    time.sleep(0.4)
    typed = [k for k in keysyms(p) if k not in (0xFFE1, 0xFFE2)]
    assert typed == [ord(c) for c in "Hi, "] + [0xDC, 0x20, 0xE9, ord("!"), 0xFF0D, 0xFF09, ord("z")]
    assert all(not e["sent"] for e in p.events(("key",)))
    assert len(keysyms(p, True)) == len(keysyms(p, False))
    assert _keymap(stage) == before_map  # the temporary keycode is back to unmapped
    assert S.pointer_state(stage)["keys"] == []


def test_pause_restores_temporary_mapping_before_resume(stage, monkeypatch):
    before = _keymap(stage)

    def pause(seconds):
        assert _keymap(stage) != before
        raise X11Interrupted("pause")

    with desk(stage) as x:
        monkeypatch.setattr(x, "_sleep", pause)
        with pytest.raises(X11Interrupted, match="pause"):
            x.perform({"kind": "type", "text": "€"})
        assert _keymap(stage) == before
        assert S.pointer_state(stage)["keys"] == []


def test_desktop_key_chords(stage):
    p = stage.probe()
    p.focus()
    with desk(stage) as x:
        x.perform({"kind": "key", "keys": ["Control_L", "a"]})
        x.perform({"kind": "key", "keys": ["Control", "Shift", "t"]})
        x.perform({"kind": "key", "keys": ["Return"]})
        x.perform({"kind": "key", "keys": ["F5"]})
        x.perform({"kind": "key", "keys": ["A"]})
        assert x.interrupted() is None
    time.sleep(0.3)
    downs = [(e["keysym"], e["state"]) for e in p.events(("key",)) if e["down"]]
    CTRL, SHIFT = 4, 1
    assert (ord("a"), CTRL) in downs
    assert (ord("T"), CTRL | SHIFT) in downs
    assert (0xFF0D, 0) in downs and (0xFFC2, 0) in downs
    assert (ord("A"), SHIFT) in downs  # an upper-case name adds the shift it needs
    assert S.pointer_state(stage)["keys"] == []


@pytest.mark.parametrize("keys", [["XF86_Switch_VT_1"], ["Control", "XF86_Switch_VT_2"], ["Terminate_Server"],
                                  ["XF86AudioMute"]])
def test_keys_that_act_on_the_server_or_console_are_refused_everywhere(stage, keys):
    p = stage.probe()
    with desk(stage) as x, pytest.raises(X11Error):
        x.perform({"kind": "key", "keys": keys})
    with scoped(stage, p.wid) as x:
        x.capture()
        with pytest.raises(X11Error):
            x.perform({"kind": "key", "keys": keys})
    assert S.pointer_state(stage)["keys"] == []


def test_desktop_super_key_is_allowed(stage):
    stage.probe()
    with desk(stage) as x:
        x.perform({"kind": "key", "keys": ["Super"]})
    assert S.pointer_state(stage)["keys"] == []


# --------------------------------------------------------------------------- window scope: capture


def overlap_pair(stage):
    """A probe and a decoy covering its yellow corner. Returns (probe, decoy, probe_local_point)."""
    p = stage.probe("target", 100, 100, 400, 300)
    decoy = stage.probe("decoy", 300, 250, 300, 200, cls="decoyapp")
    stage.run("xdotool", "windowraise", str(decoy.id))
    time.sleep(0.3)
    px, py, pw, ph = p.mapped_geometry()
    dx, dy, dw, dh = decoy.mapped_geometry()
    local = (dx + 60 - px, dy + 40 - py)  # inside the decoy's red quadrant, in the target's yellow
    assert 0 <= local[0] < pw and 0 <= local[1] < ph
    return p, decoy, local


def test_window_capture_is_isolated_from_windows_on_top(stage):
    p, decoy, (lx, ly) = overlap_pair(stage)
    gx, gy, gw, gh = p.mapped_geometry()
    with desk(stage) as whole:
        assert rgb(whole.capture(), (gx + lx, gy + ly)) == S.RED  # the decoy really is on top
    with scoped(stage, p.wid) as x:
        img = x.capture()
        assert img.mode == "RGB" and img.size == (gw, gh)
        assert rgb(img, (lx, ly)) == S.YELLOW  # the target's own pixels, not the decoy's
        assert rgb(img, (5, 5)) == S.RED
        assert rgb(img, (gw - 5, 5)) == S.GREEN
        assert rgb(img, (5, gh - 5)) == S.BLUE


def test_window_capture_ignores_what_is_beside_it(stage):
    p = stage.probe()
    with scoped(stage, p.wid) as x:
        assert x.capture().size == p.mapped_geometry()[2:]


def test_window_capture_while_partly_off_screen(stage):
    p = stage.probe()
    with scoped(stage, p.wid) as x:
        stage.run("xdotool", "windowmove", str(p.id), "-200", "100")
        time.sleep(0.4)
        img = x.capture()
        assert img.size == (400, 300)
        assert rgb(img, (5, 5)) == S.RED and rgb(img, (395, 295)) == S.YELLOW


def test_window_capture_fails_when_window_is_minimized_or_gone(stage):
    p = stage.probe()
    with scoped(stage, p.wid) as x:
        x.capture()
        stage.run("xdotool", "windowminimize", str(p.id))
        time.sleep(0.5)
        with pytest.raises(X11Error, match="not visible"):
            x.capture()
        with pytest.raises(X11Error):
            x.perform({"kind": "key", "keys": ["a"]})
        stage.run("xdotool", "windowmap", str(p.id))
        stage.run("xdotool", "windowactivate", str(p.id))
        time.sleep(0.5)
        assert x.capture().size == (400, 300)
        p.stop()
        time.sleep(0.5)
        with pytest.raises(X11Error):
            x.capture()


def test_without_xcomposite_capture_fails_closed_when_covered():
    with S.Server(composite=False) as srv:
        p, decoy, (lx, ly) = overlap_pair(srv)
        with scoped(srv, p.wid) as x:
            assert x._use_composite is False
            with pytest.raises(X11Error, match="covered"):
                x.capture()
        decoy.stop()
        time.sleep(0.4)
        with scoped(srv, p.wid) as x:
            img = x.capture()
            assert img.size == (400, 300) and rgb(img, (lx, ly)) == S.YELLOW
        srv.run("xdotool", "windowmove", str(p.id), "-200", "100")
        time.sleep(0.4)
        with scoped(srv, p.wid) as x:
            with pytest.raises(X11Error, match="off screen"):
                x.capture()


# --------------------------------------------------------------------------- window scope: input


def pointer_and_focus(server):
    from Xlib import display

    d = display.Display(server.display)
    try:
        f = d.get_input_focus().focus
        return S.pointer_state(server), (f if isinstance(f, int) else f.id)
    finally:
        d.close()


def test_window_input_is_targeted_and_leaves_the_desktop_alone(stage):
    p, decoy, (lx, ly) = overlap_pair(stage)
    decoy.focus()
    stage.run("xdotool", "mousemove", "900", "700")
    time.sleep(0.2)
    before = pointer_and_focus(stage)
    decoy.clear()
    p.clear()
    with scoped(stage, p.wid) as x:
        x.capture()
        x.perform({"kind": "click", "x": 0.25, "y": 0.2})
        x.perform({"kind": "rightClick", "x": 0.75, "y": 0.8})
        x.perform({"kind": "doubleClick", "x": 0.3, "y": 0.3})
        x.perform({"kind": "scroll", "x": 0.5, "y": 0.5, "dy": 2})
        x.perform({"kind": "drag", "x": 0.1, "y": 0.1, "toX": 0.6, "toY": 0.7})
        x.perform({"kind": "type", "text": "Hi!"})
        x.perform({"kind": "key", "keys": ["Control", "a"]})
        x.perform({"kind": "key", "keys": ["Return"]})
        assert x.interrupted() is None
    time.sleep(0.4)
    # the app got everything, all as targeted (synthetic) events, at the requested places
    ev = p.events(INPUT_EVENTS)
    assert ev and all(e["sent"] for e in ev)
    presses = [e for e in ev if e["t"] == "press"]
    assert [e["b"] for e in presses] == [1, 3, 1, 1, 5, 5, 1]
    assert (presses[0]["x"], presses[0]["y"]) == (100, 60)
    assert (presses[1]["x"], presses[1]["y"]) == (300, 240)
    assert (presses[2]["x"], presses[2]["y"]) == (120, 90)
    release = [e for e in ev if e["t"] == "release"][-1]
    assert (release["x"], release["y"]) == (240, 210)
    assert [k for k in keysyms(p) if k != 0xFFE1 and k != 0xFFE3] == [
        ord("H"), ord("i"), ord("!"), ord("a"), 0xFF0D]
    assert (ord("a"), 4) in [(e["keysym"], e["state"]) for e in p.events(("key",)) if e["down"]]
    # nothing else saw or felt any of it
    assert decoy.events(INPUT_EVENTS) == []
    assert pointer_and_focus(stage) == before
    assert S.pointer_state(stage)["keys"] == []


def test_window_scope_refuses_global_and_unsupported_actions(stage):
    p = stage.probe()
    with scoped(stage, p.wid) as x:
        with pytest.raises(X11Error, match="capture"):
            x.perform({"kind": "key", "keys": ["a"]})  # no geometry to validate against yet
        x.capture()
        for keys in (["Super"], ["Super_L", "d"], ["Hyper_L"]):
            with pytest.raises(X11Error, match="window-manager"):
                x.perform({"kind": "key", "keys": keys})
        # a character the keyboard map lacks would need a global remap: refused, map untouched
        before = _keymap(stage)
        with pytest.raises(X11Error, match="window scope"):
            x.perform({"kind": "type", "text": "100€"})
        with pytest.raises(X11Error, match="window scope"):
            x.perform({"kind": "key", "keys": ["Control", "€"]})
        assert _keymap(stage) == before
    time.sleep(0.2)
    assert p.events(INPUT_EVENTS) == []


def _keymap(server):
    from Xlib import display

    d = display.Display(server.display)
    try:
        return [d.keycode_to_keysym(kc, i) for kc in range(8, 256) for i in range(2)]
    finally:
        d.close()


def test_window_scope_never_uses_xtest(stage, monkeypatch):
    calls = []
    from Xlib.ext import xtest

    real = xtest.fake_input
    monkeypatch.setattr(xtest, "fake_input", lambda *a, **k: calls.append(a) or real(*a, **k))
    p = stage.probe()
    with scoped(stage, p.wid) as x:
        x.capture()
        x.perform({"kind": "click", "x": 0.5, "y": 0.5})
        x.perform({"kind": "type", "text": "hello"})
        x.perform({"kind": "key", "keys": ["Control", "c"]})
        x.perform({"kind": "drag", "x": 0.1, "y": 0.1, "toX": 0.2, "toY": 0.2})
    assert calls == []
    assert all(e["sent"] for e in p.events(INPUT_EVENTS))


def test_window_scope_drives_a_native_toolkit_app(stage):
    """xmessage (Athena): a synthetic click on a button ends the program with that button's code."""
    for label, fx, code in (("yes", 0.28, 10), ("no", 0.76, 20)):
        proc = stage.spawn("xmessage", "-name", label, "-title", label, "-buttons", "yes:10,no:20", "hello")
        S.Server._wait(lambda: any(w["title"] == label for w in stage.window_list()))
        time.sleep(0.4)
        win = next(w for w in stage.window_list() if w["title"] == label)
        with scoped(stage, win["id"]) as x:
            # Athena sizes the dialog from the installed X fonts.
            geometry = S.xdo(stage, "getwindowgeometry", "--shell", win["id"])
            size = dict(line.split("=") for line in geometry.splitlines())
            assert x.capture().size == (int(size["WIDTH"]), int(size["HEIGHT"]))
            x.perform({"kind": "click", "x": fx, "y": 0.74})
        assert proc.wait(timeout=5) == code


@pytest.mark.skipif(shutil.which("python3") is None, reason="python3 missing")
def test_window_scope_gtk_app_takes_keys_but_pointer_is_refused(stage):
    try:
        import gi  # noqa: F401
    except ImportError:
        pytest.skip("python3-gi missing")
    proc, log = stage.gtk("gtkapp")
    win = next(w for w in stage.window_list() if w["title"] == "gtkapp")
    stage.run("xdotool", "windowfocus", win["id"])
    time.sleep(0.3)
    with scoped(stage, win["id"]) as x:
        x.capture()
        with pytest.raises(X11Error, match="XInput2"):
            x.perform({"kind": "click", "x": 0.5, "y": 0.9})
        x.perform({"kind": "type", "text": "Hello!"})
        with pytest.raises(X11Error, match="window scope"):
            x.perform({"kind": "type", "text": "100€"})
    time.sleep(0.4)
    text = [__import__("json").loads(l) for l in log.read_text().splitlines()]
    assert [t for t in text if t["t"] == "clicked"] == []
    assert [t["value"] for t in text if t["t"] == "text"][-1] == "Hello!"


# --------------------------------------------------------------------------- window scope: targets


def test_bad_window_targets_are_refused(stage):
    p = stage.probe()
    for bad in ("zzz", "", "0x1", "0", "-5", "0xdeadbeef", f"{0x7fffffff:#x}"):
        with pytest.raises(X11Error):
            scoped(stage, bad)
    from Xlib import display

    d = display.Display(stage.display)
    root = d.screen().root.id
    d.close()
    with pytest.raises(X11Error):
        scoped(stage, f"{root:#x}")
    stage.run("xdotool", "windowminimize", str(p.id))
    time.sleep(0.4)
    with pytest.raises(X11Error):
        scoped(stage, p.wid)


def test_stale_geometry_is_rejected_until_recaptured(stage):
    p = stage.probe()
    with scoped(stage, p.wid) as x:
        assert x.capture().size == (400, 300)
        stage.run("xdotool", "windowsize", str(p.id), "300", "200")
        time.sleep(0.4)
        p.clear()
        with pytest.raises(X11Error, match="stale"):
            x.perform({"kind": "click", "x": 0.5, "y": 0.5})
        assert p.events(INPUT_EVENTS) == []
        assert x.capture().size == (300, 200)
        x.perform({"kind": "click", "x": 0.5, "y": 0.5})
        assert p.wait_for(("press",))[0]["x"] == 150
        # moving the window is not a geometry change: coordinates are window relative
        stage.run("xdotool", "windowmove", str(p.id), "500", "400")
        time.sleep(0.3)
        x.perform({"kind": "click", "x": 0.5, "y": 0.5})
        assert p.wait_for(("press",), 2)[1]["x"] == 150


def test_wrong_target_is_rejected(stage):
    p = stage.probe()
    with scoped(stage, p.wid) as x:
        x.capture()
        stage.run("xprop", "-id", str(p.id), "-f", "WM_CLASS", "8s", "-set", "WM_CLASS", "other,Other")
        p.clear()
        with pytest.raises(X11Error, match="no longer"):
            x.perform({"kind": "click", "x": 0.5, "y": 0.5})
        with pytest.raises(X11Error, match="no longer"):
            x.capture()
    time.sleep(0.2)
    assert p.events(INPUT_EVENTS) == []


def test_window_that_disappears_mid_session(stage):
    p = stage.probe()
    with scoped(stage, p.wid) as x:
        x.capture()
        p.stop()
        time.sleep(0.5)
        with pytest.raises(X11Error):
            x.perform({"kind": "type", "text": "x"})
        with pytest.raises(X11Error):
            x.capture()


# --------------------------------------------------------------------------- interruption


def test_physical_style_input_pauses_even_while_idle_and_reset_resumes(stage):
    p = stage.probe()
    p.focus()
    with desk(stage) as x:
        assert x.interrupted() is None
        time.sleep(0.3)  # the model is "thinking"
        assert x.interrupted() is None
        stage.run("xdotool", "mousemove_relative", "--", "40", "30")
        time.sleep(0.2)
        assert x.interrupted() == "pause"
        with pytest.raises(X11Interrupted) as exc:
            x.perform({"kind": "click", "x": 0.5, "y": 0.5})
        assert exc.value.reason == "pause"
        assert x.capture().size == (W, H)  # observing is still allowed
        p.clear()
        x.reset()
        assert x.interrupted() is None
        x.perform({"kind": "click", "x": 0.5, "y": 0.5})
        assert x.interrupted() is None
        for foreign in (["mousemove", "700", "400"], ["key", "a"], ["click", "1"], ["click", "4"]):
            stage.run("xdotool", *foreign)
            time.sleep(0.2)
            assert x.interrupted() == "pause", foreign
            x.reset()
            assert x.interrupted() is None, foreign


def test_stop_shortcut_is_sticky_and_wins_over_pause(stage):
    with desk(stage) as x:
        stage.run("xdotool", "mousemove_relative", "--", "30", "30")
        time.sleep(0.2)
        assert x.interrupted() == "pause"
        stage.run("xdotool", "keydown", "ctrl", "keydown", "alt", "key", "Escape", "keyup", "alt", "keyup", "ctrl")
        time.sleep(0.2)
        assert x.interrupted() == "stop"
        x.reset()
        assert x.interrupted() == "stop"
        with pytest.raises(X11Interrupted) as exc:
            x.perform({"kind": "move", "x": 0.1, "y": 0.1})
        assert exc.value.reason == "stop"
        assert x.capture().size == (W, H)


def test_stop_shortcut_with_right_hand_modifiers(stage):
    with desk(stage) as x:
        stage.run("xdotool", "keydown", "Control_R", "keydown", "Alt_R", "key", "Escape",
                  "keyup", "Alt_R", "keyup", "Control_R")
        time.sleep(0.2)
        assert x.interrupted() == "stop"


@pytest.mark.parametrize("keys", ["Escape", "ctrl+Escape", "shift+Escape"])
def test_escape_of_the_person_stops_with_any_modifier(stage, keys):
    with desk(stage) as x:
        stage.run("xdotool", "key", keys)
        time.sleep(0.2)
        assert x.interrupted() == "stop"


def test_escape_of_the_bot_does_not_stop_and_reaches_the_app(stage):
    p = stage.probe()
    p.focus()
    with desk(stage) as x:
        x.perform({"kind": "key", "keys": ["Escape"]})
        time.sleep(0.3)
        assert x.interrupted() is None
        assert 0xff1b in keysyms(p, True)
        stage.run("xdotool", "key", "Escape")
        time.sleep(0.2)
        assert x.interrupted() == "stop"


def test_interrupt_in_the_middle_of_a_drag_releases_the_button(stage):
    p = stage.probe()
    p.focus()
    gx, gy, gw, gh = p.mapped_geometry()
    with desk(stage) as x:
        x.perform({"kind": "move", **norm(gx + 5, gy + 5)})  # so the press is immediate
        t = later(0.3, lambda: stage.run("xdotool", "key", "shift"))
        start = time.monotonic()
        with pytest.raises(X11Interrupted):
            for _ in range(10):  # long enough that the interruption lands inside one drag
                x.perform({"kind": "drag", **norm(gx + 5, gy + 5), "toX": (gx + gw - 5) / W,
                           "toY": (gy + gh - 5) / H})
        t.join()
        assert time.monotonic() - start < 3
    time.sleep(0.3)
    state = S.pointer_state(stage)
    assert state["mask"] & 0x1F00 == 0, "a mouse button is still held"
    presses, releases = p.count(("press",)), p.count(("release",))
    assert presses == releases >= 1


def test_interrupt_in_the_middle_of_typing_releases_every_key(stage):
    p = stage.probe()
    p.focus()
    text = "Ab" * 150
    with desk(stage) as x:
        t = later(0.5, lambda: stage.run("xdotool", "mousemove_relative", "--", "50", "0"))
        with pytest.raises(X11Interrupted) as exc:
            x.perform({"kind": "type", "text": text})
        t.join()
        assert exc.value.reason == "pause"
    time.sleep(0.4)
    assert S.pointer_state(stage)["keys"] == []
    typed = [k for k in keysyms(p) if k in (ord("A"), ord("b"))]
    assert 0 < len(typed) < len(text)
    assert len(keysyms(p, True)) == len(keysyms(p, False))  # every key that went down came up


def test_interrupt_while_a_chord_is_held_releases_modifiers(stage):
    p = stage.probe()
    p.focus()
    with desk(stage) as x:
        t = later(0.02, lambda: stage.run("xdotool", "mousemove_relative", "--", "0", "40"))
        try:
            for _ in range(50):
                x.perform({"kind": "key", "keys": ["Control", "Shift", "Alt", "a"]})
        except X11Interrupted:
            pass
        t.join()
    time.sleep(0.3)
    assert S.pointer_state(stage)["keys"] == []
    assert len(keysyms(p, True)) == len(keysyms(p, False))


def test_stop_shortcut_interrupts_a_running_action(stage):
    p = stage.probe()
    p.focus()
    with desk(stage) as x:
        t = later(0.4, lambda: stage.run("xdotool", "key", "Escape"))
        with pytest.raises(X11Interrupted) as exc:
            x.perform({"kind": "type", "text": "z" * 400})
        t.join()
        assert exc.value.reason == "stop"
    time.sleep(0.3)
    assert S.pointer_state(stage)["keys"] == []


def test_our_own_input_never_looks_like_an_intervention(stage):
    p = stage.probe()
    p.focus()
    gx, gy, gw, gh = p.mapped_geometry()
    with desk(stage) as x:
        for i in range(4):
            x.perform({"kind": "click", **norm(gx + 30 + i, gy + 30)})
            x.perform({"kind": "type", "text": "Quick Brown"})
            x.perform({"kind": "key", "keys": ["Control", "a"]})
            x.perform({"kind": "scroll", **norm(gx + 30, gy + 30), "dy": 4})
            x.perform({"kind": "drag", **norm(gx + 30, gy + 30), "toX": (gx + 90) / W, "toY": (gy + 90) / H})
            assert x.interrupted() is None, i
        time.sleep(0.5)
        assert x.interrupted() is None


def test_real_device_events_are_classified_as_physical(stage):
    """Xvfb has no real hardware, so the non-XTEST devices' events are fed through the handler."""
    with desk(stage) as x:
        devices = {d.deviceid: x11._text(d.name) for d in x.d.xinput_query_device(x11.xinput.AllDevices).devices}
        physical = [i for i, n in devices.items() if "xtest" not in n.lower() and "mouse" in n.lower()]
        physical_kb = [i for i, n in devices.items() if "xtest" not in n.lower() and "keyboard" in n.lower()
                       and "virtual" not in n.lower()]
        xtest = [i for i, n in devices.items() if "xtest" in n.lower()]
        assert physical and physical_kb and xtest

        class Ev:
            extension = x._xi_opcode
            type = 35

            def __init__(self, evtype, source, detail):
                self.evtype = evtype
                self.data = struct.pack("=HIIHHI", source, 0, detail, source, 0, 0)

        for evtype, source in ((x11._RAW_BUTTON_PRESS, physical[0]), (x11._RAW_KEY_PRESS, physical_kb[0]),
                               (x11._RAW_MOTION, physical[0])):
            x.reset()
            x._on_xi(Ev(evtype, source, 1 if evtype != x11._RAW_KEY_PRESS else 38))
            assert x.interrupted() == "pause", evtype
        x.reset()
        x._on_xi(Ev(x11._RAW_MOTION, xtest[0], 0))  # XTEST motion is judged by position, not here
        assert x._pause is False
        x.reset()
        x._on_xi(Ev(x11._RAW_KEY_PRESS, physical_kb[0], 9))  # Escape
        assert x.interrupted() == "stop"


def test_window_scope_pauses_only_for_input_that_reaches_the_window(stage):
    p, decoy, _ = overlap_pair(stage)
    stage.run("xdotool", "mousemove", "1000", "700")
    decoy.focus()
    with scoped(stage, p.wid) as x:
        x.capture()
        # pointer and keys aimed elsewhere are not this window's business
        stage.run("xdotool", "mousemove", "1100", "720", "key", "a", "click", "1")
        time.sleep(0.3)
        assert x.interrupted() is None
        # pointer over the window
        gx, gy, gw, gh = p.mapped_geometry()
        # (a warp raises no raw event, so move onto the window and then nudge relatively)
        stage.run("xdotool", "mousemove", str(gx + 20), str(gy + 20))
        stage.run("xdotool", "mousemove_relative", "--", "5", "0")
        time.sleep(0.3)
        assert x.interrupted() == "pause"
        x.reset()
        stage.run("xdotool", "mousemove", "1100", "720")
        time.sleep(0.2)
        assert x.interrupted() is None
        # keys while the window has the focus
        p.focus()
        stage.run("xdotool", "key", "b")
        time.sleep(0.3)
        assert x.interrupted() == "pause"
        x.reset()
        decoy.focus()
        stage.run("xdotool", "keydown", "ctrl", "keydown", "alt", "key", "Escape", "keyup", "alt", "keyup", "ctrl")
        time.sleep(0.3)
        assert x.interrupted() == "stop"


def test_window_scope_actions_do_not_pause_themselves(stage):
    p = stage.probe()
    p.focus()
    with scoped(stage, p.wid) as x:
        x.capture()
        for _ in range(3):
            x.perform({"kind": "click", "x": 0.5, "y": 0.5})
            x.perform({"kind": "type", "text": "abc"})
            assert x.interrupted() is None


# --------------------------------------------------------------------------- Skydocked protection


def skydocked_pair(stage, *, skydocked_title="Skydocked Approval", skydocked_cls="probeapp"):
    app = stage.probe("notes", 80, 80, 300, 250)
    skydocked = stage.probe(skydocked_title, 450, 300, 300, 250, cls=skydocked_cls)
    return app, skydocked


def test_pointer_actions_on_skydocked_windows_are_refused(stage):
    app, skydocked = skydocked_pair(stage)
    ox, oy, ow, oh = skydocked.mapped_geometry()
    stage.run("xdotool", "mousemove", "20", "20")
    time.sleep(0.2)
    skydocked.clear()  # the stage parked the pointer inside it while it was being created
    with desk(stage) as x:
        x.show_desktop_border()
        for kind in ("move", "click", "doubleClick", "rightClick", "scroll"):
            act = {"kind": kind, **norm(ox + 40, oy + 40)}
            if kind == "scroll":
                act["dy"] = 2
            with pytest.raises(X11Error, match="protected") as refused:
                x.perform(act)
            assert refused.value.reason == "unsent"
        with pytest.raises(X11Error, match="protected"):  # drag that ends on it
            x.perform({"kind": "drag", **norm(90, 90), "toX": (ox + 20) / W, "toY": (oy + 20) / H})
        with pytest.raises(X11Error, match="protected"):  # drag that starts on it
            x.perform({"kind": "drag", **norm(ox + 20, oy + 20), "toX": 0.1, "toY": 0.1})
        assert x.interrupted() is None
    time.sleep(0.3)
    assert skydocked.events(INPUT_EVENTS) == [] and skydocked.events(("enter",)) == []
    assert S.pointer_state(stage)["x"] == 20


def test_skydocked_window_is_not_reachable_even_when_it_appears_under_the_pointer(stage):
    """The window shows up after the plan was made: the press-time check stops the click."""
    app = stage.probe("notes", 80, 80, 600, 500)
    gx, gy, gw, gh = app.mapped_geometry()
    target = (gx + 300, gy + 250)
    with desk(stage) as x:
        x.perform({"kind": "move", **norm(*target)})
        skydocked = stage.probe("Skydocked Approval", target[0] - 100, target[1] - 100, 300, 300)
        time.sleep(0.4)
        with pytest.raises(X11Error, match="protected"):
            x.perform({"kind": "click", **norm(*target)})
        with pytest.raises(X11Error, match="protected"):
            x.perform({"kind": "scroll", **norm(*target), "dy": 3})
    time.sleep(0.3)
    assert skydocked.events(("press", "release")) == []
    assert S.pointer_state(stage)["mask"] & 0x1F00 == 0


def test_keyboard_input_is_refused_while_a_skydocked_window_has_focus(stage):
    app, skydocked = skydocked_pair(stage)
    with desk(stage) as x:
        skydocked.focus()
        for act in ({"kind": "type", "text": "yes"}, {"kind": "key", "keys": ["Return"]},
                    {"kind": "key", "keys": ["Control", "a"]}):
            with pytest.raises(X11Error, match="protected"):
                x.perform(act)
        time.sleep(0.2)
        assert skydocked.events(("key",)) == []
        assert S.pointer_state(stage)["keys"] == []
        app.focus()
        x.perform({"kind": "type", "text": "ok"})
    time.sleep(0.3)
    assert [k for k in keysyms(app)] == [ord("o"), ord("k")]
    assert skydocked.events(("key",)) == []


def test_clicking_a_skydocked_window_cannot_be_done_by_clicking_through_the_app_window(stage):
    """Clicking an ordinary window never hands focus to Skydocked's window, and typing follows focus."""
    app, skydocked = skydocked_pair(stage)
    ax, ay, aw, ah = app.mapped_geometry()
    with desk(stage) as x:
        x.perform({"kind": "click", **norm(ax + 30, ay + 30)})
        time.sleep(0.3)
        x.perform({"kind": "type", "text": "k"})
    time.sleep(0.3)
    assert skydocked.events(("key", "press")) == []
    assert keysyms(app) == [ord("k")]


@pytest.mark.parametrize(
    "how",
    ["title", "legacy_title", "class", "pid_arg", "pid_env", "text_arg", "window_id", "own_process", "parent_process"],
)
def test_skydocked_windows_are_recognised_by_every_rule(stage, monkeypatch, how):
    kw, pid = {}, None
    title, cls = "Calendar", "probeapp"
    if how == "title":
        title = "Please Approve - SKYDOCKED"
    elif how == "legacy_title":
        title = "Please Approve - ORBIT"
    elif how == "class":
        cls = "OrbitDialog"
    elif how == "own_process":
        pid = os.getpid()
    elif how == "parent_process":
        if os.getppid() <= 1:
            pytest.skip("no parent process to claim")
        pid = os.getppid()
    app = stage.probe("notes", 80, 80, 300, 250)
    skydocked = stage.probe(title, 450, 300, 300, 250, cls=cls, pid=pid)
    if how == "pid_arg":
        kw["protected"] = [skydocked.proc.pid]
    elif how == "pid_env":
        monkeypatch.setenv("ORBIT_X11_PROTECTED", f"1,{skydocked.proc.pid}")
    elif how == "text_arg":
        kw["protected"] = ["calend"]
    elif how == "window_id":
        kw["protected"] = [skydocked.wid]
    ox, oy, ow, oh = skydocked.mapped_geometry()
    assert all(w["id"] != skydocked.wid for w in x11.windows(stage.display, **kw))
    assert any(w["id"] == app.wid for w in x11.windows(stage.display, **kw))
    with pytest.raises(X11Error, match="protected|not a visible"):
        scoped(stage, skydocked.wid, **kw)
    with desk(stage, **kw) as x:
        with pytest.raises(X11Error, match="protected"):
            x.perform({"kind": "click", **norm(ox + 30, oy + 30)})
    time.sleep(0.2)
    assert skydocked.events(INPUT_EVENTS) == []


def test_dialogs_transient_for_a_skydocked_window_are_protected_too(stage):
    app = stage.probe("notes", 80, 80, 300, 250)
    skydocked = stage.probe("Skydocked Approval", 450, 300, 300, 250)
    child = stage.probe("Are you sure?", 500, 400, 250, 150, cls="dialogapp")
    stage.run("xprop", "-id", str(child.id), "-f", "WM_TRANSIENT_FOR", "32x", "-set", "WM_TRANSIENT_FOR",
              f"{skydocked.id:#x}")
    time.sleep(0.2)
    assert all(w["id"] not in (skydocked.wid, child.wid) for w in x11.windows(stage.display))
    cx, cy, cw, ch = child.mapped_geometry()
    with desk(stage) as x:
        with pytest.raises(X11Error, match="protected"):
            x.perform({"kind": "click", **norm(cx + 20, cy + 20)})


def test_a_window_becoming_skydocked_after_selection_is_refused(stage):
    p = stage.probe("notes")
    with scoped(stage, p.wid) as x:
        x.capture()
        x.perform({"kind": "type", "text": "a"})
        stage.run("xdotool", "set_window", "--name", "Skydocked Approval", str(p.id))
        time.sleep(0.3)
        p.clear()
        with pytest.raises(X11Error, match="protected"):
            x.perform({"kind": "type", "text": "b"})
        with pytest.raises(X11Error, match="protected"):
            x.capture()
    assert p.events(("key",)) == []


def test_window_scope_cannot_select_a_protected_window_by_id(stage):
    skydocked = stage.probe("Skydocked Approval")
    with pytest.raises(X11Error):
        scoped(stage, skydocked.wid)
    with pytest.raises(X11Error):
        scoped(stage, str(skydocked.id))
    with pytest.raises(X11Error):
        scoped(stage, f"0X{skydocked.id:X}")
