# Wayland desktop control

`wayland.py` lets the parent app look at and drive the user's **visible** Wayland desktop, after the
parent has asked for consent. It never asks for consent itself: the parent shows its own prompt for
the session. It asks again for each action unless the user chose hands-free desktop control.

```python
from computer_use.wayland import Wayland, WaylandInterrupted

w = Wayland(None)                          # window must be None (see "Limitations")
img = w.capture()                          # PIL.Image, RGB, every monitor
w.perform({"kind": "click", "x": 0.5, "y": 0.5})
w.interrupted()                            # None | "stop" | "pause"
w.reset()                                  # clears "pause" once the user explicitly resumes
w.close()
```

All calls must come from the thread that created the object (`WaylandError` otherwise).

Check a machine before first use:

```
cd sidecar && python3 -m computer_use.wayland     # prints what is available; exit 0 if usable
```

## Setup

The user sets nothing up beyond the packages. Nothing runs with extra privileges and no configuration
file changes. The process needs `WAYLAND_DISPLAY` and `XDG_RUNTIME_DIR`, plus
`HYPRLAND_INSTANCE_SIGNATURE` or `SWAYSOCK`. The compositor sets them for its own children.

At start-up the backend arms Escape and proves that it arrives. **If any step fails,
`Wayland(None)` raises `WaylandUnsupported` and controls nothing.**

| | Hyprland | Sway |
| --- | --- | --- |
| Keys | Escape with any modifier (Lua). Ctrl+Alt+Escape (hyprlang), which cannot leave out a keyboard | Escape and Ctrl+Alt+Escape |
| Bind | `hyprland-global-shortcuts`, bound through IPC with `hl.bind` (Lua) or `keyword bind` (hyprlang) | `bindsym … computer-use:emergency-stop`, reported as an IPC `binding` event |
| The bot's own Escape | The bind leaves out virtual keyboards | Escape is not bound on virtual keyboards |
| The app in front | Receives the Escape too (`non_consuming`) | Does not receive it |
| Proof | Fires the same dispatcher and waits for the event | Types Ctrl+Alt+Escape on the bot's virtual keyboard and waits for the event |
| After a reload | Missing from `binds`, so it is bound again | Bound again without checking, for every keyboard that is plugged in by then |
| In a submap or mode | Works in every submap | Bound in the current mode |
| After a crash | The next session replaces it | The first press of Escape removes that one. Ctrl+Alt+Escape stays bound until a reload or the next session |
| At the end | Removed. With hyprlang it stays if the user has a bind on the same keys, because `unbind` removes both | Removed |

`keep()` runs before each action and once a second. Hyprland 0.55 and later can use a Lua
configuration, which changes the syntax of every IPC command. `j/status` tells which one is in use.
A `global, computer-use:emergency-stop` line from an earlier version is no longer needed. It does no harm.

Sway prefers a binding for one keyboard to a general one. The stop is bound to each keyboard by name, so
it wins over a general binding on the same keys, which works again after the session. A `bindsym` for the
same keys and the same keyboard is replaced until Sway reloads. A `bindcode` for them would still win.

Both compositors ship the other protocols used (`wlr-screencopy`, `wlr-virtual-pointer`,
`virtual-keyboard`, `xdg-output`, `ext-idle-notify`, `wlr-layer-shell`). No portal or PipeWire is needed.

## Three ways in

`Wayland` picks one at start-up. The rules for pausing, stopping and pacing are the same for all.

| | Hyprland, Sway | Other wlroots desktops | GNOME, KDE Plasma, COSMIC |
| --- | --- | --- | --- |
| Chosen when | Its IPC socket answers | The wlroots protocols exist | They do not, and the portal offers RemoteDesktop and ScreenCast |
| Capture, input | wlr-screencopy, virtual devices | Same | PipeWire frames, RemoteDesktop `Notify*` calls (`portal.py`) |
| Windows | IPC | `wlr-foreign-toplevel-management` | KDE: KWin's `WindowsRunner` service. Others: none |
| Stop | Shortcut | Touch | Touch |
| Person active | `ext-idle-notify` | Same | Same, or `org.gnome.Mutter.IdleMonitor` |
| Controls | Layer surfaces | Same | Same. On GNOME unmanaged X11 windows |

**Touch as the stop.** The desktop reports the bot's input and the person's the same way. After each burst the
backend stops and waits for quiet, which comes a fixed time after the last input. Quiet that comes late means
that someone else was active. The backend measures that time at start-up, and leaves out moments when the
compositor or its own process was held up. It listens after every 40 ms of its own input, so a normal tap of about
80 ms reaches into a pause. If one call to an overloaded desktop takes longer than the whole touch, the touch is
missed. This happened in 1 of 12 runs with a nudge of 0.25 s, at a load of 35 on 10 cores without a graphics card. If the person does not let go at the start, it refuses. If the desktop does not report input at all, the session does not start.

**Cinnamon and Pantheon** have no RemoteDesktop portal. `portal.MutterDesktop` uses the service of their window
managers that such a portal would use, `org.cinnamon.Muffin.RemoteDesktop` or `org.gnome.Mutter.RemoteDesktop`. It
shows no dialog. GNOME has it too, but there the backend insists on the portal, whose dialog protects the person.

**Differences found by running them.** Cinnamon ignores the Shift level of a symbol. GNOME swallows the first key of a session and cannot type characters that
the layout lacks. COSMIC marks its frames as flipped, ignores modifiers sent as symbols, and only counts the bot's
clicks as activity. KWin does not say which window is active.

## Behaviour

| Call | Result |
| --- | --- |
| `capture()` | One RGB image of the whole desktop in logical (layout) coordinates. Multiple monitors are stitched at their positions; unused space is black. |
| `perform(action)` | Returns `None`, or raises. Kinds: `move`, `click`, `doubleClick`, `rightClick` (`x`,`y`), `drag` (`x`,`y`,`toX`,`toY`), `scroll` (`x`,`y`,`dy`), `type` (`text`), `key` (`keys`). |
| `apps()`, `focus_app(id)` | Window titles on every workspace except the scratchpad and Skydocked's own, and a verified switch to one. |
| `interrupted()` | `"stop"` after the emergency stop (permanent), `"pause"` after physical input by the user (until `reset()`), else `None`. `"stop"` wins over `"pause"`. |
| `reset()` | Clears `"pause"` only. Never clears `"stop"`; create a new session after a stop. |
| `close()` | Releases everything. Idempotent. Afterwards `interrupted()` returns `"stop"`. |

- Coordinates are normalized 0..1 over the whole bounding box of all monitors. A point that lands in
  empty space between monitors raises `WaylandError` rather than being moved to a guess.
- `scroll`: `dy` is signed wheel ticks, positive = down (one tick = 15 px, as libinput reports a detent).
  1..100 ticks per action.
- `key`: `keys` are pressed in order and released in reverse, so `["Control", "a"]` is Ctrl+A. Names are
  XKB keysyms (`Return`, `Escape`, `F5`, `XF86AudioPlay`); `Control`, `Ctrl`, `Alt`, `Shift`, `Super`
  and `Enter` are accepted as aliases. Caps/Num/Scroll lock raise `WaylandUnsupported`.
- `type`: any Unicode text up to 5000 characters. The backend uploads a private keymap, so `é € 日本 😀`
  work whatever the user's layout is. `\n` presses Return and `\t` presses Tab.
- `perform` raises `WaylandInterrupted(reason)` (`reason` is `"stop"` or `"pause"`) if the action was
  blocked or cut short. Held keys and buttons are always released first. After `"pause"` the parent
  should ask the user whether to continue, then call `reset()`.
- Bad input raises `InvalidAction` (also a `ValueError`) before any input is sent.
- A lost compositor connection latches `"stop"`.

### How interruptions are detected

- **Emergency stop** (`"stop"`): the shortcut above. It is checked between every step of an
  action, including between characters of `type` and between steps of a `drag`, and releases held input on interruption. A blocking IPC call can delay the stop.
- **Physical intervention** (`"pause"`), via three independent signals:
  1. `ext-idle-notify`: the compositor reports when *any* input device becomes active after being idle
     for 100 ms. Activity that was not caused by an action in flight latches a pause. After every action
     the backend waits for the desktop to go quiet again; if it never does, someone is using it.
     Before an action starts the desktop must already be quiet.
  2. Pointer position (Hyprland IPC `cursorpos`; Sway does not report it): after each pointer move the backend compares the real
     cursor with where it put it. On the first move of an action a mismatch is corrected once with
     `movecursor`; if it is still off, the action fails with `WaylandError` and nothing is clicked. On
     later moves, and just before a button press, a mismatch means the user moved the mouse: pause.
  3. During `type`, every 8 characters the backend listens for activity before continuing.

## Limitations (read these)

- **No window targeting.** `Wayland("some window")` raises `WaylandUnsupported`: Wayland offers no
  isolated, consented way to capture or inject into one window, and this backend will not widen scope
  by doing it for the whole desktop instead. `window` must be `None`.
- **No XWayland, ever.** Nothing here talks to X11. X11-only programs that Hyprland shows are
  controlled only as ordinary pixels and input events on the Wayland desktop.
- **Keyboard intervention is only detected at quiet points.** The compositor reports "something was
  typed" the same way for the user and for the backend, so the backend only listens in the gaps
  (preflight, every 8 typed characters, after the action). A keystroke during a short chord can go undetected. Use the emergency stop for anything urgent.
- **A held mouse button is invisible.** The idle protocol reports movement and presses, not a button that
  is held still. A hands-free session can continue while the user pauses in the middle of a drag.
- **Idle protocol v1 caveat.** Compositors that only offer `ext-idle-notify` v1 stay "not idle" while an
  idle-inhibitor (e.g. a video player) is active; then every action pauses itself and the desktop never
  looks quiet. Hyprland offers v2 (input-only), which does not have this problem.
- **Synthetic keycodes.** Characters not on a standard key are mapped to spare keycodes. Apps that read
  raw scancodes instead of keysyms (some games, remote-desktop viewers) may see unexpected keys.
- **Compositor binds can fire.** Injected key events go through the compositor like real ones, so typing
  a chord the user has bound (e.g. `Super+Return`) triggers that bind. Parent approval should be
  specific about `key` actions.
- **Rotated outputs are not supported.** HiDPI is handled through logical coordinates.
- **Capture is not private.** It captures what is on screen, including notifications and anything
  sensitive that is visible, exactly as the user sees it.
- **Portals need a dialog.** The permission is asked for every session and never stored.
- Use one backend per desktop at a time. Two instances registering the same shortcut is untested.

## Verified, and not

`tests/wayland_desktop.py` runs the real supervisor over the same pipes as the desktop app. It switches
between two Mousepad windows, types, clicks and saves, and reads both files from disk. Then a person moves
the mouse, the configuration is reloaded, and the person presses the stop keys while the bot types. At
the end the person types and saves in the same window, which fails if a key is still held.

| Compositor | Where | The person |
| --- | --- | --- |
| Hyprland 0.57.2, Lua configuration | Virtual machine with a virtio GPU | The machine's emulated keyboard and mouse |
| Hyprland 0.53.3, `hyprland.conf` | Same | Same |
| Sway 1.11 | Same | Same |
| Sway 1.11 | Headless, two outputs, also in CI | A second set of virtual devices |
| labwc 0.20.3 and 0.9.3, Wayfire 0.11, Phoc 0.59 | Headless. labwc also in CI | Same |
| niri 26.12, COSMIC 1.12 | In a window of a headless labwc | Devices of the outer compositor on COSMIC, virtual ones on niri |
| GNOME: Mutter 51.2 and 50.1 | Headless, also in CI | Mutter's own remote desktop service, which also answers the dialog |
| Cinnamon: Muffin 6.8 | In a window on a virtual X display | xdotool on that display |
| Pantheon: Gala 9.0 | Headless | Mutter's remote desktop service |
| KDE: KWin 6.6 | Headless in CI | A second portal session, allowed without a dialog |

Both Hyprland versions passed with one monitor, and with a second one at a negative position and scale 1.25.
The unit and Sway tests cover the backend itself: capture across monitors, each action as a real client
receives it, keymaps decoded with libxkbcommon, interruption in the middle of typing and dragging, and the
Hyprland IPC conversation in both syntaxes.

**Not verified:**

- A physical computer with a real GPU, keyboard and mouse.
- Rotated or mirrored monitors, and 10-bit capture.
- Hyprland with `ecosystem:enforce_permissions`. It asks before the first screenshot.
- The full GNOME Shell, Plasma, Cinnamon and Pantheon desktops on Wayland. Only their window managers ran. The KDE dialog was not clicked.

## Running the tests

```
cd sidecar/computer_use/tests
python3 -m unittest discover -p 'test_wayland*.py'
```

No pytest is needed (pytest also collects them). The sway-based tests need a `sway` binary and are
skipped if none is found. A compositor-free subset is `python3 -m unittest test_wayland_unit
test_wayland_hyprland.StopBindTests test_wayland_hyprland.LuaStopBindTests
test_wayland_hyprland.IpcSafetyTests`.

To get sway without root: `apt-get download sway libwlroots-0.18 ...` and `dpkg -x` them into a scratch
directory, then point the tests at it with `WL_TEST_SWAY=/path/to/usr/bin/sway` and
`WL_TEST_SWAY_LIBS=/path/to/usr/lib/x86_64-linux-gnu`. The harness starts it headless
(`WLR_BACKENDS=headless`, two outputs, pixman renderer), so no display or GPU is needed.

## Files

| File | Purpose |
| --- | --- |
| `wayland.py` | `Wayland`, actions, interruption state machine, `diagnose()` |
| `wl_wire.py` | Minimal Wayland wire-protocol client (fd passing, shm), pure Python |
| `wl_protocols.py` / `wl_protocols_gen.py` | Protocol tables, generated from the XML by the second file |
| `wl_capture.py` | wlr-screencopy + xdg-output, multi-monitor composition |
| `wl_input.py` | Virtual pointer and keyboard |
| `wl_keys.py` | Key names, synthetic XKB keymap |
| `wl_guard.py` | Hyprland and Sway IPC, emergency-stop channels, idle watcher |
| `wl_portal.py` | Portal probe |
| `portal.py` | Capture, input, idle time and window list on GNOME, KDE Plasma and COSMIC |
