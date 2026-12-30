# Wayland desktop control (Hyprland first)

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

## What the user must set up (Hyprland)

Nothing is installed and nothing runs with extra privileges. Two things are needed:

1. **Emergency-stop bind.** Add this line to `hyprland.conf` (the backend never edits your config):

   ```
   bind = CTRL ALT, Escape, global, computer-use:emergency-stop
   ```

   Hyprland then delivers that chord to the backend through the `hyprland-global-shortcuts`
   protocol, even while another window has focus. At start-up the backend checks the bind through
   Hyprland's IPC (`hyprctl binds`), then fires it once (`dispatch global computer-use:emergency-stop`)
   and confirms it arrived. **If any step fails, `Wayland(None)` raises `WaylandUnsupported` and
   controls nothing.** There is no way to run without a working stop.
2. **Environment.** The process needs `WAYLAND_DISPLAY`, `XDG_RUNTIME_DIR` and
   `HYPRLAND_INSTANCE_SIGNATURE` (Hyprland sets all three for its own children).

Hyprland ships all the other protocols used (`wlr-screencopy`, `wlr-virtual-pointer`,
`virtual-keyboard`, `xdg-output`, `ext-idle-notify`). No portal, PipeWire or
`xdg-desktop-portal-hyprland` is needed.

## Behaviour

| Call | Result |
| --- | --- |
| `capture()` | One RGB image of the whole desktop in logical (layout) coordinates. Multiple monitors are stitched at their positions; unused space is black. |
| `perform(action)` | Returns `None`, or raises. Kinds: `move`, `click`, `doubleClick`, `rightClick` (`x`,`y`), `drag` (`x`,`y`,`toX`,`toY`), `scroll` (`x`,`y`,`dy`), `type` (`text`), `key` (`keys`). |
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

- **Emergency stop** (`"stop"`): the global shortcut above. It is checked between every step of an
  action, including between characters of `type` and between steps of a `drag`, and releases held input on interruption. A blocking IPC call can delay the stop.
- **Physical intervention** (`"pause"`), via three independent signals:
  1. `ext-idle-notify`: the compositor reports when *any* input device becomes active after being idle
     for 100 ms. Activity that was not caused by an action in flight latches a pause. After every action
     the backend waits for the desktop to go quiet again; if it never does, someone is using it.
     Before an action starts the desktop must already be quiet.
  2. Pointer position (Hyprland IPC `cursorpos`): after each pointer move the backend compares the real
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
- **Idle protocol v1 caveat.** Compositors that only offer `ext-idle-notify` v1 stay "not idle" while an
  idle-inhibitor (e.g. a video player) is active; then every action pauses itself and the desktop never
  looks quiet. Hyprland offers v2 (input-only), which does not have this problem.
- **Synthetic keycodes.** Characters not on a standard key are mapped to spare keycodes. Apps that read
  raw scancodes instead of keysyms (some games, remote-desktop viewers) may see unexpected keys.
- **Compositor binds can fire.** Injected key events go through the compositor like real ones, so typing
  a chord the user has bound (e.g. `Super+Return`) triggers that bind. Parent approval should be
  specific about `key` actions.
- **Rotated outputs are not supported**, and HiDPI is only handled through logical coordinates (see
  Unverified).
- **Capture is not private.** It captures what is on screen, including notifications and anything
  sensitive that is visible, exactly as the user sees it.
- **Portals are probe-only.** `wl_portal.probe()` reports whether `ScreenCast`, `RemoteDesktop` and
  `GlobalShortcuts` are offered; no portal session is opened and no PipeWire stream is read. The usual
  Hyprland portal backend offers ScreenCast but not RemoteDesktop, so the portal route could not inject
  input there anyway, and it would add a second consent dialog. The compositor protocols are used
  instead.
- Use one backend per desktop at a time. Two instances registering the same shortcut is untested.

## Verified, and not

Everything below was checked in a disposable, headless nested **sway 1.10 (wlroots 0.18)**; no real
user desktop was touched. Hyprland itself was **not available**.

The 64 Wayland tests cover the following behavior.

- Capture of two monitors of different sizes at different positions, with black gaps; click into a gap
  refused; window argument rejected.
- Click, right click, double click, drag, move and scroll direction on each monitor, as received by a
  real client (position, button codes, axis sign).
- Keyboard: modifier chords, named keys, and Unicode typing decoded with real libxkbcommon, with no
  keymap errors. The synthetic keymap compiles and round-trips every key; pool exhaustion recovers.
- Emergency stop (through an injected stop channel): stops before an action, mid-`type` and mid-`drag`
  with keys/buttons released, is not clearable with `reset()`, `close()` is idempotent, and the backend
  refuses to start without any stop channel.
- Physical intervention: a second pointer device nudging the cursor latches `"pause"`, even between
  chunks of long typing; `reset()` resumes; the backend's own input never causes a pause; stop outranks pause.
  Disabling this detection makes the tests fail (mutation-checked).
- Hyprland IPC conversation, against a **scripted fake IPC server** with the real sway pointer as ground
  truth: cursor verification, first-move correction through `movecursor`, refusal when the cursor will
  not land, drift between placement and press, drift mid-drag with the button released, the dispatcher
  allowlist (only `global` and `movecursor`; anything else, or arguments containing newlines or `;`, is
  refused), and the bind-verification logic with fake shortcut objects.
- Portal probe: on a private D-Bus session with `xdg-desktop-portal` running, it reports reachable with
  no ScreenCast or RemoteDesktop (no backend installed here); it degrades cleanly with no bus.

**Not verified** (no Hyprland, no GPU, no real input devices here):

- The real `hyprland_global_shortcuts_manager_v1` exchange and Hyprland's own `binds`, `cursorpos`,
  `dispatch global` and `dispatch movecursor` IPC replies. The fake follows the documented formats; if a
  real reply differs, the stop self-test fails and the backend refuses to start (it fails closed).
- That Hyprland's virtual-pointer absolute mapping matches the sway behaviour tested, and idle-notify v2.
- HiDPI / fractional scaling, rotated or mirrored monitors, and monitors with a negative origin
  (hit-testing is unit tested; real capture is not).
- Real keyboard/mouse hardware (virtual devices stood in for the human).
- Active portal sessions (ScreenCast / RemoteDesktop / PipeWire): not implemented.

## Running the tests

```
cd sidecar/computer_use/tests
python3 -m unittest discover -p 'test_wayland*.py'
```

No pytest is needed (pytest also collects them). The sway-based tests need a `sway` binary and are
skipped if none is found. A compositor-free subset is `python3 -m unittest test_wayland_unit
test_wayland_hyprland.StopBindTests test_wayland_hyprland.IpcSafetyTests`.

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
| `wl_guard.py` | Hyprland IPC, emergency-stop channel, idle watcher |
| `wl_portal.py` | Portal probe |
