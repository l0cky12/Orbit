"""Visible Windows desktop control. Only the foreground app receives input."""

import ctypes as c
from ctypes import wintypes as w
import json
import math
import os
import queue
import re
import sys
import threading
import time
import unicodedata

from pathlib import Path

from PIL import Image, ImageDraw, ImageGrab

from .controller import Stopped, run
from . import windows_apps
from .window_identity import focused_control, selected_tab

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
SPRITE = PANEL | 0x80000 | 0x20  # layered, mouse-transparent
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


def sprite(image, x, y):
    # UpdateLayeredWindow consumes premultiplied BGRA in a top-down DIB.
    width, height = image.size
    hwnd = require(user.CreateWindowExW(SPRITE, "STATIC", "", 0x80000000, x, y, width, height,
                                        None, None, None, None))
    dc = require(gdi.CreateCompatibleDC(None))
    bits = c.c_void_p()
    header = (c.c_int32 * 10)(40, width, -height, 1 | (32 << 16))
    bitmap = require(gdi.CreateDIBSection(w.HDC(dc), header, 0, c.byref(bits), None, 0))
    old = gdi.SelectObject(w.HDC(dc), w.HBITMAP(bitmap))
    try:
        c.memmove(bits, image.convert("RGBa").tobytes("raw", "BGRa"), width * height * 4)
        blend = (c.c_ubyte * 4)(0, 0, 255, 1)
        require(user.UpdateLayeredWindow(hwnd, None, w.POINT(x, y), w.SIZE(width, height),
                                         dc, w.POINT(), 0, blend, 2))
    finally:
        gdi.SelectObject(w.HDC(dc), w.HBITMAP(old))
        gdi.DeleteObject(w.HBITMAP(bitmap))
        gdi.DeleteDC(w.HDC(dc))
    return hwnd


class ThreadInfo(c.Structure):
    _fields_ = [("size", w.DWORD), ("flags", w.DWORD), ("active", w.HWND), ("focus", w.HWND),
                ("unused", w.HWND * 4), ("caret", w.RECT)]


def keyboard_target():
    info = ThreadInfo(c.sizeof(ThreadInfo))
    require(user.GetGUIThreadInfo(0, c.byref(info)))
    return info.active, info.focus


def human_input(handle, reviewing, point):
    # Win64 RAWINPUTHEADER is 24 bytes. Check only activity and our shortcut tag.
    packet = (w.DWORD * 12)()
    size = w.UINT(c.sizeof(packet))
    read = user.GetRawInputData(w.HANDLE(handle), 0x10000003, packet, c.byref(size), 24)
    if read == 40 and packet[0] == 1:  # RAWKEYBOARD.ExtraInformation
        return packet[9] != INPUT_TAG
    if read == 48 and packet[0] == 0:  # Ignore empty motion packets.
        if reviewing:
            # Let the reviewer reach Allow once. Any activity outside the panel
            # that can change an app invalidates the pending proposal.
            if not packet[7] or pid(user.WindowFromPoint(point)) == os.getpid():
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


class Unsent(RuntimeError):
    """The screen moved on before any input. Looking again is safe."""
    reason = "unsent"


class Desktop:
    def __init__(self, hands_free):
        self.bound = None
        self.chat = False
        self.tab = None
        self.observed = None
        self.expected_text = None
        self.editor = None
        self.typed = False
        self.fresh_tab = False
        self.preparing = False
        self.focused = None
        self.hands_free = hands_free
        self.paused = False
        self.reviewing = False
        self.interrupted = False
        self.bounds = self.view = geometry()
        left, top, width, height = self.bounds
        self.point = (left + width // 2, top + height // 2)
        self.replies = queue.SimpleQueue()
        self.closed = threading.Event()
        threading.Thread(target=self.read_replies, daemon=True).start()
        if not user.RegisterHotKey(None, 1, 0x4003, 27):  # MOD_NOREPEAT | CTRL | ALT
            raise RuntimeError("Ctrl+Alt+Escape is unavailable. Close the conflicting shortcut.")
        edge = Image.new("RGBA", (width, height))
        draw = ImageDraw.Draw(edge)
        for i in range(24):
            draw.rectangle((i, i, width-1-i, height-1-i), outline=(37, 131, 255, round(255*(1-i/24)**2)))
        self.edge = sprite(edge, left, top)
        user.ShowWindow(self.edge, 4)
        arrow = Image.new("RGBA", (32, 34))
        ImageDraw.Draw(arrow).polygon([(1, 1), (28, 17), (16, 19), (21, 29), (14, 33),
                                       (9, 22), (1, 30)], fill="#8234ff", outline="white", width=2)
        self.cursor = sprite(arrow, *self.point)
        x, y = user.GetSystemMetrics(0)//2 - 168, user.GetSystemMetrics(1) - 78
        self.panel = require(user.CreateWindowExW(PANEL, "STATIC", "",
                                                 0x80000000, x, y, 336, 46, None, None, None, None))
        devices = (Device * 2)(Device(1, 2, 0x100, self.panel), Device(1, 6, 0x100, self.panel))
        require(user.RegisterRawInputDevices(devices, 2, c.sizeof(Device)))
        self.buttons = {}
        for i, label in enumerate(("Hands-free" if hands_free else "Review", "Pause", "Resume", "Stop")):
            child = require(user.CreateWindowExW(0, "BUTTON" if i else "STATIC", label,
                                                 0x50000000 if i else 0x50000201, 4+i*82, 5, 80, 36,
                                                 self.panel, None, None, None))
            self.buttons[label] = child
        self.status = next(iter(self.buttons.values()))
        self.review = require(user.CreateWindowExW(PANEL, "STATIC", "", 0x80000000,
                                                   x-132, y-182, 600, 176, None, None, None, None))
        self.description = require(user.CreateWindowExW(0, "EDIT", "", 0x50200804, 12, 10, 576, 116,
                                                        self.review, None, None, None))
        self.allow = require(user.CreateWindowExW(0, "BUTTON", "Allow once", 0x50000000, 462, 132, 126, 36,
                                                 self.review, None, None, None))
        user.ShowWindow(self.panel, 4)
        self.set_paused(False)

    def read_replies(self):
        try:
            with os.fdopen(os.dup(sys.stdin.fileno()), encoding="utf-8") as stream:
                for line in stream:
                    self.replies.put(line)
        finally:
            self.closed.set()

    def close(self):
        for hwnd in (self.review, self.panel, self.cursor, self.edge):
            user.DestroyWindow(hwnd)
        user.UnregisterHotKey(None, 1)

    def set_paused(self, value):
        self.paused = value
        self.interrupted |= value
        user.SetWindowTextW(self.status, "Paused" if value else ("Hands-free" if self.hands_free else "Review"))
        user.EnableWindow(self.buttons["Resume"], value)
        user.EnableWindow(self.buttons["Pause"], not value)

    def pump(self):
        msg = w.MSG()
        while user.PeekMessageW(c.byref(msg), None, 0, 0, 1):
            if msg.message in (0x312, 0x12):  # WM_HOTKEY, WM_QUIT
                raise Stopped()
            if msg.message == 0xff and not self.paused and not self.preparing and human_input(msg.lParam, self.reviewing, msg.pt):
                self.set_paused(True)
            # BUTTON's default down handler takes focus even on WS_EX_NOACTIVATE.
            if msg.message == 0x201 and msg.hWnd in (self.allow, *self.buttons.values()):
                user.SetCapture(msg.hWnd)
                continue
            if msg.message == 0x202 and user.GetCapture() == msg.hWnd:
                user.ReleaseCapture()
                if user.WindowFromPoint(msg.pt) != msg.hWnd:
                    continue
                if msg.hWnd == self.buttons["Stop"]:
                    raise Stopped()
                if msg.hWnd == self.buttons["Resume"]:
                    self.set_paused(False)
                elif msg.hWnd == self.allow and self.reviewing:
                    self.reviewing = False
                elif msg.hWnd == self.buttons["Pause"]:
                    self.set_paused(True)
                continue
            user.TranslateMessage(c.byref(msg))
            user.DispatchMessageW(c.byref(msg))
        if geometry() != self.bounds or not all(user.IsWindowVisible(h) for h in (self.panel, self.edge)):
            raise RuntimeError("Display or controls changed. Restart Computer Use.")
        if self.closed.is_set():
            raise Stopped()

    def check(self):
        self.pump()
        if self.paused or self.interrupted:
            raise Paused()
        rect = w.RECT()
        require(user.GetWindowRect(self.buttons["Stop"], c.byref(rect)))
        if user.WindowFromPoint(w.POINT(rect.left + 10, rect.top + 10)) != self.buttons["Stop"]:
            raise RuntimeError("Computer Use controls are covered. Leave fullscreen and try again.")

    def checkpoint(self):
        self.pump()
        while self.paused:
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
        if self.bound:
            self.verify_window()
        self.captured_focus = keyboard_target()
        self.captured_control = focused_control() if self.bound else None
        self.captured_identity = self.identity() if self.chat else None
        self.view = self.area()
        left, top, width, height = self.view
        frame = ImageGrab.grab((left, top, left + width, top + height), all_screens=True)
        if frame.size != (width, height):
            raise RuntimeError("Display size changed.")
        return frame

    def area(self):
        """A task in one window shares only that window, not the other monitors."""
        if not self.bound:
            return self.bounds
        rect = w.RECT()
        # DWMWA_EXTENDED_FRAME_BOUNDS leaves out the invisible resize border.
        if c.windll.dwmapi.DwmGetWindowAttribute(w.HWND(self.bound[0]), 9, c.byref(rect), c.sizeof(rect)):
            raise RuntimeError("The selected window is unavailable.")
        x, y, width, height = self.bounds
        left, top = max(rect.left, x), max(rect.top, y)
        right, bottom = min(rect.right, x + width), min(rect.bottom, y + height)
        if right - left < 80 or bottom - top < 80:
            raise RuntimeError("Too little of the window is on a screen.")
        return left, top, right - left, bottom - top

    def steady(self, action):
        """The tab and the focused control are checked by identity, so moving pictures do not matter."""
        if not self.bound:
            return False
        return action["kind"] in ("done", "scroll") or action["kind"] in ("key", "type") and self.focused is not None

    def apps(self, *, include_minimized=False):
        found = []

        @c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
        def collect(hwnd, _):
            try:
                name = title(hwnd)
                if (name and user.IsWindowVisible(hwnd) and (include_minimized or not user.IsIconic(hwnd))
                        and not protected(hwnd) and (not self.bound or (hwnd, pid(hwnd)) == self.bound)):
                    cloaked = w.DWORD()
                    c.windll.dwmapi.DwmGetWindowAttribute(hwnd, 14, c.byref(cloaked), 4)
                    if not cloaked.value:
                        found.append(((hwnd, pid(hwnd)), name))
            except OSError:
                pass  # A window can close during enumeration.
            return True

        require(user.EnumWindows(collect, 0))
        return found

    def verify_window(self):
        hwnd, process = self.bound
        if self.foreground() != hwnd or pid(hwnd) != process:
            raise RuntimeError("The approved window lost focus. Check the app before continuing.")
        if self.tab is not None and selected_tab(hwnd) != self.tab:
            raise RuntimeError("The selected tab changed. No further input sent.")
        self.check()

    def reply(self):
        while self.replies.empty():
            self.wait(.02)
        return json.loads(self.replies.get())

    def browser_tabs(self, path):
        """The selected tab of each window of this browser, front to back."""
        found = {}
        for identity, _ in self.apps(include_minimized=True):
            if windows_apps.image_path(identity[1]) == path:
                try:
                    found[identity] = selected_tab(identity[0])
                except (OSError, RuntimeError):
                    continue  # A web app or a picture-in-picture window has no tabs.
        return found

    def open_tab(self, browser):
        """Bind the window where the requested page appeared in a new tab. Other tabs stay as they are."""
        path = Path(browser["path"])
        before = self.browser_tabs(path)
        if not browser["opens"]:
            if not before:
                raise RuntimeError(f"Open {browser['name']} first so I can use its visible controls.")
            return next(iter(before))
        emit("openPage")
        self.reply()
        seen = None
        end = time.monotonic() + 20
        while time.monotonic() < end:
            self.wait(.15)
            fresh = [identity for identity, tab in self.browser_tabs(path).items() if before.get(identity) != tab]
            front = user.GetForegroundWindow()
            target = next((identity for identity in fresh if identity[0] == front), fresh[0] if fresh else None)
            if target and target == seen:  # A browser that is starting shows its old tabs first.
                return target
            seen = target
        raise RuntimeError(f"Asked {browser['name']} for the page once but could not find its new tab. Check the browser.")

    def prepare(self, name, goal, browser=None):
        self.chat = True
        if not name and not browser:
            return
        # Nothing is typed or clicked while the app opens, so a moving mouse is no reason to pause.
        self.preparing = True
        try:
            if browser:
                bound = self.open_tab(browser)
            else:
                bound = windows_apps.resolve(name, lambda: self.apps(include_minimized=True), self.check, self.wait, goal)
            hwnd, process = bound
            self.check()
            if pid(hwnd) != process or protected(hwnd):
                raise RuntimeError("The selected app changed.")
            if user.IsIconic(hwnd):
                user.ShowWindow(hwnd, 9)  # SW_RESTORE
            self.bound = bound
            self.focus_app(bound)
        finally:
            self.preparing = False
        if browser:
            self.tab = selected_tab(hwnd)
            self.fresh_tab = browser["opens"]
            if not browser["opens"] and re.search(r"\b(search|look up|find|go to|visit|navigate|browse|new tab)\b", goal, re.I):
                # Only the visible controls may be used. Do not continue until a different tab is selected.
                before = self.tab
                self.observed_focus = keyboard_target()
                self.keyboard({"kind": "key", "keys": ["Control", "t"]})
                self.wait(.6)
                self.tab = selected_tab(hwnd)
                if self.tab == before:
                    raise RuntimeError("Could not confirm a new tab. Check the browser before continuing.")
                self.fresh_tab = True
        elif name == "Notepad" and re.search(r"\bblank\b", goal, re.I):
            self.tab = selected_tab(hwnd)
            self.editor = keyboard_target()
            if self.document_text() != "":
                raise RuntimeError("The selected Notepad document is not blank.")
            exact = re.search(r"\btype exactly\s+[“\x22]?(.+?)[”\x22]?\s+once\b", goal, re.I)
            if exact:
                self.expected_text = exact[1]
        self.verify_window()

    def document_text(self):
        top, child = keyboard_target()
        kind = c.create_unicode_buffer(80)
        user.GetClassNameW(child, kind, len(kind))
        if ((top, child) != self.editor or top != self.bound[0] or user.GetAncestor(child, 2) != top
                or not kind.value.lower().startswith(("richedit", "edit"))):
            raise RuntimeError("Cannot confirm the focused Notepad editor.")
        text = c.create_unicode_buffer(258)
        count = c.c_size_t()
        require(user.SendMessageTimeoutW(w.HWND(child), 0xD, len(text), text, 2, 500, c.byref(count)))
        return text.value

    def confirm_input(self, action):
        if not (self.typed and self.expected_text and action["kind"] == "type"):
            return None
        # WM_CHAR is asynchronous. Read back only the exact previously blank editor.
        # An uncertain result is terminal. Never try typing the phrase again.
        self.verify_window()
        if self.document_text() != self.expected_text:
            raise RuntimeError("I could not verify the exact text. Check Notepad before retrying.")
        self.verify_window()
        return "Verified the exact requested text once in the previously blank Notepad editor. I did not save it."

    def verify_action(self, action):
        if not self.chat:
            return
        if self.bound:
            self.verify_window()
        if self.observed != self.identity() or self.view != self.area():
            raise Unsent("The active window moved, changed or was renamed.")
        if action["kind"] in ("key", "type") and self.bound and self.focused != focused_control():
            raise Unsent("Another control has the keyboard now.")
        if not windows_apps.allowed(action):
            raise RuntimeError("That action is outside the supported GUI controls.")
        if self.expected_text is not None:
            if self.typed:
                if self.document_text() != self.expected_text:
                    raise RuntimeError("Could not verify the exact text. Check Notepad before retrying.")
                if action["kind"] != "done":
                    raise RuntimeError("Text entered once. Stopped before any further input.")
            elif action["kind"] == "type":
                if action["text"] != self.expected_text or self.document_text():
                    raise RuntimeError("The text or blank document did not match the request.")
                self.typed = True
            elif action["kind"] not in ("focus", "move"):
                raise RuntimeError("The requested text has not been verified in Notepad.")

    def identity(self):
        top, focus = keyboard_target()
        # A page renames its tab at any time, for example to count messages. The tab ID covers that case.
        return top, pid(top) if top else None, focus, title(top) if top and self.tab is None else ""

    def focus_app(self, identity):
        self.check()
        if self.bound and self.bound != identity:
            raise RuntimeError("That window is outside the approved task.")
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
            raise Unsent("That control is unavailable or protected.")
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
        steps = max(2, min(30, round(5 + math.hypot(x-sx, y-sy)/42)))
        for i in range(1, steps + 1):
            self.check()
            t = i / steps
            t = t*t*(3-2*t)
            self.point = (round(sx + t*(x-sx)), round(sy + t*(y-sy)))
            require(user.SetWindowPos(self.cursor, -1, *self.point, 0, 0, 0x51))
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
        if self.bound:
            self.verify_window()
        top = self.foreground()
        active, focus = self.observed_focus
        if top != active or keyboard_target() != self.observed_focus or user.GetAncestor(focus, 2) != top:
            raise Unsent("Keyboard focus changed.")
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
        left, top, width, height = self.view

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
        if self.bound and identity != self.bound:
            raise Unsent("That point is outside the approved window.")
        self.move(dest)
        if self.chat:
            self.verify_action(action)
        if self.target(dest) != (child, window):
            raise Unsent("The control under the pointer changed.")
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
        if restore and user.GetForegroundWindow() in (self.panel, self.cursor, self.edge):
            self.focus_app(restore)

    def plan(self, observation):
        self.observed_focus = self.captured_focus
        self.observed = self.captured_identity
        self.focused = self.captured_control
        if self.chat and self.observed != self.identity():
            raise Unsent("Focus changed during capture.")
        if self.tab is not None:
            state = "This new tab was already opened for this task, on the requested page if the goal names one. " if self.fresh_tab else ""
            observation["controls"] = [state + "Use only this selected tab. Do not switch or create tabs."]
        emit("plan", observation=observation)
        return self.reply()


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
    desktop = Desktop(direct)
    if setup.get("chat"):
        try:
            desktop.prepare(setup.get("target"), goal, setup.get("browser"))
        except BaseException:
            desktop.close()
            raise
    return run(desktop, desktop, goal, "window" if desktop.bound else "desktop", desktop.plan, lambda _: [])


if __name__ == "__main__":
    try:
        emit("finished", message=main())
    except Stopped:
        emit("finished", message="Computer Use stopped.")
    except Exception as error:
        emit("failed", message=str(error))
