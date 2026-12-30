"""Minimal pure-Python Wayland wire-protocol client.

Just enough of the protocol to bind globals, send requests (with fd passing)
and dispatch events for the interfaces listed in wl_protocols. No third-party
dependencies, no threads: everything runs on the calling thread.
"""

from __future__ import annotations

import array
import mmap
import os
import select
import socket
import struct
import time
from typing import Any, Callable

from .wl_protocols import INTERFACES


class WaylandError(RuntimeError):
    """Base class for every error this backend raises."""


class WaylandUnsupported(WaylandError):
    """Safe operation is not possible here; nothing was done."""


class WaylandProtocolError(WaylandError):
    """The compositor reported a protocol error or misbehaved."""


class WaylandDisconnected(WaylandError):
    """The compositor connection is gone."""


def now_ms() -> int:
    return int(time.monotonic() * 1000) & 0xFFFFFFFF


_REQUESTS: dict[str, dict[str, tuple[int, tuple, int]]] = {}
for _name, (_ver, _reqs, _evts) in INTERFACES.items():
    _REQUESTS[_name] = {r[0]: (i, r[1], r[2]) for i, r in enumerate(_reqs)}


def _pad(n: int) -> int:
    return (4 - n % 4) % 4


class Proxy:
    """Client-side handle for one protocol object."""

    def __init__(self, conn: "Connection", oid: int, iface: str, version: int):
        self.conn = conn
        self.id = oid
        self.iface = iface
        self.version = version
        self.handlers: dict[str, Callable[..., None]] = {}

    def on(self, event: str, fn: Callable[..., None]) -> None:
        self.handlers[event] = fn

    def __getattr__(self, name: str):
        if name.startswith("_") or name not in _REQUESTS.get(self.iface, {}):
            raise AttributeError(f"{self.iface} has no request {name!r}")
        return lambda *args: self.conn.send(self, name, args)

    def __repr__(self) -> str:
        return f"<{self.iface}#{self.id}>"


class Connection:
    def __init__(self, path: str | None = None):
        self.sock = self._connect(path)
        self.sock.setblocking(False)
        self.rbuf = b""
        self.fds: list[int] = []
        self.objects: dict[int, Proxy] = {}
        self.next_id = 2
        self.closed = False
        self.display = Proxy(self, 1, "wl_display", 1)
        self.objects[1] = self.display
        self.display.on("error", self._on_error)
        self.display.on("delete_id", self._on_delete)
        self.globals: dict[str, list[tuple[int, int]]] = {}
        self.registry = self.display.get_registry()
        self.registry.on("global", self._on_global)
        self.registry.on("global_remove", self._on_global_remove)
        self.roundtrip()

    @staticmethod
    def _connect(path: str | None) -> socket.socket:
        if path is None:
            name = os.environ.get("WAYLAND_DISPLAY")
            if not name:
                raise WaylandUnsupported("WAYLAND_DISPLAY is not set: no Wayland session to control")
            path = name if os.path.isabs(name) else os.path.join(os.environ.get("XDG_RUNTIME_DIR", ""), name)
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM | socket.SOCK_CLOEXEC)
        try:
            s.connect(path)
        except OSError as e:
            s.close()
            raise WaylandUnsupported(f"cannot connect to Wayland socket {path}: {e}") from e
        return s

    # -- registry ---------------------------------------------------------
    def _on_global(self, name: int, iface: str, version: int) -> None:
        self.globals.setdefault(iface, []).append((name, version))

    def _on_global_remove(self, name: int) -> None:
        for iface, entries in self.globals.items():
            self.globals[iface] = [e for e in entries if e[0] != name]

    def _on_delete(self, oid: int) -> None:
        self.objects.pop(oid, None)

    def _on_error(self, obj: Proxy | None, code: int, message: str) -> None:
        raise WaylandProtocolError(f"compositor error on {obj} code {code}: {message}")

    def has_global(self, iface: str, min_version: int = 1) -> bool:
        return any(v >= min_version for _, v in self.globals.get(iface, []))

    def bind(self, iface: str, max_version: int | None = None, min_version: int = 1) -> Proxy:
        """Bind the first global named `iface`, negotiating the version."""
        entries = self.globals.get(iface)
        if not entries:
            raise WaylandUnsupported(f"compositor does not offer {iface}")
        name, server_ver = entries[0]
        ver = min(server_ver, INTERFACES[iface][0], max_version or 1 << 30)
        if ver < min_version:
            raise WaylandUnsupported(f"compositor offers {iface} v{server_ver}, need v{min_version}+")
        return self.registry.bind(name, (iface, ver))

    def bind_all(self, iface: str, max_version: int | None = None) -> list[Proxy]:
        out = []
        for name, server_ver in self.globals.get(iface, []):
            ver = min(server_ver, INTERFACES[iface][0], max_version or 1 << 30)
            out.append(self.registry.bind(name, (iface, ver)))
        return out

    # -- sending ----------------------------------------------------------
    def _new_proxy(self, iface: str, version: int) -> Proxy:
        p = Proxy(self, self.next_id, iface, version)
        self.next_id += 1
        self.objects[p.id] = p
        return p

    def send(self, proxy: Proxy, request: str, args: tuple, *, deadline: float | None = None) -> Any:
        if self.closed:
            raise WaylandDisconnected("Wayland connection is closed")
        opcode, spec, since = _REQUESTS[proxy.iface][request]
        if since > proxy.version:
            raise WaylandUnsupported(f"{proxy.iface}.{request} needs v{since}, bound v{proxy.version}")
        given = iter(args)
        if len(args) != sum(1 for _, t, i in spec if not (t == "new_id" and i)):
            raise TypeError(f"{proxy.iface}.{request}: wrong number of arguments ({len(args)})")
        body = b""
        fds: list[int] = []
        created: list[Proxy] = []
        for _, typ, iface in spec:
            v = None if (typ == "new_id" and iface) else next(given)
            if typ == "int":
                body += struct.pack("<i", v)
            elif typ == "uint":
                body += struct.pack("<I", v)
            elif typ == "fixed":
                body += struct.pack("<i", int(round(v * 256)))
            elif typ == "string":
                b = v.encode() + b"\0"
                body += struct.pack("<I", len(b)) + b + b"\0" * _pad(len(b))
            elif typ == "object":
                body += struct.pack("<I", v.id if v is not None else 0)
            elif typ == "new_id":
                if iface is None:
                    iname, ver = v
                    b = iname.encode() + b"\0"
                    child = self._new_proxy(iname, ver)
                    body += struct.pack("<I", len(b)) + b + b"\0" * _pad(len(b))
                    body += struct.pack("<II", ver, child.id)
                else:
                    child = self._new_proxy(iface, proxy.version)
                    body += struct.pack("<I", child.id)
                created.append(child)
            elif typ == "fd":
                fds.append(v)
            else:
                raise NotImplementedError(typ)
        msg = struct.pack("<II", proxy.id, ((8 + len(body)) << 16) | opcode) + body
        self._write(msg, fds, deadline)
        if not created:
            return None
        return created[0] if len(created) == 1 else tuple(created)

    def _write(self, data: bytes, fds: list[int], deadline: float | None = None) -> None:
        anc = [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", fds))] if fds else []
        view = memoryview(data)
        if deadline is None:
            deadline = time.monotonic() + 1.0
        try:
            while view:
                if time.monotonic() >= deadline:
                    raise TimeoutError("compositor did not accept a request in time")
                try:
                    n = self.sock.sendmsg([view], anc)
                except BlockingIOError:
                    left = deadline - time.monotonic()
                    if left <= 0 or not select.select([], [self.sock], [], left)[1]:
                        raise TimeoutError("compositor did not accept a request in time")
                    continue
                if n == 0:
                    raise BrokenPipeError("compositor accepted zero bytes")
                anc = []
                view = view[n:]
        except OSError as e:
            self.close()
            raise WaylandDisconnected(f"compositor connection lost: {e}") from e

    # -- receiving --------------------------------------------------------
    def dispatch(self, timeout: float = 0.0) -> int:
        """Read what is available (waiting up to `timeout`) and run handlers."""
        if self.closed:
            raise WaylandDisconnected("Wayland connection is closed")
        r, _, _ = select.select([self.sock], [], [], max(0.0, timeout))
        if r:
            self._read()
        return self._process()

    def _read(self) -> None:
        while True:
            try:
                data, anc, flags, _ = self.sock.recvmsg(65536, socket.CMSG_SPACE(64 * 4))
            except BlockingIOError:
                return
            except ConnectionResetError as e:
                self.closed = True
                raise WaylandDisconnected(f"compositor connection lost: {e}") from e
            for level, typ, cdata in anc:
                if level == socket.SOL_SOCKET and typ == socket.SCM_RIGHTS:
                    a = array.array("i")
                    a.frombytes(cdata[: len(cdata) - len(cdata) % a.itemsize])
                    self.fds.extend(a)
            if not data:
                self.closed = True
                raise WaylandDisconnected("compositor closed the connection")
            self.rbuf += data

    def _process(self) -> int:
        count = 0
        while len(self.rbuf) >= 8:
            oid, word = struct.unpack_from("<II", self.rbuf)
            size, opcode = word >> 16, word & 0xFFFF
            if size < 8 or size > len(self.rbuf):
                if size < 8:
                    raise WaylandProtocolError("malformed message from compositor")
                break
            body = self.rbuf[8:size]
            self.rbuf = self.rbuf[size:]
            proxy = self.objects.get(oid)
            if proxy is None:
                self._discard_fds(body)
                continue
            events = INTERFACES[proxy.iface][2]
            if opcode >= len(events):
                continue
            name, spec, _ = events[opcode]
            args = self._unmarshal(spec, body, proxy.version)
            count += 1
            fn = proxy.handlers.get(name)
            if fn is not None:
                fn(*args)
        return count

    def _discard_fds(self, body: bytes) -> None:
        # Unknown (already destroyed) object: its fds, if any, would leak. We
        # never bind interfaces whose events carry fds except wl_keyboard,
        # which we do not use, so there is nothing to drain.
        return

    def _unmarshal(self, spec: tuple, body: bytes, version: int = 1) -> list[Any]:
        out: list[Any] = []
        pos = 0
        for _, typ, iface in spec:
            if typ == "int":
                out.append(struct.unpack_from("<i", body, pos)[0]); pos += 4
            elif typ == "uint":
                out.append(struct.unpack_from("<I", body, pos)[0]); pos += 4
            elif typ == "fixed":
                out.append(struct.unpack_from("<i", body, pos)[0] / 256.0); pos += 4
            elif typ == "string":
                (n,) = struct.unpack_from("<I", body, pos); pos += 4
                out.append(body[pos : pos + n - 1].decode(errors="replace") if n else None)
                pos += n + _pad(n)
            elif typ == "object":
                (i,) = struct.unpack_from("<I", body, pos); pos += 4
                out.append(self.objects.get(i))
            elif typ == "new_id":
                (i,) = struct.unpack_from("<I", body, pos); pos += 4
                self.objects[i] = Proxy(self, i, iface, version)
                out.append(self.objects[i])
            elif typ == "array":
                (n,) = struct.unpack_from("<I", body, pos); pos += 4
                out.append(bytes(body[pos : pos + n])); pos += n + _pad(n)
            elif typ == "fd":
                if not self.fds:
                    raise WaylandProtocolError("expected an fd that did not arrive")
                out.append(self.fds.pop(0))
            else:
                raise NotImplementedError(typ)
        return out

    def wait_until(self, pred: Callable[[], bool], timeout: float, step: float = 0.05) -> bool:
        deadline = time.monotonic() + timeout
        while True:
            if pred():
                return True
            left = deadline - time.monotonic()
            if left <= 0:
                return False
            self.dispatch(min(left, step))

    def roundtrip(self, timeout: float = 5.0) -> None:
        deadline = time.monotonic() + timeout
        done = []
        cb = self.send(self.display, "sync", (), deadline=deadline)
        cb.on("done", lambda serial: done.append(1))
        if not self.wait_until(lambda: bool(done), deadline - time.monotonic()):
            raise WaylandProtocolError("compositor did not answer a roundtrip")

    def close(self) -> None:
        if not self.closed:
            self.closed = True
            try:
                self.sock.close()
            except OSError:
                pass


class ShmBuffer:
    """A memfd-backed wl_shm buffer the compositor can write into."""

    def __init__(self, conn: Connection, shm: Proxy, width: int, height: int, stride: int, fmt: int):
        self.size = stride * height
        self.fd = os.memfd_create("wl-shm", os.MFD_CLOEXEC)
        os.ftruncate(self.fd, self.size)
        self.map = mmap.mmap(self.fd, self.size)
        self.pool = shm.create_pool(self.fd, self.size)
        self.buffer = self.pool.create_buffer(0, width, height, stride, fmt)
        self.width, self.height, self.stride, self.format = width, height, stride, fmt

    def data(self) -> bytes:
        return bytes(self.map)

    def destroy(self) -> None:
        try:
            self.buffer.destroy()
            self.pool.destroy()
        finally:
            self.map.close()
            os.close(self.fd)
