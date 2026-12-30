"""Visible Windows desktop control. Only the foreground app receives input."""

import ctypes as c
from ctypes import wintypes as w
import json
import math
import os
import queue
import sys
import threading
import time
import unicodedata

from PIL import ImageGrab

from . import overlay
from .controller import Stopped, run

user = c.WinDLL("user32", use_last_error=True)
gdi = c.WinDLL("gdi32", use_last_error=True)
# Handles are pointer-sized on Win64.
for fn in (user.CreateWindowExW, user.GetAncestor, user.GetForegroundWindow, user.GetCapture,
           user.WindowFromPoint, gdi.CreateCompatibleDC, gdi.CreateDIBSection, gdi.SelectObject):
    fn.restype = w.HANDLE
user.CreateWindowExW.argtypes = (w.DWORD, w.LPCWSTR, w.LPCWSTR, w.DWORD, c.c_int, c.c_int,
                                 c.c_int, c.c_int, w.HWND, w.HMENU, w.HINSTANCE, c.c_void_p)
user.WindowFromPoint.argtypes = (w.POINT,)
user.SetWindowPos.argtypes = (w.HWND, w.HWND, c.c_int, c.c_int, c.c_int, c.c_int, w.UINT)
user.GetAncestor.argtypes = (w.HWND, w.UINT)
user.PostMessageW.argtypes = (w.HWND, w.UINT, w.WPARAM, w.LPARAM)
user.UpdateLayeredWindow.argtypes = (w.HWND, w.HDC, c.POINTER(w.POINT), c.POINTER(w.SIZE),
                                    w.HDC, c.POINTER(w.POINT), w.DWORD, c.c_void_p, w.DWORD)

PROTECTED_PIDS = (os.getpid(), os.getppid())
INPUT_TAG = int.from_bytes(os.urandom(4), "little") or 1
PANEL = 0x08000088  # WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
LAYERED = PANEL | 0x80000
SPRITE = LAYERED | 0x20  # mouse-transparent
RIPPLE_SECONDS = 0.5
HOLDABLE = (1, 2, 4, 5, 6, 16, 17, 18, 91, 92)  # Mouse buttons, Shift, Ctrl, Alt and the Windows keys
KEYS = {"control": 17, "ctrl": 17, "shift": 16, "alt": 18, "return": 13, "enter": 13,
        "space": 32, "tab": 9, "escape": 27, "backspace": 8, "delete": 46, "home": 36,
        "end": 35, "left": 37, "up": 38, "right": 39, "down": 40, "pageup": 33, "pagedown": 34}
KEYS.update({ch.lower(): ord(ch) for ch in "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"})
KEYS.update({f"f{i}": 111 + i for i in range(1, 13)})


def require(value):
    if not value:
        raise c.WinError(c.get_last_error())
    return value


def geometry():
    return tuple(user.GetSystemMetrics(i) for i in range(76, 80))


def title(hwnd):
    text = c.create_unicode_buffer(512)
    user.GetWindowTextW(hwnd, text, len(text))
    return text.value


def pid(hwnd):
    value = w.DWORD()
    require(user.GetWindowThreadProcessId(hwnd, c.byref(value)))
    return value.value


def protected(hwnd):
    owner = user.GetAncestor(hwnd, 3)  # GA_ROOTOWNER includes owned dialogs
    return any(not h or pid(h) in PROTECTED_PIDS or
               any(word in title(h).lower() for word in ("skydocked", "orbit"))
               for h in (hwnd, owner))


def blend(opacity):
    return (c.c_ubyte * 4)(0, 0, round(255 * opacity), 1)


def paint(hwnd, image, x, y, opacity=1.0):
    # UpdateLayeredWindow consumes premultiplied BGRA in a top-down DIB.
    width, height = image.size
    dc = require(gdi.CreateCompatibleDC(None))
    bits = c.c_void_p()
    header = (c.c_int32 * 10)(40, width, -height, 1 | (32 << 16))
    bitmap = require(gdi.CreateDIBSection(w.HDC(dc), header, 0, c.byref(bits), None, 0))
    old = gdi.SelectObject(w.HDC(dc), w.HBITMAP(bitmap))
    try:
        c.memmove(bits, image.convert("RGBa").tobytes("raw", "BGRa"), width * height * 4)
        require(user.UpdateLayeredWindow(hwnd, None, w.POINT(x, y), w.SIZE(width, height),
                                         dc, w.POINT(), 0, blend(opacity), 2))
    finally:
        gdi.SelectObject(w.HDC(dc), w.HBITMAP(old))
        gdi.DeleteObject(w.HBITMAP(bitmap))
        gdi.DeleteDC(w.HDC(dc))


def sprite(image, x, y, style=SPRITE, opacity=1.0):
    # SS_NOTIFY lets a static window receive the mouse. SPRITE windows still pass it through.
    hwnd = require(user.CreateWindowExW(style, "STATIC", "Skydocked Computer Use", 0x80000100, x, y, *image.size,
                                        None, None, None, None))
    paint(hwnd, image, x, y, opacity)
    return hwnd


def fade(hwnd, opacity):
    user.UpdateLayeredWindow(hwnd, None, None, None, None, None, 0, blend(opacity), 2)


def animations():
    on = w.BOOL(True)
    user.SystemParametersInfoW(0x1042, 0, c.byref(on), 0)  # SPI_GETCLIENTAREAANIMATION
    return bool(on.value)


class ThreadInfo(c.Structure):
    _fields_ = [("size", w.DWORD), ("flags", w.DWORD), ("active", w.HWND), ("focus", w.HWND),
                ("unused", w.HWND * 4), ("caret", w.RECT)]


def keyboard_target():
    info = ThreadInfo(c.sizeof(ThreadInfo))
    require(user.GetGUIThreadInfo(0, c.byref(info)))
    return info.active, info.focus


def on_controls(point):
    owner = w.DWORD()  # Stays 0 if the window has just closed.
    user.GetWindowThreadProcessId(user.WindowFromPoint(point), c.byref(owner))
    return owner.value == os.getpid()


def user_holds():
    return any(user.GetAsyncKeyState(key) & 0x8000 for key in HOLDABLE)


def human_input(handle, reviewing, hands_free, point):
    # Win64 RAWINPUTHEADER is 24 bytes. Check only activity and our shortcut tag.
    packet = (w.DWORD * 12)()
    size = w.UINT(c.sizeof(packet))
    read = user.GetRawInputData(w.HANDLE(handle), 0x10000003, packet, c.byref(size), 24)
    if read == 40 and packet[0] == 1:  # RAWKEYBOARD.ExtraInformation
        return packet[9] != INPUT_TAG
    if read == 48 and packet[0] == 0:  # Ignore empty motion packets.
        if hands_free:
            # The bot has its own pointer. Only a button or the wheel can change an app.
            return bool(packet[7]) and not on_controls(point)
        if reviewing:
            # Let the reviewer reach Allow once. Any activity outside the panel
            # that can change an app invalidates the pending proposal.
            if not packet[7] or on_controls(point):
                return False
        return any(packet[6:12])
    return True


class Device(c.Structure):
    _fields_ = [("page", w.WORD), ("usage", w.WORD), ("flags", w.DWORD), ("target", w.HWND)]


class KeyInput(c.Structure):
    # Win64 INPUT has a 32-byte union. Pad KEYBDINPUT to match MOUSEINPUT.
    _fields_ = [("kind", w.DWORD), ("alignment", w.DWORD), ("key", w.WORD), ("scan", w.WORD),
                ("flags", w.DWORD), ("time", w.DWORD), ("extra", c.c_size_t), ("padding", c.c_uint64)]


class Paused(RuntimeError):
    reason = "pause"


class Desktop:
    def __init__(self, hands_free, color=overlay.DEFAULT_COLOR):
        self.hands_free = hands_free
        self.color = color
        self.paused = False
        self.reviewing = False
        self.interrupted = False
        self.touched = 0.0  # Hands-free: when the user last clicked or typed.
        self.bounds = geometry()
        left, top, width, height = self.bounds
        self.point = (left + width // 2, top + height // 2)
        self.replies = queue.SimpleQueue()
        self.closed = threading.Event()
        threading.Thread(target=self.read_replies, daemon=True).start()
        if not user.RegisterHotKey(None, 1, 0x4003, 27):  # MOD_NOREPEAT | CTRL | ALT
            raise RuntimeError("Ctrl+Alt+Escape is unavailable. Close the conflicting shortcut.")
        self.scale = max(1.0, user.GetDpiForSystem() / 96)
        self.names = ("Stop",) if hands_free else ("Pause", "Resume", "Stop")
        self.text = "Working" if hands_free else "Review"
        self.hover = None
        self.pressed = None
        self.clicked_at = None
        scale = self.scale
        pill_width, pill_height = (round(v * scale) for v in overlay.PILL)
        x = (user.GetSystemMetrics(0) - pill_width) // 2
        y = user.GetSystemMetrics(1) - pill_height - round(58 * scale)
        self.place = x, y
        edge = overlay.border((width, height), color)
        # The shadow belongs to the click-through border, so it never blocks a click.
        margin = round(24 * scale)
        edge.alpha_composite(overlay.pill_shadow(scale), (max(0, x - left - margin), max(0, y - top - margin)))
        self.edge = sprite(edge, left, top, opacity=0)
        self.ring = sprite(overlay.ripple(color, 1, scale), left, top)
        arrow, self.hotspot = overlay.arrow(color, scale)
        self.cursor = sprite(arrow, self.point[0] - self.hotspot[0], self.point[1] - self.hotspot[1])
        self.image = self.draw()
        self.panel = sprite(self.image, x, y, LAYERED, opacity=0)
        devices = (Device * 2)(Device(1, 2, 0x100, self.panel), Device(1, 6, 0x100, self.panel))
        require(user.RegisterRawInputDevices(devices, 2, c.sizeof(Device)))
        self.review = require(user.CreateWindowExW(PANEL, "STATIC", "", 0x80000000,
                                                   user.GetSystemMetrics(0)//2 - 300, y-182, 600, 176, None, None, None, None))
        self.description = require(user.CreateWindowExW(0, "EDIT", "", 0x50200804, 12, 10, 576, 116,
                                                        self.review, None, None, None))
        self.allow = require(user.CreateWindowExW(0, "BUTTON", "Allow once", 0x50000000, 462, 132, 126, 36,
                                                 self.review, None, None, None))
        for hwnd in (self.edge, self.panel):
            user.ShowWindow(hwnd, 4)
        self.animated = animations()
        self.fade_to(1, 0.3 if self.animated else 0, self.edge, self.panel, tick=self.pump)

    def read_replies(self):
        try:
            with os.fdopen(os.dup(sys.stdin.fileno()), encoding="utf-8") as stream:
                for line in stream:
                    self.replies.put(line)
        finally:
            self.closed.set()

    def close(self):
        for hwnd in (self.review, self.panel, self.cursor, self.ring, self.edge):
            user.DestroyWindow(hwnd)
        user.UnregisterHotKey(None, 1)

    def draw(self, ended=False):
        disabled = () if self.hands_free else ("Pause",) if self.paused else ("Resume",)
        return overlay.pill(self.text, self.color, () if ended else self.names, done=self.text == "Done",
                            hover=self.hover, disabled=disabled, scale=self.scale)

    def repaint(self, ended=False):
        self.image = self.draw(ended)
        paint(self.panel, self.image, *self.place)

    def set_paused(self, value):
        self.paused = value
        self.interrupted |= value
        self.text = "Paused" if value else "Review"
        self.repaint()

    def announce(self, action):
        """Say in the pill what the bot does next."""
        if self.hands_free:
            text = overlay.caption(action, action["title"] if action["kind"] == "focus" else self.front())
            if text != self.text:
                self.text = text
                self.repaint()

    def front(self):
        return title(user.GetForegroundWindow() or 0)

    def fade_to(self, target, seconds, *windows, tick):
        start = time.monotonic()
        t = 0
        while t < 1:
            t = min(1, (time.monotonic() - start) / seconds) if seconds else 1
            for hwnd in windows:
                fade(hwnd, overlay.ease(t) if target else 1 - overlay.ease(t))
            tick()
            time.sleep(1/60)

    def finish(self, word):
        """Show how the session ended, then leave the screen."""
        hold = time.monotonic() + overlay.HOLD_SECONDS[word]
        self.text, self.hover = word, None
        self.repaint(ended=True)
        for hwnd in (self.cursor, self.ring, self.review):
            user.ShowWindow(hwnd, 0)
        self.fade_to(0, overlay.BORDER_FADE_SECONDS if self.animated else 0, self.edge, tick=self.drain)
        while time.monotonic() < hold:
            self.drain()
            time.sleep(1/60)
        self.fade_to(0, overlay.FADE_SECONDS if self.animated else 0, self.panel, tick=self.drain)

    def drain(self):
        """Keep the windows responsive after the session has ended."""
        msg = w.MSG()
        while user.PeekMessageW(c.byref(msg), None, 0, 0, 1):
            user.DispatchMessageW(c.byref(msg))

    def button_at(self, point):
        if user.WindowFromPoint(point) != self.panel:
            return None
        x, y = ((at - start) / self.scale for at, start in zip((point.x, point.y), self.place))
        return next((name for name, (left, top, right, bottom) in overlay.button_boxes(self.names).items()
                     if left <= x < right and top <= y < bottom), None)

    def press(self, name):
        if name == "Stop":
            raise Stopped()
        if name in ("Pause", "Resume"):
            self.set_paused(name == "Pause")

    def animate(self):
        point = w.POINT()
        hover = self.button_at(point) if user.GetCursorPos(c.byref(point)) else None
        if hover != self.hover:
            self.hover = hover
            self.repaint()
        if self.clicked_at is not None:
            t = (time.monotonic() - self.clicked_at) / RIPPLE_SECONDS
            if t >= 1:
                self.clicked_at = None
                user.ShowWindow(self.ring, 0)
            else:
                image = overlay.ripple(self.color, t, self.scale)
                paint(self.ring, image, self.point[0] - image.width // 2, self.point[1] - image.height // 2)

    def ripple(self):
        if self.animated:
            self.clicked_at = time.monotonic()
            self.animate()
            user.ShowWindow(self.ring, 4)

    def pump(self):
        msg = w.MSG()
        while user.PeekMessageW(c.byref(msg), None, 0, 0, 1):
            if msg.message in (0x312, 0x12):  # WM_HOTKEY, WM_QUIT
                raise Stopped()
            if msg.message == 0xff and not self.paused and human_input(msg.lParam, self.reviewing, self.hands_free,
                                                                       msg.pt):
                if self.hands_free:
                    self.touched, self.interrupted = time.monotonic(), True
                else:
                    self.set_paused(True)
            if msg.hWnd == self.panel and msg.message in (0x201, 0x202):
                name = self.button_at(msg.pt)
                if msg.message == 0x201:
                    self.pressed = name
                    user.SetCapture(self.panel)
                else:
                    pressed, self.pressed = self.pressed, None
                    user.ReleaseCapture()
                    if name and name == pressed:
                        self.press(name)
                continue
            # BUTTON's default down handler takes focus even on WS_EX_NOACTIVATE.
            if msg.message == 0x201 and msg.hWnd == self.allow:
                user.SetCapture(msg.hWnd)
                continue
            if msg.message == 0x202 and msg.hWnd == self.allow and user.GetCapture() == msg.hWnd:
                user.ReleaseCapture()
                if user.WindowFromPoint(msg.pt) == msg.hWnd and self.reviewing:
                    self.reviewing = False
                continue
            user.TranslateMessage(c.byref(msg))
            user.DispatchMessageW(c.byref(msg))
        if self.hands_free and user_holds():
            self.touched, self.interrupted = time.monotonic(), True
        if geometry() != self.bounds or not all(user.IsWindowVisible(h) for h in (self.panel, self.edge)):
            raise RuntimeError("Display or controls changed. Restart Computer Use.")
        if self.closed.is_set():
            raise Stopped()
        self.animate()

    def check(self):
        self.pump()
        if self.paused or self.interrupted:
            raise Paused()
        left, top, right, bottom = overlay.button_boxes(self.names)["Stop"]
        middle = w.POINT(self.place[0] + round((left + right) / 2 * self.scale),
                         self.place[1] + round((top + bottom) / 2 * self.scale))
        if user.WindowFromPoint(middle) != self.panel:
            raise RuntimeError("Computer Use controls are covered. Leave fullscreen and try again.")

    def checkpoint(self):
        self.pump()
        while self.paused:
            self.wait(.02)
        # Hands-free: let the user finish a click or a word. Nothing needs to be pressed.
        while time.monotonic() - self.touched < overlay.QUIET_SECONDS:
            self.wait(.02)
        interrupted, self.interrupted = self.interrupted, False
        self.check()
        return interrupted

    def wait(self, seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            self.pump()
            time.sleep(.01)

    def capture(self):
        self.check()
        self.captured_focus = keyboard_target()
        frame = ImageGrab.grab(all_screens=True)
        if frame.size != self.bounds[2:]:
            raise RuntimeError("Display size changed.")
        # A capture leaves layered windows out. Show the model where the controls are.
        frame.paste(self.image, tuple(at - start for at, start in zip(self.place, self.bounds)), self.image)
        return frame

    def apps(self):
        found = []

        @c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
        def collect(hwnd, _):
            try:
                name = title(hwnd)
                if name and user.IsWindowVisible(hwnd) and not user.IsIconic(hwnd) and not protected(hwnd):
                    cloaked = w.DWORD()
                    c.windll.dwmapi.DwmGetWindowAttribute(hwnd, 14, c.byref(cloaked), 4)
                    if not cloaked.value:
                        found.append(((hwnd, pid(hwnd)), name))
            except OSError:
                pass  # A window can close during enumeration.
            return True

        require(user.EnumWindows(collect, 0))
        return found

    def focus_app(self, identity):
        self.check()
        hwnd, process = identity
        if pid(hwnd) != process or protected(hwnd) or not user.IsWindowVisible(hwnd) or user.IsIconic(hwnd):
            raise RuntimeError("The selected window is unavailable.")
        if user.GetForegroundWindow() != hwnd:
            user.SetForegroundWindow(hwnd)
            self.wait(.12)
        if self.foreground() != hwnd:
            raise RuntimeError("Windows did not allow switching to that app.")

    def foreground(self):
        self.check()
        hwnd = user.GetForegroundWindow()
        if not hwnd or protected(hwnd):
            raise RuntimeError("Keyboard focus is unavailable or protected.")
        return hwnd

    def target(self, point):
        self.check()
        child = user.WindowFromPoint(w.POINT(*point))
        top = user.GetAncestor(child, 2)
        if not top or protected(top) or not user.IsWindowEnabled(child):
            raise RuntimeError("The pointer target is unavailable or protected.")
        local = w.POINT(*point)
        rect = w.RECT()
        require(user.ScreenToClient(child, c.byref(local)))
        require(user.GetClientRect(child, c.byref(rect)))
        if not (0 <= local.x < rect.right and 0 <= local.y < rect.bottom):
            raise RuntimeError("Choose a control inside the window.")
        return child, top

    def move(self, point, drag=None):
        sx, sy = self.point
        x, y = point
        left, top, width, height = self.bounds
        steps = max(2, min(30, round(5 + math.hypot(x-sx, y-sy)/42)))
        for i in range(1, steps + 1):
            self.check()
            t = i / steps
            if drag:
                t = overlay.ease(t)
                self.point = (round(sx + t*(x-sx)), round(sy + t*(y-sy)))
            else:
                at = overlay.path((sx, sy), point, t)
                self.point = (max(left, min(left+width-1, at[0])), max(top, min(top+height-1, at[1])))
            require(user.SetWindowPos(self.cursor, -1, self.point[0] - self.hotspot[0],
                                      self.point[1] - self.hotspot[1], 0, 0, 0x51))
            if drag:
                self.mouse(drag, 0x200, 1)
            time.sleep(1/60)

    def mouse(self, child, message, flags, release=False):
        if not release and (self.target(self.point)[0] != child or self.foreground() != user.GetAncestor(child, 2)):
            raise RuntimeError("The window under the pointer changed.")
        p = w.POINT(*self.point)
        if message != 0x20A:  # wheel coordinates stay screen-relative
            require(user.ScreenToClient(child, c.byref(p)))
        require(user.PostMessageW(child, message, flags, (p.x & 65535) | ((p.y & 65535) << 16)))

    def keyboard(self, action):
        top = self.foreground()
        active, focus = self.observed_focus
        if top != active or keyboard_target() != self.observed_focus or user.GetAncestor(focus, 2) != top:
            raise RuntimeError("Keyboard focus changed. Select a text field and try again.")
        if action["kind"] == "type":
            text = action["text"]
            if not 1 <= len(text) <= 256 or any(unicodedata.category(ch) in ("Cc", "Cf") for ch in text):
                raise RuntimeError("Invalid text input.")
            data = text.encode("utf-16-le")
            for unit in memoryview(data).cast("H"):
                if self.foreground() != top or keyboard_target() != self.observed_focus:
                    raise RuntimeError("Keyboard focus changed.")
                require(user.PostMessageW(focus, 0x102, unit, 0))
            return
        keys = [KEYS.get(k.lower()) for k in action["keys"]]
        if not all(keys) or len(keys) > 4 or not keys or {17, 18, 27}.issubset(keys):
            raise RuntimeError("Unsupported Windows shortcut.")
        # Submit the entire chord and its releases as one SendInput batch.
        batch = (KeyInput * (2 * len(keys)))()
        for i, key in enumerate(keys + keys[::-1]):
            batch[i] = KeyInput(kind=1, key=key, flags=2 if i >= len(keys) else 0, extra=INPUT_TAG)
        if self.foreground() != top or keyboard_target() != self.observed_focus:
            raise RuntimeError("Keyboard focus changed.")
        if user.SendInput(len(batch), batch, c.sizeof(KeyInput)) != len(batch):
            raise RuntimeError("Windows refused the shortcut.")

    def perform(self, action):
        kind = action["kind"]
        if kind in ("key", "type"):
            return self.keyboard(action)
        left, top, width, height = self.bounds

        def point(a, b):
            return left + min(width-1, int(action[a]*width)), top + min(height-1, int(action[b]*height))

        if kind not in ("click", "move", "scroll", "rightClick", "doubleClick", "drag"):
            raise RuntimeError("Unsupported pointer action.")
        for key in (("x", "y", "toX", "toY") if kind == "drag" else ("x", "y")):
            if type(action[key]) not in (float, int) or not 0 <= action[key] <= 1:
                raise RuntimeError("Invalid pointer coordinates.")
        if kind == "scroll" and (type(action["dy"]) is not int or not 1 <= abs(action["dy"]) <= 10):
            raise RuntimeError("Invalid scroll distance.")
        dest = point("x", "y")
        child, window = self.target(dest)
        identity = window, pid(window)
        self.move(dest)
        if self.target(dest) != (child, window):
            raise RuntimeError("The pointer target changed.")
        if kind != "move":
            self.focus_app(identity)
        self.mouse(child, 0x200, 0)
        if kind == "move":
            return
        if kind == "scroll":
            for _ in range(abs(action["dy"])):
                self.mouse(child, 0x20A, (-120 if action["dy"] > 0 else 120) << 16)
            return
        down, button = (0x204, 2) if kind == "rightClick" else (0x201, 1)
        self.ripple()
        for i in range(2 if kind == "doubleClick" else 1):
            self.mouse(child, down + 2 if i else down, button)
            try:
                self.wait(.05)
                if kind == "drag":
                    self.move(point("toX", "toY"), child)
            finally:
                self.mouse(child, down+1, 0, release=True)
            self.wait(.05)

    def approve(self, action, frame):
        if self.hands_free:
            return
        kind = action["kind"]
        if kind == "focus":
            summary = "Switch to " + json.dumps(action["title"], ensure_ascii=False)
        elif kind == "key":
            summary = "Press " + " + ".join(action["keys"])
        elif kind == "type":
            summary = "Type " + json.dumps(action["text"], ensure_ascii=False)
        else:
            summary = f"{kind} at {action['x']:.1%} across, {action['y']:.1%} down"
            if kind == "drag":
                summary += f" to {action['toX']:.1%} across, {action['toY']:.1%} down"
            if kind == "scroll":
                summary += f" by {action['dy']} steps (positive down)"
        require(user.SetWindowTextW(self.description, summary))
        active = user.GetForegroundWindow()
        restore = (active, pid(active)) if active and not protected(active) else None
        self.reviewing = True
        user.ShowWindow(self.review, 4)
        try:
            while self.reviewing:
                self.check()
                time.sleep(.01)
        finally:
            self.reviewing = False
            user.ShowWindow(self.review, 0)
        self.wait(.1)
        # Some window managers activate a control overlay when the review closes.
        if restore and user.GetForegroundWindow() in (self.panel, self.cursor, self.ring, self.edge):
            self.focus_app(restore)

    def plan(self, observation):
        self.observed_focus = self.captured_focus
        emit("plan", observation=observation)
        while self.replies.empty():
            self.wait(.02)
        return json.loads(self.replies.get())


def emit(event, **fields):
    print(json.dumps(dict(event=event, **fields)), flush=True)


def main():
    if c.sizeof(w.HWND) != 8:
        raise RuntimeError("Computer Use requires 64-bit Python.")
    user.SetProcessDpiAwarenessContext(w.HANDLE(-4))
    setup = json.loads(sys.stdin.readline())
    goal = setup["draft"].strip()
    if not goal or len(goal) > 2000:
        raise RuntimeError("Type a task of up to 2,000 characters in chat first.")
    direct = setup.get("direct_desktop") is True
    if not direct:
        model = setup["selection"]
        if user.MessageBoxW(None, f"Share all monitors and open app titles with {model['provider']} / {model['model']}?\n"
                            f"Review each input for this task:\n{goal}", "Skydocked Computer Use", 0x134) != 6:
            raise Stopped()
    desktop = Desktop(direct, overlay.parse_color(setup.get("color")))
    return run(desktop, desktop, goal, "desktop", desktop.plan, lambda _: [])


if __name__ == "__main__":
    try:
        emit("finished", message=main())
    except Stopped:
        emit("finished", message="Computer Use stopped.")
    except Exception as error:
        emit("failed", message=str(error))
