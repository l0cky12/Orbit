"""Key names -> keysyms, and the synthetic XKB keymap uploaded to the compositor.

The virtual keyboard has no physical layout. We upload our own keymap in which
every keysym we need sits on its own single-level key, so typed text comes out
right whatever layout the user's real keyboard has. Well-known keys sit at their
usual evdev positions; everything else is allocated from a free pool.
Modifiers are applied with explicit `modifiers` requests (as wtype does).
"""

from __future__ import annotations

import ctypes
import ctypes.util
from dataclasses import dataclass

from .wl_wire import WaylandError, WaylandUnsupported

# Real modifier bit values, fixed by XKB: Shift, Lock, Control, Mod1..Mod5.
SHIFT, CONTROL, ALT, SUPER, LEVEL3 = 0x1, 0x4, 0x8, 0x40, 0x80

# user-facing modifier name (lower-case) -> canonical keysym name
MODIFIER_ALIASES = {
    "shift": "Shift_L", "control": "Control_L", "ctrl": "Control_L",
    "alt": "Alt_L", "option": "Alt_L", "super": "Super_L", "win": "Super_L",
    "windows": "Super_L", "cmd": "Super_L", "command": "Super_L", "logo": "Super_L",
    "altgr": "ISO_Level3_Shift",
}
MODIFIER_MASK = {
    "Shift_L": SHIFT, "Shift_R": SHIFT, "Control_L": CONTROL, "Control_R": CONTROL,
    "Alt_L": ALT, "Alt_R": ALT, "Super_L": SUPER, "Super_R": SUPER,
    "ISO_Level3_Shift": LEVEL3,
}
# Keys whose effect depends on lock state we do not model: refuse, never no-op.
UNSUPPORTED_KEYS = {"Caps_Lock", "Num_Lock", "Scroll_Lock", "Shift_Lock"}

# name -> keysym value
NAMED = {
    "Return": 0xFF0D, "Enter": 0xFF0D, "KP_Enter": 0xFF8D, "Escape": 0xFF1B, "Esc": 0xFF1B,
    "Tab": 0xFF09, "ISO_Left_Tab": 0xFE20, "BackSpace": 0xFF08, "Delete": 0xFFFF,
    "Insert": 0xFF63, "Home": 0xFF50, "End": 0xFF57, "Left": 0xFF51, "Up": 0xFF52,
    "Right": 0xFF53, "Down": 0xFF54, "Page_Up": 0xFF55, "Prior": 0xFF55,
    "Page_Down": 0xFF56, "Next": 0xFF56, "space": 0x20, "Menu": 0xFF67,
    "Print": 0xFF61, "Pause": 0xFF13, "Shift_L": 0xFFE1, "Shift_R": 0xFFE2,
    "Control_L": 0xFFE3, "Control_R": 0xFFE4, "Alt_L": 0xFFE9, "Alt_R": 0xFFEA,
    "Super_L": 0xFFEB, "Super_R": 0xFFEC, "ISO_Level3_Shift": 0xFE03,
    **{f"F{i}": 0xFFBD + i for i in range(1, 36)},
}
_ALIAS_CASE = {k.lower(): k for k in NAMED}

# Standard US-QWERTY evdev codes for unshifted keysyms (so scancode-based apps
# see familiar codes for the common case).
_EVDEV = {"Escape": 1, "minus": 12, "equal": 13, "BackSpace": 14, "Tab": 15,
          "bracketleft": 26, "bracketright": 27, "Return": 28, "Control_L": 29,
          "semicolon": 39, "apostrophe": 40, "grave": 41, "Shift_L": 42,
          "backslash": 43, "comma": 51, "period": 52, "slash": 53, "Shift_R": 54,
          "Alt_L": 56, "space": 57, "F11": 87, "F12": 88, "Control_R": 97,
          "Print": 99, "Alt_R": 100, "Home": 102, "Up": 103, "Page_Up": 104,
          "Left": 105, "Right": 106, "End": 107, "Down": 108, "Page_Down": 109,
          "Insert": 110, "Delete": 111, "Pause": 119, "Super_L": 125,
          "Super_R": 126, "Menu": 127}
for _i, _c in enumerate("1234567890"):
    _EVDEV[_c] = 2 + _i
for _i, _c in enumerate("qwertyuiop"):
    _EVDEV[_c] = 16 + _i
for _i, _c in enumerate("asdfghjkl"):
    _EVDEV[_c] = 30 + _i
for _i, _c in enumerate("zxcvbnm"):
    _EVDEV[_c] = 44 + _i
for _i in range(1, 11):
    _EVDEV[f"F{_i}"] = 58 + _i
_EVDEV_NAME_BY_CHAR = {"-": "minus", "=": "equal", "[": "bracketleft", "]": "bracketright",
                       ";": "semicolon", "'": "apostrophe", "`": "grave", "\\": "backslash",
                       ",": "comma", ".": "period", "/": "slash", " ": "space"}


@dataclass(frozen=True)
class Key:
    sym: int       # keysym value
    name: str      # identity; also how well-known keys find their evdev code
    mask: int = 0  # modifier bit if this is a modifier key
    xkb: str = ""  # symbol text emitted into the keymap (defaults to name)

    @property
    def symbol(self) -> str:
        return self.xkb or self.name


_xkb = None


def _libxkb():
    global _xkb
    if _xkb is None:
        path = ctypes.util.find_library("xkbcommon")
        _xkb = ctypes.CDLL(path) if path else False
        if _xkb:
            _xkb.xkb_keysym_from_name.argtypes = [ctypes.c_char_p, ctypes.c_int]
            _xkb.xkb_keysym_from_name.restype = ctypes.c_uint32
            _xkb.xkb_keysym_get_name.argtypes = [ctypes.c_uint32, ctypes.c_char_p, ctypes.c_size_t]
            _xkb.xkb_keysym_get_name.restype = ctypes.c_int
    return _xkb or None


def char_key(ch: str) -> Key:
    cp = ord(ch)
    if ch in "\r\n":
        return Key(NAMED["Return"], "Return")
    if ch == "\t":
        return Key(NAMED["Tab"], "Tab")
    if cp < 0x20 or 0x7F <= cp < 0xA0:
        raise WaylandError(f"cannot type control character U+{cp:04X}")
    sym = cp if cp < 0x100 else 0x01000000 | cp
    name = _EVDEV_NAME_BY_CHAR.get(ch, ch)
    # UXXXX names are accepted by xkb for every printable code point.
    xkb = "space" if ch == " " else ch if ch.isascii() and ch.isalpha() else f"U{cp:04X}"
    return Key(sym, name, 0, xkb)


def resolve_key(token: str) -> Key:
    """Map a user key name ('Control', 'a', 'Return', 'XF86AudioPlay') to a Key."""
    if not isinstance(token, str) or not token:
        raise WaylandError(f"invalid key name {token!r}")
    canon = MODIFIER_ALIASES.get(token.lower())
    if canon is None and token in NAMED:
        canon = token
    elif canon is None and token.lower() in _ALIAS_CASE:
        canon = _ALIAS_CASE[token.lower()]
    if canon in UNSUPPORTED_KEYS or token in UNSUPPORTED_KEYS:
        raise WaylandUnsupported(f"{token}: lock keys are not supported")
    if canon is not None:
        name = {"Enter": "Return", "Esc": "Escape", "Prior": "Page_Up", "Next": "Page_Down"}.get(canon, canon)
        return Key(NAMED[canon], name, MODIFIER_MASK.get(name, 0))
    if len(token) == 1:
        return char_key(token)
    lib = _libxkb()
    if lib:
        for flags in (0, 1):  # exact, then case-insensitive
            sym = lib.xkb_keysym_from_name(token.encode(), flags)
            if sym:
                if token.split("_")[0] in UNSUPPORTED_KEYS or token in UNSUPPORTED_KEYS:
                    raise WaylandUnsupported(f"{token}: lock keys are not supported")
                buf = ctypes.create_string_buffer(64)
                n = lib.xkb_keysym_get_name(sym, buf, 64)
                name = buf.value.decode() if n > 0 else token
                if name in UNSUPPORTED_KEYS:
                    raise WaylandUnsupported(f"{name}: lock keys are not supported")
                return Key(sym, name, MODIFIER_MASK.get(name, 0))
    raise WaylandError(f"unknown key name {token!r}")


POOL = [c for c in range(8, 248) if c not in set(_EVDEV.values())]


class Keymap:
    """Tracks which keysym lives on which evdev key; renders the XKB text."""

    def __init__(self) -> None:
        self.keys: dict[str, tuple[int, Key]] = {}  # name -> (evdev code, key)
        self.free = list(POOL)

    def ensure(self, keys: list[Key]) -> bool:
        """Make sure every key has an evdev code. True if the keymap changed."""
        new = {k.name: k for k in keys if k.name not in self.keys}
        if not new:
            return False
        need = sum(1 for n in new if n not in _EVDEV)
        if need > len(self.free):  # pool exhausted: keep only what this call needs
            wanted = {k.name for k in keys}
            self.keys = {n: v for n, v in self.keys.items() if n in _EVDEV or n in wanted}
            self.free = [c for c in POOL if c not in {v[0] for v in self.keys.values()}]
            new = {k.name: k for k in keys if k.name not in self.keys}
        for name, key in new.items():
            code = _EVDEV.get(name)
            if code is None:
                code = self.free.pop(0)
            self.keys[name] = (code, key)
        return True

    def code(self, key: Key) -> int:
        return self.keys[key.name][0]

    def render(self) -> bytes:
        entries = sorted(self.keys.values(), key=lambda v: v[0])
        keycodes = "\n".join(f"    <I{c}> = {c + 8};" for c, _ in entries)
        symbols = "\n".join(
            f'    key <I{c}> {{ type = "ONE_LEVEL", symbols[Group1] = [ {k.symbol} ] }};'
            for c, k in entries
        )
        text = f"""xkb_keymap {{
  xkb_keycodes "wl" {{
    minimum = 8;
    maximum = 255;
{keycodes}
  }};
  xkb_types "wl" {{
    type "ONE_LEVEL" {{
      modifiers = none;
      map[None] = Level1;
      level_name[Level1] = "Any";
    }};
  }};
  xkb_compatibility "wl" {{
  }};
  xkb_symbols "wl" {{
{symbols}
  }};
}};
"""
        return text.encode() + b"\0"
