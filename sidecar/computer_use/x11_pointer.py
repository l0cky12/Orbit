"""A second XInput2 master pointer for desktop sessions."""

import secrets
import subprocess
import sys

from Xlib import X, display
from Xlib.ext import xinput, xtest
from Xlib.protocol import rq

try:
    from . import overlay
except ImportError:
    import overlay


# python-xlib does not expose these requests from XI2proto.h.
class AddMaster(rq.Request):
    _request = rq.Struct(rq.Card8("opcode"), rq.Opcode(43), rq.RequestLength(),
                         rq.Opcode(1), rq.Pad(3), rq.Card16("kind"), rq.Card16("length"),
                         rq.Card16("size"), rq.Opcode(1), rq.Opcode(1), rq.String8("name"))


class RemoveMaster(rq.Request):
    _request = rq.Struct(rq.Card8("opcode"), rq.Opcode(43), rq.RequestLength(),
                         rq.Opcode(1), rq.Pad(3), rq.Card16("kind"), rq.Card16("length"),
                         rq.Card16("device"), rq.Opcode(xinput.Floating), rq.Pad(5))


class SetClientPointer(rq.Request):
    _request = rq.Struct(rq.Card8("opcode"), rq.Opcode(44), rq.RequestLength(),
                         rq.Pad(4), rq.Card16("device"), rq.Pad(2))


class GetClientPointer(rq.ReplyRequest):
    _request = rq.Struct(rq.Card8("opcode"), rq.Opcode(45), rq.RequestLength(), rq.Pad(4))
    _reply = rq.Struct(rq.ReplyCode(), rq.Pad(1), rq.Card16("sequence_number"),
                       rq.ReplyLength(), rq.Bool("assigned"), rq.Pad(1), rq.Card16("device"), rq.Pad(20))


class ChangeCursor(rq.Request):
    _request = rq.Struct(rq.Card8("opcode"), rq.Opcode(42), rq.RequestLength(),
                         rq.Window("window"), rq.Cursor("cursor"), rq.Card16("device"), rq.Pad(2))


def _xi(d):
    d.xinput_query_version()
    return dict(display=d.display, opcode=d.display.get_extension_major("XInputExtension"))


def _master(d, name):
    return next((dev.deviceid for dev in d.xinput_query_device(xinput.AllMasterDevices).devices
                 if dev.name == name + " pointer" and dev.use == xinput.MasterPointer), None)


def _own_device(address, name):
    # X keeps master devices after disconnect. EOF also cleans up after a killed supervisor.
    d = display.Display(address)
    xi = _xi(d)
    try:
        AddMaster(**xi, kind=xinput.AddMaster, length=2 + (len(name) + 3) // 4, size=len(name), name=name)
        device = _master(d, name)
        if device is not None:
            print(device, flush=True)
            sys.stdin.buffer.read()
    finally:
        d.grab_server()
        try:
            device = _master(d, name)
            if device is not None:
                RemoveMaster(**xi, kind=xinput.RemoveMaster, length=3, device=device)
        finally:
            d.ungrab_server()
            d.sync()
            d.close()


def _arrow(root, color):
    points = [(round(x), round(y)) for x, y in overlay.ARROW]

    def bitmap(stroke):
        image = root.create_pixmap(32, 34, 1)
        gc = image.create_gc(foreground=0)
        image.fill_rectangle(gc, 0, 0, 32, 34)
        gc.change(foreground=1, line_width=stroke, join_style=X.JoinRound, cap_style=X.CapRound)
        image.fill_poly(gc, X.Complex, X.CoordModeOrigin, points)
        image.poly_line(gc, X.CoordModeOrigin, [*points, points[0]])
        gc.free()
        return image

    mask, fill = bitmap(7), bitmap(3)
    front, back = ([v * 257 for v in value] for value in (overlay.rgb(color), overlay.ink(color)))
    cursor = fill.create_cursor(mask, front, back, 1, 1)
    fill.free()
    mask.free()
    return cursor


class Pointer:
    def __init__(self, address, on_error, color=overlay.DEFAULT_COLOR):
        self.d = display.Display(address)
        self.d.set_error_handler(on_error)
        self.root = self.d.screen().root
        self.xi = _xi(self.d)
        self.name = "Skydocked-" + secrets.token_hex(8)
        flags = ["-E"] if sys.flags.ignore_environment else []
        self.owner = subprocess.Popen([sys.executable, *flags, "-B", __file__, address, self.name],
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        try:
            with self.owner.stdout as pipe:
                line = pipe.readline()
            if not line:
                raise RuntimeError("X11 could not create a separate Computer Use pointer.")
            self.device = int(line)
            SetClientPointer(**self.xi, device=self.device)
            self.cursor = _arrow(self.root, color)
            self.style()
        except BaseException:
            self.close()
            raise

    def style(self):
        # An application can override the root cursor on a child window.
        p = self.root.query_pointer()
        win = self.root
        for _ in range(32):
            ChangeCursor(**self.xi, window=win, cursor=self.cursor, device=self.device)
            win = win.translate_coords(self.root, p.root_x, p.root_y).child
            if not win:
                break

    def send(self, event, detail, x, y):
        # XTEST silently falls back to the user's mouse if a master disappears.
        # Keep removal and reassignment out of the check + dispatch interval.
        self.d.grab_server()
        try:
            client = GetClientPointer(**self.xi)
            if (not client.assigned or client.device != self.device or
                    _master(self.d, self.name) != self.device):
                raise RuntimeError("Computer Use lost its separate pointer.")
            xtest.fake_input(self.d, event, detail, X.CurrentTime,
                             self.root if event == X.MotionNotify else X.NONE, x, y)
        finally:
            self.d.ungrab_server()
            self.d.flush()
        if event == X.MotionNotify:
            self.style()
        else:
            self.d.sync()

    def close(self):
        try:
            self.d.close()
        finally:
            self.owner.stdin.close()
            self.owner.wait(timeout=3)


if __name__ == "__main__":
    _own_device(*sys.argv[1:])
