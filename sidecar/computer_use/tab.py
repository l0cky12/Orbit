"""One connection to the tab explicitly shared through Skydrop Chrome Extension."""

import base64
import io
import json
import os
import socket
import select
import time
import stat
from pathlib import Path

from PIL import Image


class TabInterrupted(RuntimeError):
    def __init__(self, reason, message):
        self.reason = reason
        super().__init__(message)


class Tab:
    def __init__(self):
        self.paused = False
        self.next_check = 0
        self.has_frame = False
        runtime = os.environ.get("XDG_RUNTIME_DIR")
        if not runtime:
            raise RuntimeError("A local desktop login is required to share a Chrome tab.")
        endpoint = Path(runtime) / "orbital-chrome.sock"
        if not endpoint.exists():
            raise RuntimeError("Click Skydrop Chrome Extension in the tab you want to share first.")
        for path in (endpoint.parent, endpoint):
            info = path.lstat()
            if info.st_uid != os.getuid() or info.st_mode & 0o077 or stat.S_ISLNK(info.st_mode):
                raise RuntimeError("The extension connection must be private to this user.")
        self.socket = socket.socket(socket.AF_UNIX)
        self.socket.settimeout(5)
        self.socket.connect(str(endpoint))
        self.stream = self.socket.makefile("rb")

    def _request(self, **request):
        self.socket.sendall(json.dumps(request).encode() + b"\n")
        data = self.stream.readline(6_000_000)
        if not data.endswith(b"\n"):
            raise RuntimeError("The shared tab disconnected or its picture was too large.")
        reply = json.loads(data)
        if reply.get("ok") is not True:
            error = reply.get("error", "The extension refused this request.")
            if error.startswith(("paused:", "interrupted:", "stale:")):
                self.has_frame = False
                self.paused = not error.startswith("stale:")
                raise TabInterrupted("pause" if self.paused else "stale", error)
            raise RuntimeError(error)
        return reply

    def capture(self):
        if self.has_frame and not self._request(op="status")["valid"]:
            self.has_frame = False
            raise TabInterrupted("stale", "Tab changed during approval.")
        raw = base64.b64decode(self._request(op="capture")["image"], validate=True)
        with Image.open(io.BytesIO(raw), formats=["JPEG"]) as frame:
            self.has_frame = True
            return frame.convert("RGB")

    def perform(self, action):
        self._request(op="action", action=action)
        self.has_frame = False

    def interrupted(self):
        if select.select([self.socket], [], [], 0)[0]:
            return "stop"
        if time.monotonic() >= self.next_check:
            self.paused = self._request(op="status")["paused"]
            self.next_check = time.monotonic() + 0.3
        return "pause" if self.paused else None

    def reset(self):
        self.next_check = 0

    def close(self):
        self.stream.close()
        self.socket.close()
