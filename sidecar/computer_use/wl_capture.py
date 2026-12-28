"""Whole-desktop capture via wlr-screencopy, composed in logical coordinates."""

from __future__ import annotations

from dataclasses import dataclass

from PIL import Image

from .wl_wire import Connection, Proxy, ShmBuffer, WaylandError, WaylandUnsupported

# wl_shm format codes (DRM fourcc, plus the two legacy values) -> PIL raw mode
_FMT_RAW = {
    0: "BGRA",            # argb8888
    1: "BGRX",            # xrgb8888
    0x34324241: "RGBA",   # abgr8888
    0x34324258: "RGBX",   # xbgr8888
    0x34324752: "BGR",    # rgb888 (memory order B,G,R)
    0x34324742: "RGB",    # bgr888 (memory order R,G,B)
}
_FMT_10BIT = {0x30335258: "rgb", 0x30334258: "bgr"}  # xrgb2101010, xbgr2101010
Y_INVERT = 1


@dataclass
class Output:
    wl: Proxy
    xdg: Proxy
    name: str = ""
    x: int = 0
    y: int = 0
    w: int = 0
    h: int = 0


@dataclass(frozen=True)
class Layout:
    outputs: tuple[Output, ...]
    x: int
    y: int
    w: int
    h: int

    def locate(self, nx: float, ny: float) -> tuple[int, int]:
        """Normalized 0..1 desktop coordinate -> global logical pixel on a real output."""
        gx = self.x + min(int(nx * self.w), self.w - 1)
        gy = self.y + min(int(ny * self.h), self.h - 1)
        if not any(o.x <= gx < o.x + o.w and o.y <= gy < o.y + o.h for o in self.outputs):
            raise WaylandError(
                f"point ({nx:.3f}, {ny:.3f}) falls in a gap between monitors; refusing to guess a target"
            )
        return gx, gy


class Capturer:
    def __init__(self, conn: Connection):
        for iface in ("wl_output", "zxdg_output_manager_v1", "zwlr_screencopy_manager_v1", "wl_shm"):
            if not conn.has_global(iface):
                raise WaylandUnsupported(f"compositor does not offer {iface}")
        self.conn = conn
        self.xdg_mgr = conn.bind("zxdg_output_manager_v1", max_version=3)
        self.screencopy = conn.bind("zwlr_screencopy_manager_v1", max_version=3)
        self.shm = conn.bind("wl_shm", max_version=1)
        self._bound: list[Output] = []

    def _release(self) -> None:
        for o in self._bound:
            for p in (o.xdg, o.wl):
                try:
                    p.destroy() if p.iface == "zxdg_output_v1" else p.release()
                except Exception:
                    pass
        self._bound = []

    def layout(self) -> Layout:
        """Rediscover monitors (they can hotplug) and return the current layout."""
        self._release()
        outs: list[Output] = []
        for wl in self.conn.bind_all("wl_output", max_version=4):
            xdg = self.xdg_mgr.get_xdg_output(wl)
            o = Output(wl, xdg)
            xdg.on("logical_position", lambda x, y, o=o: setattr(o, "x", x) or setattr(o, "y", y))
            xdg.on("logical_size", lambda w, h, o=o: setattr(o, "w", w) or setattr(o, "h", h))
            xdg.on("name", lambda n, o=o: setattr(o, "name", n))
            outs.append(o)
        self.conn.roundtrip()
        self._bound = outs
        live = tuple(o for o in outs if o.w > 0 and o.h > 0)
        if not live:
            raise WaylandError("no active monitors reported by the compositor")
        x0 = min(o.x for o in live)
        y0 = min(o.y for o in live)
        x1 = max(o.x + o.w for o in live)
        y1 = max(o.y + o.h for o in live)
        return Layout(live, x0, y0, x1 - x0, y1 - y0)

    def capture(self, layout: Layout | None = None) -> Image.Image:
        layout = layout or self.layout()
        canvas = Image.new("RGB", (layout.w, layout.h), (0, 0, 0))
        for o in layout.outputs:
            img = self._grab(o)
            canvas.paste(img, (o.x - layout.x, o.y - layout.y))
        return canvas

    def _grab(self, o: Output) -> Image.Image:
        conn = self.conn
        frame = self.screencopy.capture_output(1, o.wl)  # include the cursor
        st = {"formats": [], "flags": 0, "done": False, "ready": False, "failed": False, "legacy": True}

        def on_buffer(fmt, w, h, stride):
            st["formats"].append((fmt, w, h, stride))
            if frame.version < 3:
                st["done"] = True

        frame.on("buffer", on_buffer)
        frame.on("buffer_done", lambda: st.update(done=True))
        frame.on("flags", lambda f: st.update(flags=f))
        frame.on("ready", lambda *a: st.update(ready=True))
        frame.on("failed", lambda: st.update(failed=True))
        try:
            if not conn.wait_until(lambda: st["done"] or st["failed"], 5.0) or st["failed"]:
                raise WaylandError(f"screencopy of {o.name or 'output'} failed before a buffer was offered")
            usable = [f for f in st["formats"] if f[0] in _FMT_RAW or f[0] in _FMT_10BIT]
            if not usable:
                raise WaylandUnsupported(
                    f"{o.name}: compositor only offered unsupported shm formats "
                    f"{[hex(f[0]) for f in st['formats']]}"
                )
            fmt, w, h, stride = usable[0]
            if abs(w / o.w - h / o.h) > 0.02 * max(1.0, w / o.w):
                raise WaylandUnsupported(
                    f"{o.name}: capture is {w}x{h} but the monitor is {o.w}x{o.h} logical; "
                    "rotated or transformed monitors are not supported"
                )
            buf = ShmBuffer(conn, self.shm, w, h, stride, fmt)
            try:
                frame.copy(buf.buffer)
                if not conn.wait_until(lambda: st["ready"] or st["failed"], 5.0) or st["failed"]:
                    raise WaylandError(f"screencopy of {o.name or 'output'} failed")
                data = buf.data()
            finally:
                buf.destroy()
        finally:
            frame.destroy()
        img = _to_rgb(data, fmt, w, h, stride)
        if st["flags"] & Y_INVERT:
            img = img.transpose(Image.FLIP_TOP_BOTTOM)
        if img.size != (o.w, o.h):  # HiDPI: bring to logical size
            img = img.resize((o.w, o.h), Image.LANCZOS)
        return img

    def close(self) -> None:
        self._release()


def _to_rgb(data: bytes, fmt: int, w: int, h: int, stride: int) -> Image.Image:
    if fmt in _FMT_RAW:
        mode = _FMT_RAW[fmt]
        img = Image.frombuffer("RGBA" if mode.endswith("A") else "RGB", (w, h), data, "raw", mode, stride, 1)
        return img.convert("RGB")
    try:
        import numpy as np
    except ImportError as e:  # pragma: no cover
        raise WaylandUnsupported("10-bit capture needs numpy") from e
    px = np.frombuffer(data, dtype="<u4").reshape(h, stride // 4)[:, :w]
    c0, c1, c2 = (px >> 20) & 0x3FF, (px >> 10) & 0x3FF, px & 0x3FF
    if _FMT_10BIT[fmt] == "bgr":
        c0, c2 = c2, c0
    rgb = np.stack([c0 >> 2, c1 >> 2, c2 >> 2], axis=-1).astype("uint8")
    return Image.fromarray(rgb, "RGB")
