"""A disposable GTK player with a silent audio stream and an independent playback log."""
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gst", "1.0")
from gi.repository import Gtk, Gst, Gdk

Gst.init(None)
pipeline = Gst.parse_launch("audiotestsrc is-live=true wave=silence ! fakesink sync=true")
window = Gtk.Window(title="Test player")
window.set_decorated(False)
window.move(0, 0)
window.set_default_size(640, 640)
button = Gtk.Button(label="Start")
css = Gtk.CssProvider()
css.load_from_data(b"button { background: #167747; color: white; font: bold 44px Sans; }")
button.get_style_context().add_provider(css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
button.set_halign(Gtk.Align.CENTER)
button.set_valign(Gtk.Align.CENTER)
button.set_size_request(340, 300)
window.add(button)


def toggle(*_):
    running = pipeline.get_state(0)[1] == Gst.State.PLAYING
    pipeline.set_state(Gst.State.PAUSED if running else Gst.State.PLAYING)
    actual = pipeline.get_state(Gst.SECOND)[1]
    button.set_label("Playing" if actual == Gst.State.PLAYING else "Paused")
    print(actual.value_nick, flush=True)
    return True


button.connect("clicked", toggle)
window.connect("key-press-event", lambda _, event: event.keyval == Gdk.KEY_space and toggle())
window.show_all()
print("ready", flush=True)
Gtk.main()
