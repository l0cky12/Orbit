"""Linux/X11 computer-use backend: observe and operate the desktop or one app window.

    windows() -> [{"id": "0x600025", "title": "..."}]
    with X11(window=None) as x:        # None: whole desktop. "0x600025": that window only.
        img = x.capture()              # PIL RGB image
        x.perform({"kind": "click", "x": 0.5, "y": 0.5})
        x.interrupted()                # None | "pause" | "stop"; x.reset() clears "pause"

Everything runs on the caller's thread. There are no helper threads.

Desktop scope
    XTEST input on a separate master pointer and the shared keyboard: smooth pointer moves, clicks,
    drags, scroll ticks, typed text and key chords. The capture is the whole root window, so
    it covers every monitor.

Window scope
    The capture is the window's own off-screen pixmap (XComposite), so other windows on top of
    it do not show. Without XComposite the capture fails unless the window is fully visible.
    Input is only XSendEvent to the selected window (or one of its child windows). XTEST is
    never used, so the real pointer, the real focus and every other window are untouched, and
    the window manager never sees the input. Refused (X11Error) instead of degraded:
      - pointer actions on a window that listens for no core pointer events (GTK3/GTK4/Qt5
        read XInput2, which XSendEvent cannot carry);
      - characters that are not on the current keyboard map (no global remap in this scope);
      - Super/Hyper/XF86 keys, which only the window manager or the system would act on.
    Actions are rejected when the window is gone, not viewable, no longer the window that was
    selected (pid/WM_CLASS changed), or resized since the last capture().

Never act on Skydocked's own windows (approvals)
    The contract is enforced here, in front of every input event, by looking at the X
    windows. A window is "protected" if any of these holds:
      - its _NET_WM_PID is this process or one of its ancestors (the sidecar runs inside Skydocked);
      - its WM_CLASS or title contains "orbit" or "skydocked" (case-insensitive);
      - it matches the `protected` argument or the ORBIT_X11_PROTECTED environment variable
        (comma separated: a pid number, a window id such as 0x600025, or a text that is
        matched against WM_CLASS and title);
      - it is transient for a protected window.
    Desktop scope: a pointer action is refused when the topmost window at the target is
    protected, both before the move and again right before every button press; every key press
    is refused when the window that has the keyboard focus is protected. A protected window
    never appears in windows() and can never be selected. Window scope sends nothing to any
    other window. The parent must make sure every approval window of Skydocked matches one of the
    rules above, and approvals must never rely on a surface that X11 cannot see.

Interruption
    "stop": the global Ctrl+Alt+Escape, always. Sticky for the life of the object.
    "pause": the first real pointer movement, button press or key press that this backend did
    not inject, even while the model is thinking. Only reset() clears it.
    With ignore_motion (hands-free), moving the pointer does not count. Holding a
    mouse button, Shift, Ctrl, Alt or Super does, and so does letting go, even after reset().
    Events come from XInput2 raw events, so nothing is grabbed and no other client is
    disturbed. The XTEST device is shared by every injector, so input from another XTEST client
    counts as an intervention too: a key or button that this backend did not inject, or the
    pointer being somewhere other than where this backend last put it.
    In window scope, pointer and key events only pause when they can reach the selected window
    (pointer over it, focus inside it); the stop shortcut is global.
    perform() raises X11Interrupted when interrupted before or during an action, after it
    released every button and key it holds.
"""

from __future__ import annotations

import math
import os
import re
import struct
import time
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional

from PIL import Image
from Xlib import X, XK, Xatom, error as xerror, protocol
from Xlib import display as xdisplay
from Xlib.ext import composite as xcomposite
from Xlib.ext import shape, xinput, xtest

if __package__:
    from . import overlay
    from .x11_pointer import Pointer
else:
    import overlay
    from x11_pointer import Pointer

__all__ = ["X11", "X11Error", "X11Interrupted", "windows"]

XK.load_keysym_group("xf86")

MAX_TEXT = 2000
MAX_SCROLL_TICKS = 200
PROTECTED_ENV = "ORBIT_X11_PROTECTED"
DEFAULT_PROTECTED_TEXT = ("orbit", "skydocked")
POINTER_TOLERANCE = 3
CHORD_GRACE = 0.3  # seconds a held Ctrl/Alt may still grow into the stop chord
STEP_SECONDS = 0.008
HIDDEN_WINDOW_TYPES = (
    "DESKTOP",
    "DOCK",
    "TOOLTIP",
    "NOTIFICATION",
    "COMBO",
    "DND",
    "DROPDOWN_MENU",
    "POPUP_MENU",
)

_RAW_KEY_PRESS, _RAW_KEY_RELEASE = xinput.RawKeyPress, xinput.RawKeyRelease
_RAW_BUTTON_PRESS, _RAW_BUTTON_RELEASE = xinput.RawButtonPress, xinput.RawButtonRelease
_RAW_MOTION = xinput.RawMotion
_RAW_MASK = (
    xinput.RawKeyPressMask
    | xinput.RawKeyReleaseMask
    | xinput.RawButtonPressMask
    | xinput.RawButtonReleaseMask
    | xinput.RawMotionMask
)
_GENERIC_EVENT = 35

_ALIASES = {
    "control": "Control_L",
    "ctrl": "Control_L",
    "alt": "Alt_L",
    "shift": "Shift_L",
    "super": "Super_L",
}
_CTRL = {"Control_L", "Control_R"}
_ALT = {"Alt_L", "Alt_R", "Meta_L", "Meta_R"}
_SHIFT = {"Shift_L", "Shift_R"}
_SERVER_KEYS = re.compile(r"^XF86|^Terminate_Server$")  # VT switch, server grab/terminate
_WM_ONLY = re.compile(r"^(Super|Hyper)_[LR]$")

_KINDS: dict[str, tuple[str, ...]] = {
    "move": ("x", "y"),
    "click": ("x", "y"),
    "doubleClick": ("x", "y"),
    "rightClick": ("x", "y"),
    "drag": ("x", "y", "toX", "toY"),
    "scroll": ("x", "y", "dy"),
    "type": ("text",),
    "key": ("keys",),
}
_BUTTON_OF_KIND = {"click": 1, "doubleClick": 1, "rightClick": 3}


class X11Error(RuntimeError):
    """The action or capture was refused or failed. No input is left held."""


class X11Interrupted(X11Error):
    """The user interrupted. `reason` is "pause" or "stop"."""

    def __init__(self, reason: str):
        super().__init__(f"interrupted: {reason}")
        self.reason = reason


# --------------------------------------------------------------------------- actions


@dataclass(frozen=True)
class _Action:
    kind: str
    x: float = 0.0
    y: float = 0.0
    to_x: float = 0.0
    to_y: float = 0.0
    dy: int = 0
    text: str = ""
    keys: tuple[str, ...] = field(default_factory=tuple)


def _unit(action: dict, name: str) -> float:
    v = action[name]
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise X11Error(f"{name} must be a number from 0 to 1")
    if not 0.0 <= v <= 1.0:
        raise X11Error(f"{name}={v} is outside 0..1")
    return float(v)


def canonical_key(name: Any) -> str:
    if not isinstance(name, str) or not name:
        raise X11Error(f"invalid key {name!r}")
    name = _ALIASES.get(name.lower(), name)
    if XK.string_to_keysym(name) == 0 and _char_keysym(name) == 0:
        raise X11Error(f"unknown key {name!r}")
    return name


def keysym_of(name: str) -> int:
    return XK.string_to_keysym(name) or _char_keysym(name)


def _text_keysym(ch: str) -> int:
    return {"\n": 0xFF0D, "\t": 0xFF09}.get(ch) or _char_keysym(ch)


def _char_keysym(ch: str) -> int:
    if len(ch) != 1:
        return 0
    cp = ord(ch)
    return cp if 0x20 <= cp <= 0x7E or 0xA0 <= cp <= 0xFF else 0x01000000 + cp


def _parse_action(action: Any) -> _Action:
    if not isinstance(action, dict):
        raise X11Error("action must be a dict")
    kind = action.get("kind")
    if kind not in _KINDS:
        raise X11Error(f"unsupported action kind {kind!r}")
    extra = set(action) - set(_KINDS[kind]) - {"kind"}
    missing = [f for f in _KINDS[kind] if f not in action]
    if extra or missing:
        raise X11Error(f"{kind}: unexpected fields {sorted(extra)} / missing fields {missing}")
    if kind == "type":
        text = action["text"]
        if not isinstance(text, str) or not text:
            raise X11Error("type: text must be a non-empty string")
        if len(text) > MAX_TEXT:
            raise X11Error(f"type: text is longer than {MAX_TEXT} characters")
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        if any(ord(c) < 0x20 and c not in "\n\t" or ord(c) == 0x7F for c in text):
            raise X11Error("type: control characters other than newline and tab")
        return _Action(kind, text=text)
    if kind == "key":
        keys = action["keys"]
        if not isinstance(keys, (list, tuple)) or not 1 <= len(keys) <= 8:
            raise X11Error("key: keys must be a list of 1 to 8 key names")
        names = tuple(canonical_key(k) for k in keys)
        server_keys = [n for n in names if _SERVER_KEYS.match(n)]
        if server_keys:
            raise X11Error(f"key: {server_keys[0]} acts on the X server or the console, not an app")
        if (
            names.count("Escape")
            and any(n in _CTRL for n in names)
            and any(n in _ALT for n in names)
        ):
            raise X11Error("key: Ctrl+Alt+Escape is the user's stop shortcut")
        return _Action(kind, keys=names)
    x, y = _unit(action, "x"), _unit(action, "y")
    if kind == "drag":
        return _Action(kind, x, y, _unit(action, "toX"), _unit(action, "toY"))
    if kind == "scroll":
        dy = action["dy"]
        if isinstance(dy, bool) or not isinstance(dy, (int, float)) or not math.isfinite(dy):
            raise X11Error("scroll: dy must be a whole number of ticks")
        if dy != int(dy) or dy == 0 or abs(dy) > MAX_SCROLL_TICKS:
            raise X11Error(f"scroll: dy must be a non-zero integer up to {MAX_SCROLL_TICKS}")
        return _Action(kind, x, y, dy=int(dy))
    return _Action(kind, x, y)


# --------------------------------------------------------------------------- X helpers


def _open(display: Optional[str]) -> xdisplay.Display:
    try:
        return xdisplay.Display(display)
    except (xerror.DisplayError, OSError) as e:
        raise X11Error(f"cannot open X display {display or os.environ.get('DISPLAY')!r}: {e}")


class _Atoms:
    def __init__(self, d: xdisplay.Display):
        self._d, self._c = d, {}

    def __call__(self, name: str) -> int:
        if name not in self._c:
            self._c[name] = self._d.intern_atom(name)
        return self._c[name]


def _try(fn, *a, default=None, **k):
    try:
        return fn(*a, **k)
    except (xerror.XError, xerror.ConnectionClosedError):
        return default


def _prop(win, atom: int, kind=X.AnyPropertyType):
    p = _try(win.get_full_property, atom, kind)
    return None if p is None else p.value


def _text(value) -> str:
    if isinstance(value, (bytes, bytearray)):
        return bytes(value).decode("utf-8", "replace")
    if isinstance(value, (list, tuple)):
        return " ".join(_text(v) for v in value)
    return str(value)


def _title(win, atoms: _Atoms) -> str:
    v = _prop(win, atoms("_NET_WM_NAME"))
    if v is None or len(v) == 0:
        v = _prop(win, Xatom.WM_NAME)
    return _text(v) if v is not None else ""


def _pid(win, atoms: _Atoms) -> Optional[int]:
    v = _prop(win, atoms("_NET_WM_PID"), Xatom.CARDINAL)
    return int(v[0]) if v is not None and len(v) else None


def _wm_class(win) -> tuple[str, ...]:
    v = _try(win.get_wm_class)
    return tuple(v) if v else ()


def _parent(win):
    t = _try(win.query_tree)
    return t.parent if t is not None and t.parent else None


def _own_pids() -> set[int]:
    pids, pid = set(), os.getpid()
    while pid > 1 and pid not in pids:
        pids.add(pid)
        try:
            with open(f"/proc/{pid}/stat", "rb") as f:
                pid = int(f.read().rsplit(b")", 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            break
    return pids


class _Protection:
    """Decides which windows must never receive input (Skydocked's own windows)."""

    def __init__(self, d: xdisplay.Display, atoms: _Atoms, extra: Iterable[Any] = ()):
        self.d, self.atoms = d, atoms
        self.pids = _own_pids()
        self.ids: set[int] = set()
        self.texts = set(DEFAULT_PROTECTED_TEXT)
        tokens = list(extra)
        tokens += [t for t in os.environ.get(PROTECTED_ENV, "").split(",") if t.strip()]
        for t in tokens:
            if isinstance(t, int) and not isinstance(t, bool):
                self.pids.add(t)
                continue
            t = str(t).strip()
            if t.isdigit():
                self.pids.add(int(t))
            elif re.fullmatch(r"0[xX][0-9a-fA-F]+", t):
                self.ids.add(int(t, 16))
            elif t:
                self.texts.add(t.lower())

    def _one(self, win) -> Optional[str]:
        if win.id in self.ids:
            return f"window {win.id:#x} is protected"
        pid = _pid(win, self.atoms)
        if pid in self.pids:
            return f"window {win.id:#x} belongs to process {pid}"
        hay = [s.lower() for s in _wm_class(win)] + [_title(win, self.atoms).lower()]
        for needle in self.texts:
            if any(needle in h for h in hay):
                return f"window {win.id:#x} matches protected text {needle!r}"
        return None

    def reason(self, win, root, depth: int = 0) -> Optional[str]:
        """Why `win` (any window, also a frame or a child) is protected, or None."""
        chain, cur = [win], win
        while True:
            p = _parent(cur)
            if p is None or p.id == root.id:
                break
            chain.append(p)
            cur = p
        seen = {w.id for w in chain}
        found = chain + [c for c in _clients_in(chain[-1], self.atoms) if c.id not in seen]
        for w in found:
            r = self._one(w)
            if r:
                return r
            owner = _prop(w, Xatom.WM_TRANSIENT_FOR)
            if owner is not None and len(owner) and depth < 3:
                r = self.reason(self.d.create_resource_object("window", int(owner[0])), root, depth + 1)
                if r:
                    return f"{w.id:#x} is transient for a protected window ({r})"
        return None


def _clients_in(top, atoms: _Atoms) -> list:
    """Client windows inside a window manager frame (WM_STATE bearers), else its children."""
    wm_state = atoms("WM_STATE")
    out, level = [], [top]
    for _ in range(3):
        nxt = []
        for w in level:
            t = _try(w.query_tree)
            for c in (t.children if t is not None else []):
                nxt.append(c)
                if _prop(c, wm_state) is not None:
                    out.append(c)
        level = nxt
        if out:
            return out
    t = _try(top.query_tree)
    return list(t.children) if t is not None else []


def _viewable(win) -> bool:
    a = _try(win.get_attributes)
    return a is not None and a.map_state == X.IsViewable and a.win_class != X.InputOnly


def _top_level_clients(d: xdisplay.Display, atoms: _Atoms) -> list:
    root = d.screen().root
    ids = _prop(root, atoms("_NET_CLIENT_LIST"), Xatom.WINDOW)
    if ids is not None and len(ids):
        return [d.create_resource_object("window", int(i)) for i in ids]
    wm_state = atoms("WM_STATE")
    found = []
    for child in root.query_tree().children:
        if not _viewable(child):
            continue
        inner = [c for c in [child, *_clients_in(child, atoms)] if _prop(c, wm_state) is not None]
        found.extend(inner[:1] or [child])
    return found


def _selectable(d, atoms, prot: _Protection) -> list[tuple[Any, str]]:
    root = d.screen().root
    hidden = {atoms(f"_NET_WM_WINDOW_TYPE_{n}") for n in HIDDEN_WINDOW_TYPES}
    out = []
    for w in _top_level_clients(d, atoms):
        if not _viewable(w):
            continue
        g = _try(w.get_geometry)
        if g is None or g.width < 2 or g.height < 2:
            continue
        types = _prop(w, atoms("_NET_WM_WINDOW_TYPE"), Xatom.ATOM)
        if types is not None and hidden.intersection(types):
            continue
        if prot.reason(w, root):
            continue
        out.append((w, _title(w, atoms)))
    return out


def windows(display: Optional[str] = None, protected: Iterable[Any] = ()) -> list[dict]:
    """Visible top-level application windows, without Skydocked's own protected windows."""
    d = _open(display)
    try:
        atoms = _Atoms(d)
        sel = _selectable(d, atoms, _Protection(d, atoms, protected))
        return [{"id": f"{w.id:#x}", "title": t} for w, t in sel]
    finally:
        d.close()


# --------------------------------------------------------------------------- backend


class X11:
    def __init__(
        self,
        window: Optional[str] = None,
        *,
        display: Optional[str] = None,
        protected: Iterable[Any] = (),
    ):
        self.d = _open(display)
        self.d.set_error_handler(self._on_error)
        self._open = True
        self._errors: list[Any] = []
        self._stop = self._pause = False
        self._expected: Counter = Counter()
        self._button_windows = {}
        self._key_windows = {}
        self._held_buttons: list[int] = []
        self._held_keys: list[int] = []
        self._down_keys: set[int] = set()
        self._scratch: Optional[int] = None
        self._scratch_mapped = False
        self._last_xy: Optional[tuple[int, int]] = None
        self._redirected = False
        self._shot: Optional[tuple[int, int]] = None
        self._target = None
        self._pointer = None
        self._border = None
        self.color = overlay.DEFAULT_COLOR
        # Hands-free: the bot has its own pointer, so moving the user's mouse changes nothing.
        self.ignore_motion = False
        self._user_held = False
        self.controls = None  # The window id of the pill, which stays above the border.
        self._fingerprint: Optional[tuple] = None
        self._expect_xy: Optional[tuple[int, int]] = None
        self._xtest_ids: set[int] = set()
        self._xi_opcode = 0
        try:
            self._setup(window, protected)
        except BaseException:
            self.close()
            raise

    # ------------------------------------------------------------------ setup

    def _setup(self, window: Optional[str], protected: Iterable[Any]) -> None:
        d = self.d
        self.root = d.screen().root
        self.atoms = _Atoms(d)
        self.prot = _Protection(d, self.atoms, protected)
        if not d.has_extension("XInputExtension"):
            raise X11Error("XInput2 is required to detect user intervention")
        v = d.xinput_query_version()
        if v.major_version < 2:
            raise X11Error("XInput2 is required to detect user intervention")
        self._xi_opcode = d.display.get_extension_major("XInputExtension")
        self._refresh_devices()
        self._have_composite = d.has_extension("Composite") and bool(d.composite_query_version())
        self._use_composite = self._have_composite
        if window is None:
            if not d.has_extension("XTEST"):
                raise X11Error("the XTEST extension is required for desktop control")
        else:
            self._select_window(window)
        self.root.xinput_select_events([(xinput.AllMasterDevices, _RAW_MASK)])
        self._sync()
        self._rebaseline()

    def _select_window(self, window: str) -> None:
        try:
            wid = int(str(window).strip(), 0)
        except ValueError:
            raise X11Error(f"invalid window id {window!r}")
        known = {w.id: w for w, _ in _selectable(self.d, self.atoms, self.prot)}
        if wid not in known:
            raise X11Error(f"window {window!r} is not a visible, unprotected top-level window")
        self._target = known[wid]
        self._fingerprint = self._identify(self._target)
        if self._have_composite:
            self._redirect()

    def _identify(self, win) -> tuple:
        return (_pid(win, self.atoms), _wm_class(win))

    def _redirect(self) -> None:
        catch = xerror.CatchError(xerror.BadAccess, xerror.BadMatch)
        self._target.composite_redirect_window(xcomposite.RedirectAutomatic, onerror=catch)
        self.d.sync()
        self._redirected = catch.get_error() is None

    def _refresh_devices(self) -> None:
        ids = set()
        for dev in self.d.xinput_query_device(xinput.AllDevices).devices:
            if "xtest" in _text(dev.name).lower():
                ids.add(dev.deviceid)
        self._xtest_ids = ids

    def _rebaseline(self) -> None:
        self._down_keys = self._keys_down()
        if self._target is None:
            p = self.root.query_pointer()
            self._user_xy = (p.root_x, p.root_y)
            if self._pointer:
                p = self._pointer.root.query_pointer()
            self._expect_xy = (p.root_x, p.root_y)

    def _keys_down(self) -> set[int]:
        out = set()
        for byte_i, byte in enumerate(self.d.query_keymap()):
            for bit in range(8):
                if byte & (1 << bit):
                    out.add(byte_i * 8 + bit)
        return out

    # ------------------------------------------------------------------ errors and events

    def _on_error(self, err, request) -> None:
        self._errors.append(err)

    def _sync(self) -> None:
        self.d.sync()
        self._pump()
        if self._errors:
            err, self._errors = self._errors[0], []
            raise X11Error(f"X error: {err}")

    def _pump(self) -> None:
        d = self.d
        try:
            while d.pending_events():
                ev = d.next_event()
                if ev.type == X.MappingNotify:
                    if ev.request in (X.MappingKeyboard, X.MappingModifier):
                        d.refresh_keyboard_mapping(ev)
                elif ev.type == _GENERIC_EVENT and ev.extension == self._xi_opcode:
                    self._on_xi(ev)
        except xerror.ConnectionClosedError:
            raise X11Error("X connection closed")

    def _on_xi(self, ev) -> None:
        if ev.evtype not in (_RAW_KEY_PRESS, _RAW_KEY_RELEASE, _RAW_BUTTON_PRESS,
                             _RAW_BUTTON_RELEASE, _RAW_MOTION):
            return
        device, _t, detail, source, _n, _flags = struct.unpack_from("=HIIHHI", bytes(ev.data))
        if source not in self._xtest_ids:
            self._refresh_devices()
        injected = source in self._xtest_ids
        et = ev.evtype
        if self._pointer and et in (_RAW_MOTION, _RAW_BUTTON_PRESS, _RAW_BUTTON_RELEASE):
            injected = injected and device == self._pointer.device
        if injected and et != _RAW_MOTION and self._expected[(et, detail)] > 0:
            self._expected[(et, detail)] -= 1
            return
        if et == _RAW_MOTION:
            # Window scope never injects XTEST, so any motion there is foreign;
            # desktop scope sees its own XTEST motion and checks it by position.
            if not self.ignore_motion and (not injected or self._target is not None):
                self._intervention("pointer")
        elif et == _RAW_BUTTON_PRESS:
            self._intervention("pointer")
        elif et == _RAW_KEY_PRESS:
            self._down_keys.add(detail)
            if self._stop_chord():
                self._stop = True
            self._intervention("key")
        elif et == _RAW_KEY_RELEASE:
            self._down_keys.discard(detail)

    def _stop_chord(self) -> bool:
        names = {self._keysym_name(kc) for kc in self._down_keys}
        return "Escape" in names and bool(names & _CTRL) and bool(names & _ALT)

    def _keysym_name(self, keycode: int) -> str:
        ks = self.d.keycode_to_keysym(keycode, 0)
        for name in ("Escape", *_CTRL, *_ALT):
            if XK.string_to_keysym(name) == ks:
                return name
        return ""

    def _intervention(self, kind: str) -> None:
        if self._target is not None and not self._reaches_target(kind):
            return
        self._pause = True

    def _top_of(self, win):
        cur = win
        while True:
            p = _parent(cur)
            if p is None or p.id == self.root.id:
                return cur
            cur = p

    def _reaches_target(self, kind: str) -> bool:
        try:
            if kind == "pointer":
                child = self.root.query_pointer().child
                return bool(child) and child.id == self._top_of(self._target).id
            focus = self.d.get_input_focus().focus
            if isinstance(focus, int):
                return focus == X.PointerRoot and self._reaches_target("pointer")
            cur = focus
            while cur is not None and cur.id != self.root.id:
                if cur.id == self._target.id:
                    return True
                cur = _parent(cur)
            return False
        except xerror.XError:
            return True

    def _check_pointer(self) -> None:
        if self._target is not None or self._expect_xy is None or (self.ignore_motion and not self._pointer):
            return
        p = self.root.query_pointer()
        if self._pointer:
            if not self.ignore_motion and (p.root_x, p.root_y) != self._user_xy:
                self._pause = True
            p = self._pointer.root.query_pointer()
        ex, ey = self._expect_xy
        if abs(p.root_x - ex) > POINTER_TOLERANCE or abs(p.root_y - ey) > POINTER_TOLERANCE:
            self._pause = True

    def interrupted(self) -> Optional[str]:
        if self._stop:
            return "stop"
        if not self._open:
            return None
        try:
            self._pump()
            self._check_pointer()
            if self.ignore_motion:
                # Raw events miss the end of a drag while an app grabs the pointer. A drop counts too.
                held, self._user_held = self._user_held, self._user_holds()
                self._pause |= held or self._user_held
            if self._pause and not self._stop and self._partial_stop_chord():
                # The first keys of Ctrl+Alt+Escape look like an ordinary
                # intervention; give the chord a moment to complete so stop wins.
                end = time.monotonic() + CHORD_GRACE
                while not self._stop and time.monotonic() < end and self._partial_stop_chord():
                    time.sleep(0.01)
                    self._pump()
        except (xerror.XError, X11Error):
            pass
        return "stop" if self._stop else ("pause" if self._pause else None)

    def _user_holds(self) -> bool:
        """A button or modifier is down. Caps Lock and Num Lock stay in the mask, so they do not count."""
        mask = self.root.query_pointer().mask
        keys = 0 if self._held_keys else X.ShiftMask | X.ControlMask | X.Mod1Mask | X.Mod4Mask
        return bool(mask & (keys | X.Button1Mask | X.Button2Mask | X.Button3Mask))

    def _partial_stop_chord(self) -> bool:
        names = {self._keysym_name(kc) for kc in self._down_keys}
        return bool(names & (_CTRL | _ALT))

    def reset(self) -> None:
        if not self._open:
            return
        self._pump()
        self._expected.clear()
        self._pause = False
        self._rebaseline()

    def _check(self) -> None:
        reason = self.interrupted()
        if reason:
            raise X11Interrupted(reason)

    def _sleep(self, seconds: float) -> None:
        end = time.monotonic() + seconds
        while True:
            self._check()
            left = end - time.monotonic()
            if left <= 0:
                return
            time.sleep(min(left, 0.02))

    # ------------------------------------------------------------------ lifecycle

    def __enter__(self) -> "X11":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def close(self) -> None:
        if not getattr(self, "_open", False):
            return
        try:
            self._release_all()
            self._restore_scratch()
            if self._redirected and self._target is not None:
                _try(self._target.composite_unredirect_window, xcomposite.RedirectAutomatic)
            self.d.flush()
        except Exception:
            pass
        finally:
            self._open = False
            try:
                self.d.close()
            except Exception:
                pass
            if self._pointer:
                self._pointer.close()

    def _require_open(self) -> None:
        if not self._open:
            raise X11Error("backend is closed")

    # ------------------------------------------------------------------ capture

    def _geometry(self) -> tuple[int, int]:
        if self._target is None:
            g = self.root.get_geometry()
        else:
            self._validate_target()
            g = self._target.get_geometry()
        return g.width, g.height

    def _validate_target(self) -> None:
        win = self._target
        a = _try(win.get_attributes)
        if a is None:
            raise X11Error("target window no longer exists")
        if a.map_state != X.IsViewable or a.win_class == X.InputOnly:
            raise X11Error("target window is not visible (minimized, hidden or unmapped)")
        if self._identify(win) != self._fingerprint:
            raise X11Error("target window is no longer the window that was selected")
        r = self.prot.reason(win, self.root)
        if r:
            raise X11Error(f"refused: {r}")

    def _start_pointer(self):
        if self._pointer is None:
            self._pointer = Pointer(self.d.get_display_name(), self._on_error, self.color)
            p = self._pointer.root.query_pointer()
            self._expect_xy = (p.root_x, p.root_y)
            self._sync()

    def show_desktop_border(self) -> None:
        if self._target is not None or not self.d.has_extension("SHAPE"):
            raise X11Error("Desktop outline requires X11 SHAPE support.")
        w, h = self._geometry()
        screen = self.d.screen()
        self._compositor_atom = self.atoms(f"_NET_WM_CM_S{self.d.get_default_screen()}")
        visual = next((v.visual_id for depth in screen.allowed_depths if depth.depth == 32
                       for v in depth.visuals if v.visual_class == X.TrueColor), None)
        # Without a compositor, alpha would turn into an opaque band over the desktop.
        self._composited = bool(self.d.get_selection_owner(self._compositor_atom))
        self._glow = self._composited and visual is not None
        attributes = {}
        if self._glow:
            attributes = dict(visual=visual, colormap=self.root.create_colormap(visual, X.AllocNone))
        edge = self.root.create_window(0, 0, w, h, 0, 32 if self._glow else screen.root_depth,
                                       override_redirect=True, border_pixel=0, **attributes)
        edge.shape_rectangles(shape.SO.Set, shape.SK.Input, X.Unsorted, 0, 0, [])
        self._border = edge
        self._resize_border(w, h)
        edge.map()
        self._sync()

    def stack_border(self) -> None:
        """Keep the border over every app and under the pill, so its fade never tints the text."""
        if self.controls is None:
            self._border.raise_window()
            return self._sync()
        for _ in range(10):
            pill = self._top_of(self.d.create_resource_object("window", self.controls))
            catch = xerror.CatchError(xerror.BadMatch, xerror.BadWindow)
            self._border.configure(sibling=pill, stack_mode=X.Below, onerror=catch)
            self._sync()
            if not catch.get_error():
                return
            time.sleep(0.02)  # The window manager was putting the pill in a frame.

    def _resize_border(self, w: int, h: int) -> None:
        width = min(overlay.border_reach((w, h)) if self._glow else 6, w // 2, h // 2)
        bands = [(0, 0, w, width), (0, h - width, w, width), (0, 0, width, h), (w - width, 0, width, h)]
        # Draw once per size. X repaints exposed edges from the background pixmap.
        pixels = self._border.create_pixmap(w, h, 32 if self._glow else self.d.screen().root_depth)
        gc = pixels.create_gc()
        if self._glow:
            # XRender expects premultiplied ARGB.
            image = overlay.border((w, h), self.color).convert("RGBa")
            for left, top, across, down in bands:
                rows = max(1, 200_000 // (across * 4))  # Stay below the X request limit.
                for y in range(top, top + down, rows):
                    end = min(y + rows, top + down)
                    data = image.crop((left, y, left + across, end)).tobytes("raw", "BGRa")
                    pixels.put_image(gc, left, y, across, end - y, X.ZPixmap, 32, 0, data)
        else:
            solid = overlay.rgb(self.color)
            for inset in range(width):
                pale = max(0, inset - 2) * 0.2
                gc.change(foreground=int.from_bytes(bytes(round(v + (255 - v) * pale) for v in solid), "big"))
                pixels.rectangle(gc, inset, inset, w - 2 * inset - 1, h - 2 * inset - 1)
        gc.free()
        self._border.change_attributes(background_pixmap=pixels)
        pixels.free()
        self._border.configure(width=w, height=h)
        self._border.shape_rectangles(shape.SO.Set, shape.SK.Bounding, X.Unsorted, 0, 0, bands)
        self._border.clear_area()
        self._sync()
        self._border_size = (w, h)

    def fade(self, opacity: float) -> None:
        """Fade the border and take the bot's pointer away. The session has ended."""
        if self._pointer:
            self._pointer.close()
            self._pointer = None
        if not self._border:
            return
        if self._glow and opacity > 0:
            self._border.change_property(self.atoms("_NET_WM_WINDOW_OPACITY"), Xatom.CARDINAL, 32,
                                         [round(0xFFFFFFFF * opacity)])
        else:
            self._border.destroy()
            self._border = None
        self.d.flush()

    def capture(self) -> Image.Image:
        self._require_open()
        self._pump()
        if self._target is None:
            w, h = self._geometry()
            if self._border:
                if bool(self.d.get_selection_owner(self._compositor_atom)) != self._composited:
                    self._border.destroy()
                    self.show_desktop_border()
                elif (w, h) != self._border_size:
                    self._resize_border(w, h)
                self.stack_border()
            if self._pointer:
                self._pointer.style()
            img = self._grab(self.root, w, h)
        else:
            self._validate_target()
            g = self._target.get_geometry()
            w, h = g.width, g.height
            img = self._capture_window(w, h, g.border_width)
        self._shot = (w, h)
        return img

    def _capture_window(self, w: int, h: int, border: int) -> Image.Image:
        if self._use_composite:
            catch = xerror.CatchError(xerror.BadMatch, xerror.BadAccess, xerror.BadDrawable)
            pix = self._target.composite_name_window_pixmap(onerror=catch)
            try:
                self.d.sync()
                if catch.get_error() is not None:
                    raise X11Error("cannot read the window's off-screen content (XComposite)")
                pw, ph = w + 2 * border, h + 2 * border
                img = self._grab(pix, pw, ph)
            finally:
                if catch.get_error() is None:
                    pix.free()
            return img.crop((border, border, border + w, border + h)) if border else img
        self._require_unoccluded(w, h, border)
        return self._grab(self._target, w, h)

    def _require_unoccluded(self, w: int, h: int, border: int) -> None:
        top = self._top_of(self._target)
        tg = top.get_geometry()
        rg = self.root.get_geometry()
        if tg.x < 0 or tg.y < 0 or tg.x + tg.width + 2 * tg.border_width > rg.width \
                or tg.y + tg.height + 2 * tg.border_width > rg.height:
            raise X11Error("window is partly off screen and XComposite is unavailable")
        above = False
        for sib in self.root.query_tree().children:
            if sib.id == top.id:
                above = True
                continue
            if not above or not _viewable(sib):
                continue
            sg = sib.get_geometry()
            if (sg.x < tg.x + tg.width + 2 * tg.border_width and tg.x < sg.x + sg.width + 2 * sg.border_width
                    and sg.y < tg.y + tg.height + 2 * tg.border_width
                    and tg.y < sg.y + sg.height + 2 * sg.border_width):
                raise X11Error("window is covered by another window and XComposite is unavailable")

    def _grab(self, drawable, w: int, h: int) -> Image.Image:
        info = self.d.display.info
        try:
            img = drawable.get_image(0, 0, w, h, X.ZPixmap, 0xFFFFFFFF)
        except xerror.XError as e:
            raise X11Error(f"cannot read the image: {e}")
        fmt = {f.depth: f.bits_per_pixel for f in info.pixmap_formats}
        if img.depth not in (24, 32) or fmt.get(img.depth) != 32:
            raise X11Error(f"unsupported pixel format: depth {img.depth}")
        data = bytes(img.data)
        if len(data) != w * h * 4:
            raise X11Error("unexpected image size from the X server")
        order = "BGRX" if info.image_byte_order == X.LSBFirst else "XRGB"
        return Image.frombuffer("RGB", (w, h), data, "raw", order, 0, 1).copy()

    # ------------------------------------------------------------------ perform

    def perform(self, action: dict) -> None:
        self._require_open()
        act = _parse_action(action)
        if self._target is not None:
            self._check_window_keys(act)
        self._check()
        size = self._geometry()
        if self._shot is None and self._target is not None:
            raise X11Error("capture() the window before acting on it")
        if self._shot is not None and size != self._shot:
            raise X11Error(f"stale geometry: captured {self._shot}, now {size}; capture again")
        try:
            self._run(act, size)
            self._sync()
            if self._pointer:
                # Editors can replace the pointer when a click or keystroke changes focus.
                if act.kind in _BUTTON_OF_KIND:
                    self._sleep(0.016)
                self._pointer.style()
        finally:
            self._release_all()
            self._restore_scratch()

    def _check_window_keys(self, act: _Action) -> None:
        if act.kind == "key":
            bad = [k for k in act.keys if _WM_ONLY.match(k)]
            if bad:
                raise X11Error(f"{bad[0]} is a system/window-manager key; refused in window scope")

    def _px(self, v: float, size: int) -> int:
        return min(size - 1, int(v * size))

    def _run(self, act: _Action, size: tuple[int, int]) -> None:
        w, h = size
        k = act.kind
        if k == "type":
            return self._type(act.text)
        if k == "key":
            return self._chord([canonical_key(x) for x in act.keys])
        x, y = self._px(act.x, w), self._px(act.y, h)
        if k == "move":
            self._guard_point(x, y)
            self._move(x, y)
        elif k in _BUTTON_OF_KIND:
            self._guard_point(x, y)
            self._move(x, y)
            for i in range(2 if k == "doubleClick" else 1):
                if i:
                    self._sleep(0.06)
                self._click(_BUTTON_OF_KIND[k])
        elif k == "drag":
            tx, ty = self._px(act.to_x, w), self._px(act.to_y, h)
            self._guard_point(x, y)
            self._guard_point(tx, ty)
            self._move(x, y)
            self._press(1)
            self._sleep(0.05)
            self._move(tx, ty, drag=True)
            self._sleep(0.05)
            self._release(1)
        elif k == "scroll":
            self._guard_point(x, y)
            self._move(x, y)
            button = 5 if act.dy > 0 else 4
            for _ in range(abs(act.dy)):
                self._guard_pointer_now()
                self._press(button)
                self._release(button)
                self._sleep(0.02)

    # ------------------------------------------------------------------ guards

    def require_visible(self, xid: int) -> None:
        """Do not keep working behind a fullscreen client or on another workspace."""
        win = self.d.create_resource_object("window", xid)
        top = self._top_of(win)
        if not _viewable(win):
            raise X11Error("Computer Use controls are hidden. Leave fullscreen and try again.")
        size = win.get_geometry()
        pos = self.root.translate_coords(win, size.width // 2, size.height // 2)
        child = self.root.translate_coords(self.root, pos.x, pos.y).child
        if not child or child.id != top.id:
            raise X11Error("Computer Use controls are covered. Leave fullscreen and try again.")

    def _guard_point(self, x: int, y: int) -> None:
        """Refuse a pointer action whose target is a protected window."""
        if self._target is not None:
            return
        for win in reversed(self.root.query_tree().children):
            # The outline has a desktop-sized bounding box but no input region.
            if win == self._border:
                continue
            a = _try(win.get_attributes)
            if a is None or a.map_state != X.IsViewable:
                continue
            g = _try(win.get_geometry)
            if g is None:
                continue
            bw = g.border_width
            if g.x <= x < g.x + g.width + 2 * bw and g.y <= y < g.y + g.height + 2 * bw:
                r = self.prot.reason(win, self.root)
                if r:
                    raise X11Error(f"refused: pointer target is protected ({r})")
                return

    def _guard_pointer_now(self, *, keyboard=False):
        if self._target is not None:
            return
        root = self.root if keyboard else self._pointer.root
        child = root.query_pointer().child
        if child:
            r = self.prot.reason(child, self.root)
            if r:
                raise X11Error(f"refused: window under the pointer is protected ({r})")
        return child

    def apps(self):
        if self._target is not None:
            return []
        return [((w.id, self._identify(w)), title)
                for w, title in _selectable(self.d, self.atoms, self.prot) if title]

    def focus_app(self, identity):
        self._check()
        if self._target is not None or self._shot != self._geometry() or identity not in dict(self.apps()):
            raise X11Error("The application is no longer available on this desktop.")
        self._request_focus(identity[0])
        self._sleep(0.02)
        if self._pointer:
            self._pointer.style()
        self._sleep(0.1)
        active = _prop(self.root, self.atoms("_NET_ACTIVE_WINDOW"), Xatom.WINDOW)
        if not active or active[0] != identity[0]:
            raise X11Error("The window manager did not activate the requested application.")
        self._guard_focus()

    def _request_focus(self, xid):
        event = protocol.event.ClientMessage(window=xid, client_type=self.atoms("_NET_ACTIVE_WINDOW"),
                                             data=(32, [2, X.CurrentTime, 0, 0, 0]))
        self.root.send_event(event, event_mask=X.SubstructureRedirectMask | X.SubstructureNotifyMask)
        self._sync()
        self._check()

    def _activate(self, top):
        # Some window managers implement click-to-focus only for the primary pointer.
        active = self.atoms("_NET_ACTIVE_WINDOW")
        current = _prop(self.root, active, Xatom.WINDOW)
        if not current or top.get_attributes().override_redirect:
            return
        for win in [top, *_clients_in(top, self.atoms)]:
            if _prop(win, self.atoms("WM_STATE")) is None:
                continue
            if win.id != current[0]:
                self._request_focus(win.id)
                child = self._guard_pointer_now()
                if not child or child.id != top.id:
                    raise X11Error("Window changed while focusing the pointer target.")
            break

    def front(self) -> str:
        """The title of the active window, for the pill."""
        active = _prop(self.root, self.atoms("_NET_ACTIVE_WINDOW"), Xatom.WINDOW)
        if not active:
            return ""
        return _title(self.d.create_resource_object("window", int(active[0])), self.atoms) or ""

    def _guard_focus(self) -> None:
        if self._target is not None:
            return
        focus = self.d.get_input_focus().focus
        if focus == X.PointerRoot:
            return self._guard_pointer_now(keyboard=True)
        if isinstance(focus, int) or focus.id == self.root.id:
            return
        r = self.prot.reason(focus, self.root)
        if r:
            raise X11Error(f"refused: keyboard focus is on a protected window ({r})")

    # ------------------------------------------------------------------ pointer

    def _xtest(self, etype: int, detail: int = 0, x: int = 0, y: int = 0) -> None:
        if etype == X.KeyPress:
            self._expected[(_RAW_KEY_PRESS, detail)] += 1
        elif etype == X.KeyRelease:
            self._expected[(_RAW_KEY_RELEASE, detail)] += 1
        elif etype == X.ButtonPress:
            self._expected[(_RAW_BUTTON_PRESS, detail)] += 1
        elif etype == X.ButtonRelease:
            self._expected[(_RAW_BUTTON_RELEASE, detail)] += 1
        if etype in (X.KeyPress, X.KeyRelease):
            xtest.fake_input(self.d, etype, detail)
        else:
            self._pointer.send(etype, detail, x, y)

    def _move(self, x: int, y: int, drag: bool = False) -> None:
        if self._target is not None:
            return self._send_pointer_move(x, y, drag)
        self._start_pointer()
        p = self._pointer.root.query_pointer()
        sx, sy = p.root_x, p.root_y
        self._check()
        width, height = self._geometry()
        dist = math.hypot(x - sx, y - sy)
        steps = 1 if dist < 2 else max(2, int(min(0.5, 0.08 + dist / 2500) / STEP_SECONDS))
        for i in range(1, steps + 1):
            self._check()
            t = i / steps
            if drag:
                e = overlay.ease(t)
                nx, ny = round(sx + (x - sx) * e), round(sy + (y - sy) * e)
            else:
                nx, ny = overlay.path((sx, sy), (x, y), t)
                nx, ny = max(0, min(width - 1, nx)), max(0, min(height - 1, ny))
            self._xtest(X.MotionNotify, 0, nx, ny)
            self._expect_xy = (nx, ny)
            if steps > 1:
                time.sleep(STEP_SECONDS)
        self._sync()
        self._check()

    def _press(self, button: int) -> None:
        self._check()
        if self._target is not None:
            return self._send_button(button, True)
        child = self._guard_pointer_now()
        if button == 1 and child:
            self._activate(child)
        self._held_buttons.append(button)
        self._xtest(X.ButtonPress, button)
        self._sync()

    def _release(self, button: int) -> None:
        if self._target is not None:
            self._send_button(button, False)
        else:
            self._xtest(X.ButtonRelease, button)
            self._sync()
        if button in self._held_buttons:
            self._held_buttons.remove(button)

    def _click(self, button: int) -> None:
        self._press(button)
        self._sleep(0.04)
        self._release(button)

    # ------------------------------------------------------------------ keyboard

    def _lookup(self, keysym: int) -> Optional[tuple[int, bool]]:
        """(keycode, needs shift) for a keysym on the current map, if it has one."""
        best = None
        for keycode, index in self.d.keysym_to_keycodes(keysym):
            if index == 0:
                return keycode, False
            if index == 1 and best is None:
                best = (keycode, True)
        return best

    def _modifier_masks(self) -> dict[int, int]:
        out = {}
        for i, codes in enumerate(self.d.get_modifier_mapping()):
            for kc in codes:
                if kc:
                    out[kc] = 1 << i
        return out

    def _key(self, keycode: int, down: bool, state: int = 0) -> None:
        if down:
            self._check()
            self._guard_focus()
            self._held_keys.append(keycode)
        if self._target is not None:
            self._send_key(keycode, down, state)
        else:
            self._xtest(X.KeyPress if down else X.KeyRelease, keycode)
            self._sync()
        if not down and keycode in self._held_keys:
            self._held_keys.remove(keycode)

    def _resolve_keys(self, keysyms: Iterable[int]) -> Iterable[tuple[int, bool]]:
        # Window input must fail before the first event. Desktop input may reuse
        # a temporary keycode, so resolve it one key at a time.
        keys = map(self._resolve, keysyms)
        return list(keys) if self._target is not None else keys

    def _shift_code(self) -> int:
        shift = self._lookup(XK.string_to_keysym("Shift_L")) or self._lookup(XK.string_to_keysym("Shift_R"))
        if shift is None:
            raise X11Error("Shift is not on the keyboard map")
        return shift[0]

    def _chord(self, names: list[str]) -> None:
        masks = self._modifier_masks()
        shift_code = self._shift_code()
        has_shift = any(n in _SHIFT for n in names)
        state, pressed = 0, []
        for keycode, shift in self._resolve_keys(keysym_of(name) for name in names):
            if shift and not has_shift:
                self._key(shift_code, True, state)
                pressed.append(shift_code)
                state |= masks.get(shift_code, 0)
            self._key(keycode, True, state)
            pressed.append(keycode)
            state |= masks.get(keycode, 0)
            self._sleep(0.02)
        for keycode in reversed(pressed):
            self._key(keycode, False, state)
            state &= ~masks.get(keycode, 0)

    def _type(self, text: str) -> None:
        shift_code = self._shift_code()
        shift_mask = self._modifier_masks().get(shift_code, 0)
        lock = self.root.query_pointer().mask & X.LockMask
        keys = self._resolve_keys(_text_keysym(ch) for ch in text)
        for ch, (keycode, shift) in zip(text, keys):
            self._check()
            if lock and ch.isascii() and ch.isalpha():
                shift = not shift
            if shift:
                self._key(shift_code, True)
            self._key(keycode, True, shift_mask if shift else 0)
            self._key(keycode, False, shift_mask if shift else 0)
            if shift:
                self._key(shift_code, False, shift_mask)
            self._sleep(0.008)
            if self._pointer:
                self._pointer.style()
            self._restore_scratch()

    def _resolve(self, keysym: int) -> tuple[int, bool]:
        found = self._lookup(keysym)
        if found is not None:
            return found
        if self._target is not None:
            raise X11Error(f"keysym {keysym:#x} is not on the keyboard map; remapping the "
                           "keyboard is global, so it is refused in window scope")
        return self._map_scratch(keysym), False

    def _map_scratch(self, keysym: int) -> int:
        """Temporarily put `keysym` on an unused keycode (desktop scope only)."""
        self._check()
        info = self.d.display.info
        if self._scratch is None:
            for kc in range(info.max_keycode, info.min_keycode - 1, -1):
                if all(self.d.keycode_to_keysym(kc, i) == 0 for i in range(4)):
                    self._scratch = kc
                    break
            else:
                raise X11Error("no spare keycode to type this character")
        self._scratch_mapped = True
        self.d.change_keyboard_mapping(self._scratch, [(keysym, keysym)])
        self._sync()
        self._sleep(0.03)
        return self._scratch

    def _restore_scratch(self) -> None:
        if not self._scratch_mapped or not self._open:
            return
        self._scratch_mapped = False
        time.sleep(0.03)
        self.d.change_keyboard_mapping(self._scratch, [(0, 0)])
        self._sync()

    # ------------------------------------------------------------------ release / window input

    def _release_all(self) -> None:
        for b in list(self._held_buttons):
            try:
                self._release(b)
            except Exception:
                pass
        for kc in list(self._held_keys):
            try:
                self._key(kc, False)
            except Exception:
                pass
        self._key_windows.clear()
        self._button_windows.clear()
        self._held_buttons.clear()
        self._held_keys.clear()
        if self._open:
            try:
                self._sync()
            except Exception:
                pass
            self._expected.clear()

    def _event_fields(self, win, x: int, y: int, state: int) -> dict:
        origin = self.root.translate_coords(win, 0, 0)
        ox, oy = origin.x, origin.y
        return dict(time=X.CurrentTime, root=self.root, window=win, same_screen=1, child=X.NONE,
                    root_x=ox + x, root_y=oy + y, event_x=x, event_y=y, state=state)

    def _send(self, win, event) -> None:
        win.send_event(event, event_mask=X.NoEventMask, propagate=False)

    def _pointer_destination(self, x: int, y: int, mask: int, required: bool = True):
        """The window that would get a pointer event at (x, y) in the target, and local coords.

        Walks down to the deepest child, then up to the first window that listens for the
        event the way X would propagate it. Never leaves the target's own tree.
        """
        path, cur, cx, cy = [(self._target, x, y)], self._target, x, y
        for _ in range(32):
            child = cur.translate_coords(cur, cx, cy).child
            if not child:
                break
            pos = child.translate_coords(cur, cx, cy)
            cur, cx, cy = child, pos.x, pos.y
            path.append((cur, cx, cy))
        for win, wx, wy in reversed(path):
            a = _try(win.get_attributes)
            if a is not None and a.all_event_masks & mask:
                return win, wx, wy
        if not required:
            return None
        raise X11Error("refused: the window does not listen for core pointer events "
                       "(toolkits on XInput2 cannot be driven without XTEST)")

    def _send_pointer_move(self, x: int, y: int, drag: bool) -> None:
        mask = X.ButtonMotionMask | X.PointerMotionMask | X.Button1MotionMask
        steps = 12 if drag else 1
        sx, sy = self._last_xy or (x, y)
        for i in range(1, steps + 1):
            self._check()
            nx, ny = round(sx + (x - sx) * i / steps), round(sy + (y - sy) * i / steps)
            dest = self._pointer_destination(nx, ny, mask, required=False)
            self._last_xy = (nx, ny)
            if dest is not None:  # hover is best effort: nobody listening means nothing to deliver
                win, wx, wy = dest
                state = X.Button1Mask if drag else 0
                self._send(win, protocol.event.MotionNotify(detail=0, **self._event_fields(win, wx, wy, state)))
                self.d.flush()
            if steps > 1:
                time.sleep(STEP_SECONDS)
        self._sync()

    def _send_button(self, button: int, down: bool) -> None:
        x, y = self._last_xy or (0, 0)
        if down:
            win, wx, wy = self._pointer_destination(x, y, X.ButtonPressMask | X.ButtonReleaseMask)
            self._button_windows[button] = win
        else:
            win = self._button_windows[button]
            pos = win.translate_coords(self._target, x, y)
            wx, wy = pos.x, pos.y
        cls = protocol.event.ButtonPress if down else protocol.event.ButtonRelease
        held = X.Button1Mask if button == 1 else X.Button3Mask if button == 3 else 0
        state = 0 if down else held
        if down:
            self._held_buttons.append(button)
        self._send(win, cls(detail=button, **self._event_fields(win, wx, wy, state)))
        self._sync()

    def _send_key(self, keycode: int, down: bool, state: int) -> None:
        win = self._target
        focus = _try(self.d.get_input_focus)
        if focus is not None and not isinstance(focus.focus, int):
            cur = focus.focus
            while cur is not None and cur.id != self.root.id:
                if cur.id == self._target.id:
                    win = focus.focus
                    break
                cur = _parent(cur)
        if down:
            self._key_windows[keycode] = win
        else:
            win = self._key_windows[keycode]
        cls = protocol.event.KeyPress if down else protocol.event.KeyRelease
        self._send(win, cls(detail=keycode, **self._event_fields(win, 1, 1, state)))
        self._sync()
