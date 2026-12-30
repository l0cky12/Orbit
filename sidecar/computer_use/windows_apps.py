"""Fixed Windows applications. The goal and the planner never supply an executable or arguments."""
import ctypes as c
from ctypes import wintypes as w
import os
from pathlib import Path
import re

BROWSERS = {"Helium", "Firefox", "Chrome", "Edge"}
LOCATIONS = {
    "Helium": ("imput/Helium/Application/chrome.exe",),
    "Chrome": ("Google/Chrome/Application/chrome.exe",),
    "Firefox": ("Mozilla Firefox/firefox.exe",),
    "Edge": ("Microsoft/Edge/Application/msedge.exe",),
}
SYSTEM = {"Notepad": "notepad.exe", "Calculator": "calc.exe", "Paint": "mspaint.exe"}
PACKAGES = {"Notepad": ("microsoft.windowsnotepad_", "notepad.exe"),
            "Calculator": ("microsoft.windowscalculator_", "calculatorapp.exe"),
            "Paint": ("microsoft.paint_", "mspaint.exe")}


def candidates(name):
    if name in SYSTEM:
        return [Path(os.environ["SystemRoot"]) / "System32" / SYSTEM[name]]
    if name not in LOCATIONS:
        raise RuntimeError("This app is not available for automatic launch.")
    return [Path(os.environ[root]) / suffix for root in ("LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)")
            if root in os.environ for suffix in LOCATIONS[name]]


def matches(name, path):
    if path in candidates(name):
        return True
    if name in PACKAGES:
        root = Path(os.environ["ProgramFiles"]) / "WindowsApps"
        folder, exe = PACKAGES[name]
        return (path.is_relative_to(root) and len(path.relative_to(root).parts) > 1
                and path.relative_to(root).parts[0].lower().startswith(folder) and path.name.lower() == exe)
    return False


def image_path(process):
    kernel = c.windll.kernel32
    kernel.OpenProcess.restype = w.HANDLE
    handle = kernel.OpenProcess(0x1000, False, process)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return None
    try:
        buf = c.create_unicode_buffer(32768)
        if kernel.QueryFullProcessImageNameW(w.HANDLE(handle), 0, buf, c.byref(w.DWORD(len(buf)))):
            return Path(buf.value)
    finally:
        kernel.CloseHandle(w.HANDLE(handle))


def resolve(name, windows, check, wait, goal):
    def find():
        found = []
        for identity, _ in windows():
            path = image_path(identity[1])
            if path and matches(name, path):
                found.append(identity)
        if len(found) > 1:
            raise RuntimeError(f"Which {name} window should I use? Leave just that window open and send again.")
        return found[0] if found else None

    target = find()
    if target:
        return target
    if re.search(r"\b(switch to|existing|focus|activate|gui|graphical interface|mouse only)\b", goal, re.I):
        raise RuntimeError(f"Open {name} first so I can use its visible controls.")
    files = [path for path in candidates(name) if path.is_file()]
    if len(files) != 1:
        raise RuntimeError(f"Could not identify one installed copy of {name}. Open it first.")
    check()
    os.startfile(files[0])  # ShellExecute's Open verb on a fixed executable, no command interpreter.
    for _ in range(80):
        wait(.15)
        check()
        target = find()
        if target:
            return target
    raise RuntimeError(f"Requested {name} once but could not verify its window. Check the app.")


def allowed(action):
    if action["kind"] == "type":
        return not re.search(r"(?i)(?:javascript|vbscript|data|file|shell|ms-settings|devtools)\s*:", action["text"])
    if action["kind"] != "key":
        return True
    keys = tuple(k.lower().replace("control", "ctrl") for k in action["keys"])
    if len(keys) == 1:
        return keys[0] in {"return", "enter", "space", "tab", "escape", "backspace", "delete", "home",
                           "end", "left", "right", "up", "down", "pageup", "pagedown"}
    return keys in {("ctrl", "l"), ("ctrl", "a"), ("ctrl", "f"), ("shift", "tab"), ("alt", "left")}
