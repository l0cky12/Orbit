"""Virtual pointer and keyboard (wlr-virtual-pointer, virtual-keyboard).

Both are plain Wayland protocols any same-user client can bind; no uinput, no
root, no input-group membership. Everything that is pressed is tracked so
release_all() can always let go.
"""

from __future__ import annotations

import os
from typing import Callable

from .wl_capture import Layout
from .wl_keys import Key, Keymap, char_key
from .wl_wire import Connection, Proxy, WaylandError, now_ms

_DESTROY_ERRORS = (WaylandError, AttributeError, OSError)

BTN_LEFT, BTN_RIGHT, BTN_MIDDLE = 0x110, 0x111, 0x112
AXIS_VERTICAL = 0
AXIS_SOURCE_WHEEL = 0
SCROLL_PX_PER_TICK = 15.0  # libinput's value for one wheel detent
KEY_HOLD = 0.012
CHAR_DELAY = 0.004
TYPE_CHUNK = 8
MAX_TYPE_CHARS = 5000
MAX_SCROLL_TICKS = 100


class Pointer:
    def __init__(self, conn: Connection, seat: Proxy, sleep: Callable[[float], None], tick: Callable[[], None], dev=None):
        self.conn = conn
        self.mgr = None if dev else conn.bind("zwlr_virtual_pointer_manager_v1", max_version=2)
        self.dev = dev or self.mgr.create_virtual_pointer(seat)
        self.sleep, self.tick = sleep, tick
        self.held: set[int] = set()
        self.pos: tuple[int, int] | None = None  # last global position we set
        # Hooks the owner uses to check the real cursor against what we asked for.
        self.on_moved: Callable[[int, int], None] | None = None
        self.before_press: Callable[[], None] | None = None
        self.listen: Callable[[], None] | None = None  # Called between short groups of events.

    def move(self, layout: Layout, gx: int, gy: int) -> None:
        # Absolute motion is normalised over the whole layout bounding box.
        self.dev.motion_absolute(now_ms(), gx - layout.x, gy - layout.y, layout.w, layout.h)
        self.dev.frame()
        self.pos = (gx, gy)
        if self.on_moved:
            self.on_moved(gx, gy)

    def button(self, code: int, down: bool) -> None:
        if down and self.before_press:
            self.before_press()
        self.dev.button(now_ms(), code, 1 if down else 0)
        self.dev.frame()
        (self.held.add if down else self.held.discard)(code)

    def click(self, code: int = BTN_LEFT) -> None:
        self.button(code, True)
        self.sleep(0.03)
        self.button(code, False)

    def double_click(self) -> None:
        self.click()
        self.sleep(0.06)
        self.click()

    def drag(self, layout: Layout, start: tuple[int, int], end: tuple[int, int]) -> None:
        self.move(layout, *start)
        self.sleep(0.05)
        self.button(BTN_LEFT, True)
        try:
            dist = max(abs(end[0] - start[0]), abs(end[1] - start[1]))
            steps = max(4, min(30, dist // 40))
            for i in range(1, steps + 1):
                self.tick()
                x = start[0] + (end[0] - start[0]) * i // steps
                y = start[1] + (end[1] - start[1]) * i // steps
                self.move(layout, x, y)
                self.sleep(0.012)
                if self.listen and i % 4 == 0:
                    self.listen()
            self.sleep(0.05)
        finally:
            self.button(BTN_LEFT, False)

    def scroll(self, ticks: int) -> None:
        sign = 1 if ticks > 0 else -1
        for i in range(abs(ticks)):
            if self.listen and i and i % 3 == 0:
                self.listen()
            self.tick()
            t = now_ms()
            self.dev.axis_source(AXIS_SOURCE_WHEEL)
            self.dev.axis(t, AXIS_VERTICAL, sign * SCROLL_PX_PER_TICK)
            self.dev.axis_discrete(t, AXIS_VERTICAL, sign * SCROLL_PX_PER_TICK, sign)
            self.dev.frame()
            self.sleep(0.02)

    def release_all(self) -> None:
        for code in list(self.held):
            self.button(code, False)

    def destroy(self) -> None:
        try:
            self.release_all()
            self.dev.destroy()
            if self.mgr:
                self.mgr.destroy()
        except _DESTROY_ERRORS:
            pass


class Keyboard:
    def __init__(self, conn: Connection, seat: Proxy, sleep: Callable[[float], None], tick: Callable[[], None]):
        mgr = conn.bind("zwp_virtual_keyboard_manager_v1", max_version=1)
        self.conn = conn
        self.mgr = mgr
        self.dev = mgr.create_virtual_keyboard(seat)
        self.sleep, self.tick = sleep, tick
        self.keymap = Keymap()
        self.mods = 0
        self.down: list[int] = []

    def _upload(self) -> None:
        data = self.keymap.render()
        fd = os.memfd_create("wl-keymap", os.MFD_CLOEXEC)
        try:
            os.write(fd, data)
            self.dev.keymap(1, fd, len(data))  # 1 = XKB_V1
        finally:
            os.close(fd)

    def _prepare(self, keys: list[Key]) -> None:
        if self.keymap.ensure(keys):
            self._upload()

    def _key(self, code: int, down: bool) -> None:
        self.dev.key(now_ms(), code, 1 if down else 0)
        if down:
            self.down.append(code)
        elif code in self.down:
            self.down.remove(code)

    def _set_mods(self, mods: int) -> None:
        self.mods = mods
        self.dev.modifiers(mods, 0, 0, 0)

    def chord(self, keys: list[Key]) -> None:
        """Press all keys in order, then release them in reverse."""
        if not keys:
            raise WaylandError("key action needs at least one key")
        self._prepare(keys)
        try:
            for k in keys:
                self.tick()
                if k.mask:
                    self._set_mods(self.mods | k.mask)
                self._key(self.keymap.code(k), True)
                self.sleep(KEY_HOLD)
            self.sleep(KEY_HOLD)
        finally:
            self.release_all()

    def type_text(self, text: str, gap: Callable[[], None]) -> None:
        if len(text) > MAX_TYPE_CHARS:
            raise WaylandError(f"text is {len(text)} characters; the limit per action is {MAX_TYPE_CHARS}")
        keys = [char_key(c) for c in text]  # validates everything before any input
        try:
            for start in range(0, len(keys), TYPE_CHUNK):
                if start:
                    gap()  # quiet period so interference can be noticed
                chunk = keys[start : start + TYPE_CHUNK]
                self._prepare(chunk)
                for k in chunk:
                    self.tick()
                    code = self.keymap.code(k)
                    self._key(code, True)
                    self.sleep(CHAR_DELAY)
                    self._key(code, False)
                    self.sleep(CHAR_DELAY)
        finally:
            self.release_all()

    def release_all(self) -> None:
        for code in reversed(list(self.down)):
            self._key(code, False)
        if self.mods:
            self._set_mods(0)

    def destroy(self) -> None:
        try:
            self.release_all()
            self.dev.destroy()
        except _DESTROY_ERRORS:
            pass
