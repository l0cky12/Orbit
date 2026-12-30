# Computer Use on Linux

[Watch the native test recording](native.mp4) or see the [separate Chrome extension and its recording](https://github.com/l0cky12/Orbital-Chrome-Extension/tree/0131ce5d40612cc57b99f5efe86f01a18dc5f5b0/docs/proof).

## Start a session

1. Use a local Bot in the Linux app. Pick a model that accepts images and can locate controls. The tested model is Ollama `qwen2.5vl:3b`. Other configured providers use Skydocked's existing image adapters. An adapter accepting an image does not guarantee that the model understands it. Text-only models are unsuitable.
2. Type a task in the draft, then open **Computer Use** in the composer menu. You can also open it in desktop settings. Skydocked leaves the draft unsent. The window shows the provider and model before the session starts.
3. Close private material. Select one scope. For a tab or window, press **Start session**. For the desktop, choose **Start with review** or **Start hands-free**. For a first test, use a disposable editor document and ask Skydocked to type a short word. Check the text yourself.
4. With review, check the marked point, text or shortcut before pressing **Allow once**. Stop if Skydocked picked the wrong control. Keyboard actions go to the focused application on the desktop. Shortcuts can start applications, switch workspaces or trigger system actions. Do not approve a request for credentials or a security prompt.
5. Use **Pause**, **Resume** or **Stop** on the control strip. Desktop input pauses on detected human activity. Use Ctrl+Alt+Escape on X11 or the configured emergency shortcut on Hyprland. For a shared tab, use the page indicator to resume or Chrome's debugger bar to cancel. Start again to change scope.

## Hands-free desktop control

**Start hands-free** authorizes clicks, typing and shortcuts in any app for this session. The control strip says **Hands-free**. The bot can make changes without another prompt, including sending a message or changing an account. Stay nearby. Use **Start with review** for sensitive tasks.

Moving the mouse or typing pauses control when detected. **Resume** continues the same session after a fresh observation. **Stop** ends permission. Each new session requires a new choice. Window and tab sessions always require review.

[Watch a hands-free run in Chrome](directory/hands-free.mp4) or [see the blue edge and controls](directory/hands-free.png). The local test script chose hands-free once and proposed two clicks. No approval dialog appeared. After the emergency stop and reload, Alex Lin was enabled and Alex Lee remained disabled. This test used a disposable directory and scripted actions.

## Watch the pointer in Chrome

Open Chrome and sign in yourself. For example, ask “Find Alex Lin (alex.lin@example.com) in the test directory and enable that account.” Choose **Entire desktop** to watch the system pointer move. Check the full address and proposed change before allowing the click, then verify the result in the directory.

On X11 a blue outline marks the outer edge of the shared desktop, including while paused or waiting for approval. On a composited X11 desktop, the blue edge fades to transparent within 24 pixels. Without transparency, it uses a six-pixel strip. Clicks pass through the outline. A popup can cover part of the outline until the next screenshot. Window, tab and experimental Wayland sessions do not show this outline.

[Watch the earlier Chromium test with per-input review](directory/session.mp4) or inspect the [approval](directory/approval-2.png), [account change](directory/enabled.png) and [result after stopping and reloading](directory/reloaded.png).

The recording starts at the local Python supervisor. A script supplied the goal, proposed two clicks and pressed **Allow once** for each. Skydocked moved the X11 pointer in Chrome for Testing on Xvfb. After Ctrl+Alt+Escape, the outline disappeared. Reloading the page confirmed that only Alex Lin was enabled. This exercise used no live service, model or chat client.

To repeat the task, open [the disposable directory](directory/directory.html) from a local checkout in a fresh browser profile. Both accounts should start disabled. Choose **Entire desktop**, review the marked clicks on **View account** for Alex Lin and **Enable account**, then stop and reload. The page stores changes in that browser profile.

## Choose the smallest scope that works

| Scope | What Skydocked receives and does | Limits |
| --- | --- | --- |
| Chrome tab | The extension attaches to the tab chosen with its toolbar button. It sends viewport JPEGs and dispatches browser input in the tab. | The system pointer stays free. Other tabs are outside the share. Leaving the origin or disconnecting revokes it. No browser UI, file pickers or clipboard shortcuts. |
| X11 window | XComposite reads the window. Targeted X events stay inside its window tree. | Some toolkits ignore synthetic events. GTK and Qt controls that require XInput2 can refuse clicks. Separate dialogs are outside the target. No global input fallback. |
| X11 desktop | Root-window screenshots cover all monitors. XTEST moves the pointer and types. AT-SPI can add names and positions of visible controls in the active window. | A desktop session can affect any app. Use a 24 or 32 bit display with XInput2, XTEST and SHAPE. Leave fullscreen if it covers the controls. |
| Hyprland desktop, experimental | Compositor capture, virtual pointer and virtual keyboard. The stop shortcut must pass a self-test. | No isolated window mode. Idle notification cannot distinguish every physical key during a short input burst. Other compositors without the required protocols and stop channel refuse to start. |

A window or tab restricts input and capture. The application can still act on that input, including saving files or opening links. The extension's socket trusts processes running as your Linux user. Only use it on a trusted account.

## Install

Debian and Ubuntu need `python3-gi gir1.2-gtk-3.0 python3-pil python3-xlib gir1.2-atspi-2.0` for the system Python. On Arch use `python-gobject gtk3 python-pillow python-xlib at-spi2-core`. AppImage users need these on the host too.

For Chrome, follow [Skydrop Chrome Extension](https://github.com/l0cky12/Orbital-Chrome-Extension/tree/0131ce5d40612cc57b99f5efe86f01a18dc5f5b0). Load the unpacked extension and install its Linux native messaging host. Pin it and click its icon in the intended HTTP or HTTPS tab before starting. If Skydocked cannot connect, confirm that both processes use the same desktop login and click the icon again. A share lasts one connection.

For Hyprland, add the following binding to your configuration and reload it. Skydocked does not edit the configuration.

```
bind = CTRL ALT, Escape, global, computer-use:emergency-stop
```

See [Wayland setup and limitations](../../sidecar/computer_use/WAYLAND.md). ScreenCast alone cannot send input. The portal probe found no RemoteDesktop service in the test environment. This implementation uses compositor protocols directly. It does not set up a PipeWire stream, request root privileges or fall back to XWayland.

## What leaves the computer

The local Tauri main window launches one Python controller. Only the controller can operate the input backend. A remote Bot, a routine or a call to the planning endpoint cannot start it. The controller exchanges messages with the desktop process over pipes. The local agent service asks the selected model for one action with tools disabled. It validates the response before passing the proposal back.

The model receives the goal, screenshot, accessible control labels when available, and up to 12 recent action descriptions including typed text. Hosted providers receive that data and may retain it. Skydocked does not add it to a conversation or a persistent action log. CLI providers can stage an image in a temporary file. The provider's own logging rules still apply.

Skydocked takes an observation before each decision and compares another local frame before acting. A resize or changed pointer target discards the proposal. Keyboard actions use a whole-screen comparison. Animation can cause retries, especially with keyboard actions. The next observation lets the model check the result. A model report is not independent proof of success. The controller stops at 32 decisions or before a third consecutive identical input.

## Reproduce the checks

Use test data. The scripts create disposable X servers, application profiles and test files. The model demo uses an already installed local model. It never uses a signed-in media account.

```bash
# In addition to the runtime packages, install pytest, Xvfb, xauth, Openbox,
# xdotool, x11-utils, x11-xserver-utils, x11-apps, xclip, Mousepad, ffmpeg, gir1.2-gstreamer-1.0,
# gstreamer1.0-plugins-base, and optionally sway and libxkbcommon.
export PYTHONPATH="$PWD/sidecar:$PWD/sidecar/computer_use"
ORBIT_TEST_XVFB=1 xvfb-run -a python3 -m pytest -q sidecar/computer_use/tests
python3 sidecar/computer_use/tests/demo.py --record
python3 sidecar/computer_use/tests/benchmark.py
npm run build
python3 sidecar/computer_use/tests/demo.py --model qwen2.5vl:3b
npx vitest run test/computer-use.test.ts
```

The [recording](native.mp4) uses scripted actions through the real X11 backend. The script verified Mousepad's saved file, switched back using Alt+Tab, verified the new contents, read 12 from XCalc after 7 + 5, then checked playing and paused states in a silent GTK/GStreamer player. The separate supervisor test clicked the GTK approval buttons on a disposable desktop and measured 22 to 54 ms between launching the stop chord and observing cancellation in three runs.

In a separate live model run the goal was to click Start once and report success when Playing appeared. The model made one correct click and no extra clicks. It recognized Playing on the second screenshot. GStreamer confirmed playback independently. The two calls took 147.01 and 69.18 seconds and used 2,794 context tokens and 29 output tokens in total. The script then pressed Space and verified pause. Earlier model trials produced invalid responses, which Skydocked rejected. This is one completed vision task with a test reviewer, not a general success rate.

In a ten-second idle Xvfb run at 1280 by 800, sampling every two seconds produced five JPEGs totaling 83,135 bytes. Taking one initial observation produced 16,627 bytes. Capture and encoding took 513 ms and 245 ms respectively in that sample. Skydocked sends images for decisions, with no fixed upload timer.

Headless Sway exercised real compositor input and two outputs with a simulated stop channel. Tests used a fake Hyprland IPC server. Physical hardware, real Hyprland, mixed DPI and branded Chrome remain unverified. The browser tests used headed Chromium. No Spotify account or real desktop was used.
