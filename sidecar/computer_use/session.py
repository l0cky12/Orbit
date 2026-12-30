"""Local, supervised Computer Use. The parent handles provider access over pipes."""

import json
import os
import select
import sys
import time

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("GdkPixbuf", "2.0")
gi.require_version("Pango", "1.0")
from gi.repository import GdkPixbuf, GLib, Gtk, Pango
from PIL import ImageDraw

from . import overlay
from .controller import Stopped, run, visible_controls
from .tab import Tab, TabInterrupted


def emit(event, **fields):
    print(json.dumps({"event": event, **fields}), flush=True)


def setup(draft, selection, direct_desktop=False):
    wayland = bool(os.getenv("WAYLAND_DISPLAY"))
    if direct_desktop is True:
        if wayland:
            raise RuntimeError("Hands-free control requires a separate pointer on X11. "
                               "On Wayland, open Computer Use in Settings for reviewed input.")
        if not draft.strip() or len(draft) > 2000:
            raise ValueError("Type a task of up to 2,000 characters in the chat first.")
        return draft.strip(), "desktop", None, True

    dialog = Gtk.Dialog(title="Computer Use")
    dialog.set_default_size(490, -1)
    dialog.add_button("Cancel", Gtk.ResponseType.CANCEL)
    hands_free = dialog.add_button("Start hands-free", Gtk.ResponseType.APPLY)
    start = dialog.add_button("Start session", Gtk.ResponseType.OK)
    content = dialog.get_content_area()
    content.set_border_width(20)
    content.set_spacing(12)

    def label(text):
        note = Gtk.Label(label=text, xalign=0)
        note.set_max_width_chars(55)
        note.set_line_wrap(True)
        content.add(note)

    label("What should Skydocked do?")
    goal = Gtk.Entry()
    goal.set_max_length(2000)
    goal.set_placeholder_text("Describe a task for this session")
    goal.set_text(draft if len(draft) <= 2000 else "")
    content.add(goal)
    label("Share one target")
    scope = Gtk.ComboBoxText()
    scope.append("tab", "Chrome tab shared through Skydrop Chrome Extension")
    scope.append("window", "One application window")
    scope.append("desktop", "Entire desktop, including all monitors")
    content.add(scope)
    target = Gtk.ComboBoxText()
    content.add(target)
    hint = Gtk.Label(xalign=0)
    hint.set_max_width_chars(55)
    hint.set_line_wrap(True)
    content.add(hint)
    label(f"Screenshots go to {selection['provider']} / {selection['model']}. "
          "X11 desktop sharing includes open app titles. The provider may retain this data. Close private content first.")
    label("Skydocked keeps the pictures out of chat history.")

    def ready(*_):
        chosen = scope.get_active_id()
        start.set_sensitive(bool(goal.get_text().strip() and chosen and
                                 (chosen != "window" or target.get_active_id())))
        hands_free.set_sensitive(chosen == "desktop" and start.get_sensitive())

    def choose(*_):
        chosen = scope.get_active_id()
        hands_free.set_visible(chosen == "desktop" and not wayland)
        start.set_label("Start with review" if chosen == "desktop" else "Start session")
        target.remove_all()
        target.set_visible(chosen == "window")
        if chosen == "window":
            try:
                if wayland:
                    raise RuntimeError("Window isolation is unavailable on Wayland.")
                from .x11 import windows
                for window in windows():
                    target.append(window["id"], window["title"])
                hint.set_text("Only compatible X11 windows accept targeted input.")
            except (ImportError, RuntimeError) as problem:
                hint.set_text(str(problem))
        elif chosen == "tab":
            hint.set_text("Click the extension in the intended tab before starting. Tab input leaves your mouse in place.")
        elif wayland:
            hint.set_text("On Wayland, desktop control moves your mouse. You approve each input.")
        else:
            hint.set_text("Skydocked uses its own pointer. With review, you approve each input. "
                          "Hands-free lets Skydocked click and type "
                          "in any app without asking again this session. It keeps going when you move your mouse. "
                          "Stay nearby. Ctrl+Alt+Escape stops control.")
        ready()

    goal.connect("changed", ready)
    scope.connect("changed", choose)
    target.connect("changed", ready)
    dialog.show_all()
    target.hide()
    hands_free.hide()
    ready()
    response = dialog.run()
    automatic = not wayland and response == Gtk.ResponseType.APPLY and scope.get_active_id() == "desktop"
    if not automatic and response != Gtk.ResponseType.OK:
        raise Stopped()
    result = goal.get_text().strip(), scope.get_active_id(), target.get_active_id(), automatic
    dialog.destroy()
    return result


def pump():
    while Gtk.events_pending():
        Gtk.main_iteration_do(False)


def button(box, text, action):
    widget = Gtk.Button(label=text)
    widget.connect("clicked", lambda *_: action())
    box.add(widget)
    return widget


def describe(action):
    kind = action["kind"]
    if kind == "focus":
        return "Switch to " + json.dumps(action["title"], ensure_ascii=False)
    if kind == "type":
        return "Type " + json.dumps(action["text"], ensure_ascii=False)
    if kind == "key":
        return "Press " + " + ".join(action["keys"])
    if kind == "scroll":
        direction = "down" if action["dy"] > 0 else "up"
        return f"Scroll {direction} by {abs(action['dy'])} steps at the circle."
    return {
        "click": "Click the circled spot.",
        "doubleClick": "Double-click the circled spot.",
        "rightClick": "Right-click the circled spot.",
        "move": "Move the pointer to the circle.",
        "drag": "Drag from circle 1 to circle 2.",
    }[kind]


STRIP_STYLE = b"""
#controls { background: #17181c; border: 1px solid #3a3c43; }
#controls.round { border-radius: 19px; }
#controls label { color: #f5f6f8; font: 600 13px "Inter", "Cantarell", "Noto Sans", sans-serif; }
#controls #status { margin: 0 6px 0 9px; }
#controls button { background: #3e3f44; border: 0; border-radius: 14px; margin: 0 4px 0 0;
    padding: 0; min-width: 28px; min-height: 28px; box-shadow: none; }
#controls button:hover { background: #5b5d65; }
#controls button:disabled { background: transparent; opacity: 0.4; }
"""


def picture(image):
    return GdkPixbuf.Pixbuf.new_from_bytes(GLib.Bytes.new(image.tobytes()), GdkPixbuf.Colorspace.RGB,
                                           image.mode == "RGBA", 8, image.width, image.height,
                                           image.width * len(image.mode))


def control_button(box, name, action):
    widget = Gtk.Button(valign=Gtk.Align.CENTER)
    widget.connect("clicked", lambda *_: action())
    widget.set_image(Gtk.Image.new_from_pixbuf(picture(overlay.glyph(name))))
    widget.set_always_show_image(True)
    widget.set_tooltip_text(name)
    widget.get_accessible().set_name(name)
    box.pack_start(widget, False, False, 0)
    return widget


class Monitor:
    def __init__(self, backend, scope, *, hands_free=False, color=overlay.DEFAULT_COLOR):
        self.backend = backend
        self.hands_free = hands_free and scope == "desktop"
        self.color = color
        self.parent = os.getppid()
        self.state = "active"
        self.tab_paused = False
        self.touched = None  # Hands-free: when the user last clicked or typed.
        if self.hands_free:
            backend.ignore_motion = True
        if scope == "desktop" and hasattr(backend, "show_desktop_border"):
            backend.color = color
            backend.show_desktop_border()
        self.window = Gtk.Window(title="Skydocked Computer Use")
        self.window.set_keep_above(True)
        self.window.set_accept_focus(False)
        self.window.set_resizable(False)
        self.window.set_decorated(False)
        self.window.set_name("controls")
        screen = self.window.get_screen()
        visual = screen.get_rgba_visual()
        if visual and screen.is_composited():
            self.window.set_visual(visual)
            self.window.get_style_context().add_class("round")
        style = Gtk.CssProvider()
        style.load_from_data(STRIP_STYLE)
        Gtk.StyleContext.add_provider_for_screen(screen, style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        self.window.connect("destroy", lambda *_: Gtk.StyleContext.remove_provider_for_screen(screen, style))
        self.window.connect("delete-event", lambda *_: self.set_state("stop"))
        box = Gtk.Box()
        self.mark = Gtk.Image.new_from_pixbuf(picture(overlay.mark(color)))
        self.mark.set_margin_start(12)
        box.pack_start(self.mark, False, False, 0)
        self.status = Gtk.Stack(name="status")
        target = "Chrome tab" if scope == "tab" else scope.title()
        self.label = Gtk.Label(label="Working" if self.hands_free else target, xalign=0, ellipsize=Pango.EllipsizeMode.END)
        self.status.add_named(self.label, "active")
        if not self.hands_free:
            self.status.add_named(Gtk.Label(label="Paused", xalign=0), "paused")
        if scope == "tab":
            self.status.add_named(Gtk.Label(label="Resume in Chrome", xalign=0), "tab")
        box.pack_start(self.status, True, True, 0)
        self.buttons = []
        if self.hands_free:
            # A fixed size keeps Stop in place while the text changes.
            box.set_size_request(overlay.PILL[0] - 2, overlay.PILL[1] - 2)
            self.label.set_max_width_chars(1)
        else:
            box.set_size_request(-1, overlay.PILL[1] - 2)
            # Moving toward Pause can already pause input. Never turn that click into Resume.
            self.pause_button = control_button(box, "Pause", self.pause)
            self.resume_button = control_button(box, "Resume", self.resume)
            self.resume_button.set_sensitive(False)
            self.buttons += [self.pause_button, self.resume_button]
        self.buttons.append(control_button(box, "Stop", lambda: self.set_state("stop")))
        self.window.add(box)
        box.show_all()

        def place(screen):
            display = screen.get_display()
            area = (display.get_primary_monitor() or display.get_monitor(0)).get_workarea()
            size = box.get_preferred_size().natural_size
            self.window.move(area.x + (area.width - size.width) // 2, area.y + area.height - size.height - 20)

        place(screen)
        handler = screen.connect("monitors-changed", place)
        self.window.connect("destroy", lambda *_: screen.disconnect(handler))
        self.window.show()
        if scope == "desktop" and hasattr(backend, "stack_border"):
            backend.controls = self.window.get_window().get_xid()
            backend.stack_border()

    def announce(self, action):
        """Say in the pill what the bot does next."""
        if self.hands_free:
            title = action["title"] if action["kind"] == "focus" else self.backend.front()
            self.label.set_text(overlay.caption(action, title))

    def finish(self, word):
        """Show how the session ended, then leave the screen."""
        for control in self.buttons:
            control.set_sensitive(False)
            control.set_opacity(0)
        self.mark.set_from_pixbuf(picture(overlay.mark(self.color, done=word == "Done")))
        self.label.set_text(word)
        self.status.set_visible_child_name("active")
        hold = overlay.HOLD_SECONDS[word]
        animate = Gtk.Settings.get_default().get_property("gtk-enable-animations")
        start = time.monotonic()
        faded = False
        while (passed := time.monotonic() - start) < hold + overlay.FADE_SECONDS:
            if not faded and hasattr(self.backend, "fade"):
                left = 1 - overlay.ease(passed / overlay.BORDER_FADE_SECONDS) if animate else 0
                self.backend.fade(left)
                faded = left == 0
            if animate and passed > hold:
                Gtk.Widget.set_opacity(self.window, 1 - overlay.ease((passed - hold) / overlay.FADE_SECONDS))
            pump()
            time.sleep(1 / 60)
        self.window.hide()
        pump()

    def set_state(self, state):
        self.state = state

    def pause(self):
        if self.state == "active":
            self.state = "paused"
            self.status.set_visible_child_name("paused")
            self.pause_button.set_sensitive(False)
            self.resume_button.set_sensitive(True)

    def resume(self):
        if self.state == "paused" and not self.tab_paused:
            self.backend.reset()
            self.state = "active"
            self.status.set_visible_child_name("active")
            self.pause_button.set_sensitive(True)
            self.resume_button.set_sensitive(False)

    def tick(self):
        pump()
        interrupted = self.backend.interrupted()
        if self.state == "stop" or interrupted == "stop" or os.getppid() != self.parent:
            raise Stopped()
        if isinstance(self.backend, Tab):
            if interrupted == "pause" and self.state in ("active", "review", "approved"):
                self.state = "paused"
                self.tab_paused = True
                self.pause_button.set_sensitive(False)
                self.status.set_visible_child_name("tab")
            elif self.tab_paused and interrupted is None:
                self.tab_paused = False
                self.resume()
        if interrupted == "pause" and self.state == "active":
            if self.hands_free:
                self.touched = time.monotonic()
                self.backend.reset()
            else:
                self.pause()
        time.sleep(0.02)

    def require_visible(self, window):
        if hasattr(self.backend, "require_visible") and not isinstance(self.backend, Tab):
            self.backend.require_visible(window.get_window().get_xid())

    def checkpoint(self):
        """Return True if the user stepped in, so the bot must look at the screen again."""
        self.tick()
        paused = self.state == "paused" or self.touched is not None
        while self.state == "paused":
            self.tick()
        # Let the user finish a click or a word first. Nothing needs to be pressed.
        while self.touched is not None and time.monotonic() - self.touched < overlay.QUIET_SECONDS:
            self.tick()
        self.touched = None
        self.require_visible(self.window)
        return paused

    def wait(self, seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            self.tick()

    def plan(self, observation):
        emit("plan", observation=observation)
        interrupted = False
        while not select.select([sys.stdin], [], [], 0)[0]:
            self.tick()
            interrupted |= self.state == "paused"
        line = sys.stdin.readline()
        if not line:
            raise Stopped()
        if interrupted:
            return {"action": {"kind": "wait"}}
        return json.loads(line)

    def approve(self, action, frame):
        if self.hands_free:
            return
        self.state = "review"
        self.pause_button.set_sensitive(False)
        window = Gtk.Window(title="Review Skydocked input")
        window.set_keep_above(True)
        window.set_accept_focus(False)
        window.set_position(Gtk.WindowPosition.CENTER)
        window.connect("delete-event", lambda *_: self.set_state("stop"))
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10, border_width=16)
        preview = frame.copy()
        preview.thumbnail((440, 240))
        draw = ImageDraw.Draw(preview)
        if action["kind"] == "drag":
            start = (action["x"] * preview.width, action["y"] * preview.height)
            end = (action["toX"] * preview.width, action["toY"] * preview.height)
            draw.line((start, end), fill="#f44121", width=3)
            draw.text(start, "1", anchor="mm", fill="black", stroke_width=2, stroke_fill="white")
            draw.text(end, "2", anchor="mm", fill="black", stroke_width=2, stroke_fill="white")
        for x, y in (("x", "y"), ("toX", "toY")):
            if x in action:
                center = (action[x] * preview.width, action[y] * preview.height)
                draw.ellipse((center[0]-9, center[1]-9, center[0]+9, center[1]+9), outline="#f44121", width=3)
        box.add(Gtk.Image.new_from_pixbuf(picture(preview)))
        summary = Gtk.Label(label=describe(action), xalign=0, wrap=True, max_width_chars=52)
        box.add(summary)
        button(box, "Allow once", lambda: self.set_state("approved"))
        button(box, "Stop session", lambda: self.set_state("stop"))
        window.add(box)
        window.show_all()
        visible_by = time.monotonic() + 0.2
        try:
            while self.state == "review":
                self.tick()
                if self.state == "review" and time.monotonic() >= visible_by:
                    self.require_visible(window)
                    visible_by = time.monotonic() + 0.5
        finally:
            window.destroy()
        if self.state == "stop":
            raise Stopped()
        if self.state != "approved":
            raise TabInterrupted("pause", "Tab paused during review.")
        self.backend.reset()
        self.state = "active"
        self.pause_button.set_sensitive(True)
        self.wait(0.3)


def connect(scope, target):
    if scope == "tab":
        return Tab()
    if scope == "window" and not target:
        raise RuntimeError("Select an application window first.")
    if os.getenv("WAYLAND_DISPLAY"):
        from .wayland import Wayland
        return Wayland(target)
    from .x11 import X11
    return X11(target)


def main():
    options = json.loads(sys.stdin.readline())
    color = overlay.parse_color(options.pop("color", None))
    goal, scope, target, hands_free = setup(**options)
    pump()
    backend = connect(scope, target)
    try:
        ui = Monitor(backend, scope, hands_free=hands_free, color=color)
        ui.wait(0.4)
    except BaseException:
        backend.close()
        raise
    controls = visible_controls if scope == "desktop" and not os.getenv("WAYLAND_DISPLAY") else lambda _: []
    return run(backend, ui, goal, scope, ui.plan, controls)


if __name__ == "__main__":
    try:
        emit("finished", message=main())
    except Stopped:
        emit("finished", message="Computer Use stopped.")
    except Exception as error:
        emit("failed", message=str(error) or "Computer Use stopped unexpectedly.")
