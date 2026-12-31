"""Consent-based desktop control for Wayland (Hyprland and Sway).

    w = Wayland(None)
    img = w.capture()                       # PIL RGB, every monitor
    w.perform({"kind": "click", "x": 0.5, "y": 0.5})
    w.interrupted()                         # None | 'stop' | 'pause'
    w.reset()                               # clear 'pause' after an explicit resume
    w.close()

Everything goes through protocols any same-user client may use
(wlr-screencopy, wlr-virtual-pointer, virtual-keyboard); there is no uinput,
no root, no XWayland. A backend that cannot arm an emergency stop refuses to
start. See WAYLAND.md for setup and limitations.
"""

from __future__ import annotations

import math
import threading
import time
from dataclasses import dataclass
from typing import Any

from PIL import Image

from . import portal, wl_guard
from .wl_capture import Capturer, Layout
from .wl_guard import HyprIPC, IdleWatcher, StopChannel, SwayIPC, Unsent, WlrWindows
from .wl_input import BTN_LEFT, BTN_RIGHT, MAX_SCROLL_TICKS, Keyboard, Pointer
from .wl_keys import resolve_key
from .wl_wire import (
    Connection,
    WaylandDisconnected,
    WaylandError,
    WaylandProtocolError,
    WaylandUnsupported,
    now_ms,
)

__all__ = [
    "InvalidAction",
    "Wayland",
    "WaylandDisconnected",
    "WaylandError",
    "WaylandInterrupted",
    "WaylandOptions",
    "WaylandUnsupported",
    "diagnose",
]

REQUIRED_GLOBALS = (
    "wl_seat",
    "wl_shm",
    "wl_output",
    "zxdg_output_manager_v1",
    "zwlr_screencopy_manager_v1",
    "zwlr_virtual_pointer_manager_v1",
    "zwp_virtual_keyboard_manager_v1",
    "ext_idle_notifier_v1",
)
NOT_HERE = "Computer Use cannot control this Wayland desktop. Log in to an X11 session."
ACTION_KINDS = ("move", "click", "doubleClick", "rightClick", "drag", "scroll", "type", "key")
CURSOR_TOLERANCE = 2.0  # px between where we put the cursor and where the compositor says it is
DRIFT_TOLERANCE = 4.0  # px of movement we did not make that counts as a human
KEEP_STOP_S = 1.0  # how often to check that the stop shortcut is still bound
FOCUS_S = 1.0  # how long a compositor may take to bring a window to the front
LAND_S = 0.2  # how long our own input may take to arrive
BURST_S = 0.04  # where touching is the stop, listen for the person after this much input of our own
LATE_S = 0.02  # quiet this much later than measured means a person. A tap takes about 80 ms, so it cannot hide
TURN_S = 0.01  # how long to listen before looking at the clock again
EXCUSED_S = 0.3  # how much delay may be blamed on a slow computer
HANDS_OFF_S = 10.0  # how long the person has to let go before a session that touching stops
CLEAN_S = 0.03  # a measurement that took this much longer than the fastest one does not count
BUSY_S = 3.0  # a desktop that stays busy this long counts as used by the person
DRAG_CHECKS = 30  # points on the way that must not be on a window of Skydocked
GRACE_S = 0.03  # input arriving this soon after our last event is treated as ours


class WaylandInterrupted(WaylandError):
    """The emergency stop fired or a person touched the input devices."""

    def __init__(self, reason: str, detail: str = ""):
        self.reason = reason
        super().__init__(f"{reason}: {detail}" if detail else reason)


class InvalidAction(WaylandError, ValueError):
    """The action dict is malformed. Nothing was sent to the compositor."""


@dataclass(frozen=True)
class WaylandOptions:
    # Injected emergency-stop channel (tests, or a different compositor's shortcut).
    # None means "bind one in the compositor, and refuse to start if that fails".
    stop_channel: StopChannel | None = None
    # Injected compositor IPC. None means "detect from the environment".
    ipc: HyprIPC | SwayIPC | WlrWindows | None = None
    detect_ipc: bool = True
    socket_path: str | None = None  # Wayland socket override; default WAYLAND_DISPLAY
    idle_timeout_ms: int = 100
    settle_slack_s: float = 0.4


class Wayland:
    def __init__(self, window: str | None = None, *, options: WaylandOptions | None = None):
        if window is not None:
            raise WaylandUnsupported(
                f"cannot target window {window!r}: Wayland gives no way to confine input to one window "
                "(input goes to whatever is focused, and the pointer is global), so only whole-desktop "
                "control is offered. Pass window=None."
            )
        opts = options or WaylandOptions()
        self._opts = opts
        self._thread = threading.get_ident()
        self._closed = False
        self._stop = False
        self._pause = False
        self._acting = False
        self._typing = False
        self._grace_until = 0.0
        self._first_move = False
        self._pause_reason = ""
        self._parts: list[Any] = []
        self._portal: portal.Session | None = None  # Set on desktops that are controlled through portals.
        self._stopper = StopChannel()
        self.stop_reason = ""
        self.touch_stops = False  # Set for a hands-free session once the person has let go.
        self._keep_at = 0.0
        self._alone_s = 0.0
        self._burst_from = 0.0
        self._person_seen = False
        self._ours_silent = False  # COSMIC only counts our clicks as activity, so while we type it is the person's.

        self.conn = Connection(opts.socket_path)
        try:
            self._setup(opts)
        except BaseException:
            self._teardown()
            raise

    # -- construction ------------------------------------------------------

    def _setup(self, opts: WaylandOptions) -> None:
        conn = self.conn
        missing = [g for g in REQUIRED_GLOBALS if not conn.has_global(g)]
        if missing:
            if not portal.relative_of_mutter() and not portal.offered():
                raise WaylandUnsupported(f"{NOT_HERE} (It lacks {', '.join(missing)} and the RemoteDesktop portal.)")
            return self._setup_portal(opts)
        self._ipc = opts.ipc or (wl_guard.detect(conn) if opts.detect_ipc else None)
        # Emergency stop first: nothing else is set up if it cannot be armed.
        if opts.stop_channel:
            stopper = opts.stop_channel
        elif self._ipc:
            stopper = self._ipc.arm(conn)
        else:
            raise WaylandUnsupported(f"{NOT_HERE} (There is no emergency stop here.)")
        self._parts.append(stopper)
        seat = conn.bind("wl_seat", max_version=7)
        self._idle = IdleWatcher(conn, seat, opts.idle_timeout_ms, self._on_resumed)
        self._parts.append(self._idle)
        self._capturer = Capturer(conn)
        self._parts.append(self._capturer)
        self._pointer = Pointer(conn, seat, self._sleep, self._tick)
        self._pointer.on_moved = self._after_move
        self._pointer.before_press = self._before_press
        self._parts.append(self._pointer)
        self._keyboard = Keyboard(conn, seat, self._sleep, self._tick)
        self._parts.append(self._keyboard)
        self._arm(stopper, opts)

    def _setup_portal(self, opts: WaylandOptions) -> None:
        """GNOME, KDE Plasma and COSMIC keep the wlroots protocols to themselves and offer portals instead."""
        session = portal.Session(self._look)
        seat = self.conn.bind("wl_seat", max_version=7)
        self._idle = portal.idle_watcher(self.conn, seat, session, opts.idle_timeout_ms, self._on_resumed)
        self._parts.append(self._idle)
        relative = portal.relative_of_mutter()
        remote = portal.MutterDesktop(session, relative) if relative else portal.RemoteDesktop(session)
        # Answering the dialog took the person a click or a key.
        self._person_seen, self._pause = self._pause, False
        self._parts.append(remote)
        self._portal = session
        self._ipc = portal.window_list(self.conn, session)
        self._capturer = portal.Capturer(remote)
        self._parts.append(self._capturer)
        self._pointer = Pointer(self.conn, seat, self._sleep, self._tick,
                                portal.PointerDevice(remote, self._capturer.layout()))
        self._pointer.on_moved = self._after_move
        self._pointer.before_press = self._before_press
        self._keyboard = portal.Keyboard(remote, self._sleep, self._tick, portal.typeable(self._idle, remote))
        self._parts += [self._pointer, self._keyboard]
        self._acting = True
        self._keyboard.warm_up()
        self._acting = False
        # A global shortcut would need a second permission dialog. Touching anything is the stop here.
        self._arm(opts.stop_channel or wl_guard.TouchStop(), opts)

    def _arm(self, stopper: StopChannel, opts: WaylandOptions) -> None:
        conn = self.conn
        conn.roundtrip()
        self._acting = True
        stopper.prove(lambda: self._keyboard.chord([resolve_key(k) for k in ("Control", "Alt", "Escape")]))
        self._acting = False
        self._grace_until = time.monotonic() + GRACE_S
        self._stopper = stopper
        # Let the idle clock start so the first action sees a quiet desktop.
        self._wait_until(lambda: self._idle.idle, opts.idle_timeout_ms / 1000 + 0.2)
        if stopper.touch:
            self._prove_touch()
        self._pause = False

    def _prove_touch(self) -> None:
        """Without a stop shortcut, noticing the person is the stop. Check it with a motion of our own."""
        if not self._idle.input_only:
            raise WaylandUnsupported(f"{NOT_HERE} (It can miss your input while a video plays.)")
        def wiggle():  # As many requests as a burst of typing. The pointer ends where it was.
            for step in range(16):
                self._pointer.dev.motion(now_ms(), 1.0 if step % 2 else -1.0, 0.0)
                self._pointer.dev.frame()

        def tap():
            for _ in range(4):
                self._keyboard.chord([resolve_key("Control")])

        self._pause = False  # Echoes of our own first keys.
        idle_s = self._opts.idle_timeout_ms / 1000
        deadline = time.monotonic() + HANDS_OFF_S
        waits: list[float] = []
        silent = 0
        # Quiet returns after nearly the same time each time. A sample that took longer has the person in it.
        while len(waits) < 5 and silent < 2:
            if time.monotonic() > deadline:
                raise WaylandUnsupported("The mouse or keyboard was in use. Let go of both and start again.")
            if not self._wait_until(lambda: self._idle.idle, 1.0):
                continue
            self._acting, self._pause = True, False
            try:
                (tap if silent else wiggle)()
            except WaylandInterrupted:
                if self._stop:
                    raise
                self._acting = False
                continue  # The person is still busy, or this is an echo of our own first keys.
            if self._wait_until(lambda: not self._idle.idle, 0.5):
                quiet, waited = self._quiet_after(1.0)
                if quiet:
                    fastest = min([waited, *waits])
                    waits = [w for w in (*waits, waited) if w <= fastest + CLEAN_S]
            else:
                silent += 1
            self._acting = False
        if silent == 2:
            if not self._person_seen:
                raise WaylandUnsupported("This desktop does not report input, so nothing could stop Computer Use.")
            self._ours_silent = True
        # How soon quiet returns after our own input. A computer that is slow or uneven needs more time.
        spread = max(waits) - min(waits) if waits else 0.0
        self._alone_s = max([idle_s, *waits]) + LATE_S + spread
        self._pointer.listen = self._quiet
        self._grace_until = time.monotonic() + GRACE_S

    @property
    def stops_on_touch(self) -> bool:
        return self._stopper.touch

    @property
    def stop_keys(self) -> str:
        return self._stopper.keys

    # -- public API --------------------------------------------------------

    def capture(self) -> Image.Image:
        self._enter()
        if self._stop:
            raise WaylandInterrupted("stop")
        try:
            img = self._capturer.capture()
        except (WaylandDisconnected, WaylandProtocolError) as e:
            self._lost(e)
        self._check()
        return img

    def perform(self, action: dict) -> None:
        self._enter()
        plan = self._parse(action)
        self._ready()
        try:
            layout = self._capturer.layout()
            self._typing = plan[0] in ("type", "key")
            if self._typing and self._ipc:
                # Refuse a protected window before even changing the seat's keymap.
                # _tick rechecks focus before each press.
                self._ipc.guard_input()
                self._pointer.pos = self._cursor()
            self._acting, self._first_move, self._burst_from = True, True, time.monotonic()
            try:
                self._run(plan, layout)
            finally:
                self._finish_burst()
        except (WaylandDisconnected, WaylandProtocolError) as e:
            self._lost(e)
        self._settle()

    def interrupted(self) -> str | None:
        self._enter()
        if self._closed:
            return "stop"
        self._pump()
        if self._stop:
            return "stop"
        return "pause" if self._pause else None

    def apps(self) -> list[tuple[tuple, str]]:
        self._enter()
        return self._ipc.windows() if self._ipc else []

    def front(self) -> str:
        """The title of the active window, for the pill."""
        self._enter()
        return self._ipc.active()[1] if self._ipc else ""

    def focus_app(self, identity: tuple) -> None:
        self._enter()
        self._ready()
        if identity not in dict(self.apps()):
            raise WaylandError("The application is no longer available on this desktop.")
        self._ipc.focus(identity)
        if self._ipc.active()[0] is None:
            return self._sleep(0.3)
        deadline = time.monotonic() + FOCUS_S
        while self._ipc.active()[0] != identity:
            if time.monotonic() > deadline:
                raise WaylandError("The compositor did not activate the requested application.")
            self._sleep(0.02)

    def reset(self) -> None:
        """Clear 'pause' after the person explicitly resumed. 'stop' is final."""
        self._enter()
        if self._closed:
            return
        self._pump()
        self._pause = False
        self._pause_reason = ""

    def halt(self) -> None:
        """Stop before the next input. Safe in a signal handler."""
        self._stop = True

    def close(self) -> None:
        self._enter()
        if self._closed:
            return
        self._stop = True
        self._teardown()

    @property
    def pause_reason(self) -> str:
        return self._pause_reason

    # -- guard state -------------------------------------------------------

    def _enter(self) -> None:
        if threading.get_ident() != self._thread:
            raise WaylandError("Wayland must be used from the thread that created it")

    def _latch_pause(self, why: str) -> None:
        if self.touch_stops and self._stopper.touch:
            self._stop = True
            self.stop_reason = "Computer Use stopped because you used the mouse or keyboard."
        if not self._pause:
            self._pause, self._pause_reason = True, why

    def _on_resumed(self, at: float | None = None) -> None:
        at = time.monotonic() if at is None else at
        # Input after the desktop had gone quiet, outside our own bursts: a person.
        if self._ours_silent and self._typing or not self._acting and at >= self._grace_until:
            self._latch_pause("keyboard or mouse used by someone else")

    def _lost(self, err: Exception) -> None:
        self._stop = True
        raise WaylandInterrupted("stop", f"compositor connection lost ({err})") from err

    def _pump(self) -> None:
        if self._closed:
            return
        try:
            self.conn.dispatch(0)
        except (WaylandDisconnected, WaylandProtocolError) as e:
            self._lost(e)
        if self._portal:
            self._portal.pump()
            self._idle.idle  # GNOME's idle time has to be asked for. A change latches the pause.
            if self._portal.closed:
                self._stop = True
                self.stop_reason = "Computer Use stopped because the desktop ended the sharing."
        if self._stopper.triggered:
            self._stop = True
        elif time.monotonic() >= self._keep_at:
            self._stopper.keep()
            self._keep_at = time.monotonic() + KEEP_STOP_S

    def _check(self) -> None:
        self._pump()
        if self._stop:
            raise WaylandInterrupted("stop", "emergency stop")

        if self._pause:
            raise WaylandInterrupted("pause", self._pause_reason)

    def _tick(self):
        self._check()
        # By the clock, not by the number of keys. On a slow computer a few keys can take half a second.
        if self._pointer.listen and time.monotonic() - self._burst_from > BURST_S:
            self._quiet()
        self._before_press()
        if self._typing and self._ipc:
            self._guard_input()

    def _guard_input(self, *point: float) -> None:
        """Part of the action has reached an app already, so the model has to look at what happened."""
        try:
            self._ipc.guard_input(*point)
        except Unsent as error:
            raise WaylandInterrupted("pause", str(error)) from error

    def _sleep(self, seconds: float) -> None:
        deadline = time.monotonic() + seconds
        while True:
            self._check()
            left = deadline - time.monotonic()
            if left <= 0:
                return
            self.conn.dispatch(min(left, 0.02))

    def _look(self) -> None:
        """Let the idle watcher notice the person."""
        self.conn.dispatch(0)
        self._idle.idle

    def _wait_until(self, check, limit: float) -> bool:
        return self.conn.wait_until(check, limit, self._idle.poll_s)

    def _wait_idle(self, limit: float) -> bool:
        self._wait_until(
            lambda: self._idle.idle or self._pause or self._stop or self._stopper.triggered, limit
        )
        self._pump()
        return self._idle.idle and not self._pause and not self._stop

    def _wait_idle_alone(self) -> bool:
        """Wait for quiet after our own input. Where touching is the stop, quiet that comes late means that
        the person was active too, because their input and ours look the same."""
        limit = self._opts.idle_timeout_ms / 1000 + self._opts.settle_slack_s
        if not self._stopper.touch:
            return self._wait_idle(limit)
        quiet, waited = self._quiet_after(limit)
        return quiet and waited <= self._alone_s

    def _quiet_after(self, limit: float) -> tuple[bool, float]:
        """Whether the desktop went quiet, and how long that took. Time in which the compositor was busy
        drawing, or this process did not get to run, is left out up to a limit. Both delay the news of our
        own input, but a person who moves the mouse keeps the compositor busy too."""
        self._land()
        start = turn = time.monotonic()
        busy = 0.0
        while True:
            self.conn.roundtrip()
            quiet = self._wait_idle(TURN_S)
            now = time.monotonic()
            busy = min(EXCUSED_S, busy + max(0.0, now - turn - TURN_S - 0.005))
            turn = now
            waited = now - start - busy
            if quiet or waited > limit or now - start > BUSY_S or self._stop or self._pause:
                if quiet and self._idle.last_input:
                    waited = max(0.0, self._idle.last_input() - start) + self._opts.idle_timeout_ms / 1000
                return quiet, waited

    def _ready(self) -> None:
        """Pre-flight: a working stop shortcut, no stop, no pause, and the desktop is quiet."""
        self._keep_at = 0.0
        self._pump()
        if self._stop:
            raise WaylandInterrupted("stop")
        if self._pause:
            raise WaylandInterrupted("pause", self._pause_reason)
        if not self._wait_idle(self._opts.idle_timeout_ms / 1000 + self._opts.settle_slack_s):
            if self._stop:
                raise WaylandInterrupted("stop")
            self._latch_pause(self._pause_reason or "input devices are not quiet")
            raise WaylandInterrupted("pause", self._pause_reason)

    def _quiet(self) -> None:
        """Mid-action listening window: stop injecting and check nobody else is typing."""
        self.conn.roundtrip()
        self._hands_off()
        try:
            ok = self._wait_idle_alone()
        finally:
            self._acting, self._burst_from = True, time.monotonic()
        if not ok and not self._stop:
            self._latch_pause(self._pause_reason or "input devices are not quiet")
        if self._stop or not ok:
            raise WaylandInterrupted("stop" if self._stop else "pause", self._pause_reason)

    def _land(self) -> None:
        """Where the desktop tells when it last had input, wait until our own has arrived. It handles input
        once per frame, which can take a while."""
        deadline = time.monotonic() + LAND_S
        while (self._portal and self._idle.last_input and self._idle.last_input() < self._portal.sent - 0.002
               and time.monotonic() < deadline):
            time.sleep(0.002)

    def _hands_off(self) -> None:
        """Our input ends here. The last of it can reach the desktop as late as it did when we measured it."""
        self._land()
        self._grace_until = time.monotonic() + max(GRACE_S, self._alone_s - self._opts.idle_timeout_ms / 1000)
        self._acting = False

    def _finish_burst(self) -> None:
        """Always runs: let go of everything we hold, then let the compositor catch up."""
        self._acting = True
        try:
            self._pointer.release_all()
            self._keyboard.release_all()
            self.conn.roundtrip(2.0)
        except (WaylandDisconnected, WaylandProtocolError) as e:
            self._stop = True
            self._acting = False
            raise WaylandInterrupted("stop", f"compositor connection lost ({e})") from e
        finally:
            self._hands_off()

    def _settle(self) -> None:
        """After an action the desktop must go quiet again; if it never does, someone is using it."""
        if self._wait_idle_alone():
            return
        if not self._stop and not self._pause:
            self._latch_pause("input devices did not go quiet after the action")

    # -- cursor verification (Hyprland only) --------------------------------

    def _cursor(self) -> tuple[float, float] | None:
        return self._ipc.cursor_pos() if self._ipc else None

    def _after_move(self, gx: int, gy: int) -> None:
        self.conn.roundtrip()
        real = self._cursor()
        if real is None:
            return
        x, y = real
        if abs(x - gx) <= CURSOR_TOLERANCE and abs(y - gy) <= CURSOR_TOLERANCE:
            self._first_move = False
            return
        if self._first_move:
            # The first placement of an action may need the compositor's own mapping.
            self._first_move = False
            self._ipc.move_cursor(gx, gy)
            x, y = self._cursor()
            if abs(x - gx) <= CURSOR_TOLERANCE and abs(y - gy) <= CURSOR_TOLERANCE:
                return
            raise WaylandError(f"cursor would not go to ({gx}, {gy}); the compositor put it at ({x:.0f}, {y:.0f})")
        self._latch_pause(f"mouse moved by someone else (cursor at {x:.0f},{y:.0f}, expected {gx},{gy})")
        raise WaylandInterrupted("pause", self._pause_reason)

    def _before_press(self) -> None:
        pos = self._pointer.pos
        if self._ipc is None or pos is None:
            return
        self._check()
        real = self._cursor()
        x, y = real or pos
        if not self._typing:
            self._guard_input(x, y)
        if abs(x - pos[0]) > DRIFT_TOLERANCE or abs(y - pos[1]) > DRIFT_TOLERANCE:
            self._latch_pause(f"mouse moved by someone else (cursor at {x:.0f},{y:.0f}, expected {pos[0]},{pos[1]})")
            raise WaylandInterrupted("pause", self._pause_reason)

    # -- actions -----------------------------------------------------------

    @staticmethod
    def _unit(action: dict, key: str) -> float:
        v = action.get(key)
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not 0.0 <= v <= 1.0:
            raise InvalidAction(f"{key} must be a number between 0 and 1, got {v!r}")
        return float(v)

    def _parse(self, action: dict) -> tuple:
        """Validate everything up front so a bad action sends no input at all."""
        if not isinstance(action, dict):
            raise InvalidAction("action must be a dict")
        kind = action.get("kind")
        if kind not in ACTION_KINDS:
            raise InvalidAction(f"unknown action kind {kind!r}; expected one of {', '.join(ACTION_KINDS)}")
        if kind in ("move", "click", "doubleClick", "rightClick"):
            return kind, (self._unit(action, "x"), self._unit(action, "y"))
        if kind == "drag":
            return kind, (self._unit(action, "x"), self._unit(action, "y")), (
                self._unit(action, "toX"), self._unit(action, "toY"))
        if kind == "scroll":
            dy = action.get("dy")
            if isinstance(dy, bool) or not isinstance(dy, (int, float)) or not math.isfinite(dy):
                raise InvalidAction(f"dy must be a number, got {dy!r}")
            ticks = int(round(dy))
            if ticks == 0 or abs(ticks) > MAX_SCROLL_TICKS:
                raise InvalidAction(f"dy must round to between 1 and {MAX_SCROLL_TICKS} ticks (signed), got {dy!r}")
            return kind, (self._unit(action, "x"), self._unit(action, "y")), ticks
        if kind == "type":
            text = action.get("text")
            if not isinstance(text, str):
                raise InvalidAction("type needs a string 'text'")
            from .wl_input import MAX_TYPE_CHARS
            from .wl_keys import char_key

            if len(text) > MAX_TYPE_CHARS:
                raise InvalidAction(f"text is {len(text)} characters; the limit per action is {MAX_TYPE_CHARS}")
            try:
                for c in text:
                    char_key(c)
            except WaylandError as e:
                raise InvalidAction(str(e)) from e
            return kind, text
        keys = action.get("keys")
        if not isinstance(keys, list) or not keys or not all(isinstance(k, str) and k for k in keys):
            raise InvalidAction("key needs a non-empty list of key names, e.g. ['Control', 'a']")
        try:
            return kind, [resolve_key(k) for k in keys]
        except WaylandError as e:
            raise InvalidAction(str(e)) from e

    def _run(self, plan: tuple, layout: Layout) -> None:
        kind = plan[0]
        if self._ipc and not self._typing:
            self._ipc.guard_input(*layout.locate(*plan[1]))
            if kind == "drag":
                # Letting go early would drop the item wherever the pointer is.
                (x, y), (to_x, to_y) = layout.locate(*plan[1]), layout.locate(*plan[2])
                for step in range(1, DRAG_CHECKS + 1):
                    self._ipc.guard_input(x + (to_x - x) * step / DRAG_CHECKS, y + (to_y - y) * step / DRAG_CHECKS)
        if kind in ("move", "click", "doubleClick", "rightClick"):
            gx, gy = layout.locate(*plan[1])
            self._pointer.move(layout, gx, gy)
            if kind == "move":
                return
            self._sleep(0.02)
            if kind == "click":
                self._pointer.click(BTN_LEFT)
            elif kind == "rightClick":
                self._pointer.click(BTN_RIGHT)
            else:
                self._pointer.double_click()
        elif kind == "drag":
            start, end = layout.locate(*plan[1]), layout.locate(*plan[2])
            self._pointer.drag(layout, start, end)
        elif kind == "scroll":
            gx, gy = layout.locate(*plan[1])
            self._pointer.move(layout, gx, gy)
            self._sleep(0.02)
            self._pointer.scroll(plan[2])
        elif kind == "type":
            self._keyboard.type_text(plan[1], self._quiet)
        else:
            self._keyboard.chord(plan[1])

    # -- teardown ----------------------------------------------------------

    def _teardown(self) -> None:
        self._closed = True
        self._acting = True
        for part in reversed(self._parts):
            try:
                part.destroy() if hasattr(part, "destroy") else part.close()
            except Exception:  # best effort: never leave a half-closed backend
                pass
        try:
            self.conn.roundtrip(1.0)
        except WaylandError:
            pass
        self.conn.close()
        self._parts = []


def diagnose() -> list[tuple[str, bool, str]]:
    """Read-only setup check: (name, ok, detail). Sends no input and opens no dialog."""
    try:
        conn = Connection()
    except WaylandError as e:
        return [("wayland socket", False, str(e))]
    rows = [("wayland socket", True, "connected")]
    missing = [g for g in REQUIRED_GLOBALS if not conn.has_global(g)]
    if not missing:
        ipc = wl_guard.detect(conn)
        rows.append(("wlroots protocols", True, "all offered"))
        rows.append(("window list", ipc is not None, ipc.path if ipc else "none"))
        stop = "Esc" if isinstance(ipc, SwayIPC) or isinstance(ipc, HyprIPC) and ipc.lua else \
            "Ctrl+Alt+Esc" if isinstance(ipc, HyprIPC) else "touching the mouse or keyboard"
    else:
        relative = portal.relative_of_mutter()
        rows.append(("wlroots protocols", bool(relative) or portal.offered(), f"not needed, uses {relative or 'the desktop portal'}"))
        stop = "touching the mouse or keyboard"
    conn.close()
    rows.append(("stop", rows[-1][1], f"{stop}, checked when a session starts"))
    return rows


def main() -> int:
    rows = diagnose()
    for name, ok, detail in rows:
        print(f"[{'ok' if ok else '--'}] {name}: {detail}")
    return 0 if all(ok for _, ok, _ in rows) else 1


if __name__ == "__main__":
    raise SystemExit(main())
