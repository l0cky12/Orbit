# Computer Use on Linux and Windows

[Watch the composer start a desktop session](directory/hands-free.mp4) or see the [separate Chrome extension and its recording](https://github.com/l0cky12/Orbital-Chrome-Extension/tree/0131ce5d40612cc57b99f5efe86f01a18dc5f5b0/docs/proof).

## Start a session

1. Use a local Bot in the Linux app or the [experimental Windows setup](../windows.md#computer-use). Pick a model that accepts images and can locate controls. The tested model is Ollama `qwen2.5vl:3b`. Other configured providers use Skydocked's existing image adapters. An adapter accepting an image does not guarantee that the model understands it. Text-only models are unsuitable.
2. Close private content on every monitor. Use up to 2,000 characters per task and leave out attachments. Leave the application you want to control open behind Skydocked.
3. On Linux and Windows, send a clear desktop command such as “Switch to my text editor and type hello” directly in chat. You can also choose **+ → Start Computer Use**. Choosing it with a task already typed starts it immediately. Opening a link alone does not start Computer Use or identify a tab for follow-ups. For a recent task in the same chat, try “Scroll down” or “Click the second one”. Only the previous user task is carried forward, for up to two minutes. A new chat or unrelated message clears it. On Linux, simple web links open in Helium without screen sharing. Tasks that interact with a page use the full desktop. When the task starts, Skydocked controls the entire desktop without asking before each action. Your model receives screenshots of all monitors and the titles of open windows. The Skydocked window stays open, so an open chat can be in those screenshots. The bot cannot click or type in it. On [some Wayland desktops](#wayland) the window hides until the session ends.
4. For a narrower scope or input review, go to **Settings → Computer Use → Open Computer Use** instead. Windows asks to share the desktop for the current draft and review each input. On Linux choose a shared Chrome tab or a compatible X11 window and press **Start session**, or select **Entire desktop** and press **Start with review**. Check the point, text or shortcut before pressing **Allow once**. Do not approve requests for credentials or security prompts.
5. A hands-free session needs nothing from you and ends when the bot is done. Press **Esc** in any app, or **Stop** on the pill at the bottom of the screen, to end it early. This also works while the session starts. An Esc that the bot presses does not end it. A reviewed session also has **Pause** and **Resume**, and pauses on detected human activity. On [other Wayland desktops](#wayland) any touch of the mouse or keyboard ends a hands-free session. For a shared tab, use the page indicator to resume or Chrome's debugger bar to cancel. Start again to change scope.

## Send a task in Windows chat

After onboarding, use the main window with a local Bot. A request that only opens a page, such as “open x.com”, opens a new tab in the default browser right away. Nothing is captured or typed.

Add a task to work in the page, such as “open x.com and click Following”. This needs an available vision model. The task starts as soon as you send it, without a confirmation. A colored border and a pill show while it runs, and **Esc** stops it. Nothing starts if you change the draft, Bot or model before the checks finish. You can still choose review in Settings. Keep attachments and quoted replies separate.

Skydocked saves the task and final report in the local chat view. It does not put the screenshots or input history into the chat or send the report back to the ordinary agent. Check the application itself before relying on a model report. The rules that sort messages use English phrases and can miss unusual wording. The Bot then answers, and can still open a page. A message that only resembles a request, such as “Focus on the budget first”, stays a chat message. A leading `$cua-driver` asks for a driver that this build cannot invoke. Choose the separately labeled native alternative only if you want to switch methods. It starts at once.

Skydocked reads the default browser and the installed browsers from Windows. It notes which tab each browser window shows, opens the page, and binds the task to the window where a new tab appeared. It then checks the window, the process and the tab ID from Windows UI Automation before each input. Tabs inside a page, such as “For you” on a timeline, are not browser tabs. **Capture covers that window only.** Anything that floats above the window is part of the picture. A link that opens another tab ends the task. A message or a playing video does not. If the page moves on before an input is sent, Skydocked looks again.

A task for another app, such as “Open Spotify”, uses the whole desktop, with capture of every monitor. It also starts without a confirmation, so close private content first. Apps that Skydocked does not know need the word app or window, or “use Computer Use to”. Some Windows app packages and inaccessible tabs can prevent control. Do not use this for private material, transactions, credentials or system prompts. Firefox has not been tried with a live session.

## Work across apps

Open the applications you need and leave their windows unminimized. Desktop sessions send screenshots of all monitors and up to 20 eligible window titles to the selected model, including titles of covered windows. On Wayland this includes windows on other workspaces, but not in a scratchpad. GNOME, COSMIC, Cinnamon and Pantheon do not give out window titles, so the bot switches by clicking. Keep private apps closed. The model can request a window by its position in this list. Skydocked checks the title and local window identity again, verifies foreground activation and takes another screenshot before the next step. The window IDs stay local. Chrome tab and single-window shares never provide this list or accept app switches.

- [Linux recording](desktop/linux.mp4) and [screenshot](desktop/linux.png). In a disposable X11 session the purple pointer entered an expression in Mousepad, clicked 7, +, 5 and = in XCalc, then returned to Mousepad. The test read 12 from XCalc’s selection and verified the saved file contained `7 + 5 = 12`.
- [Windows API recording under Wine](desktop/windows.mp4) and [screenshot](desktop/windows.png). The Win32 supervisor under Windows Python switched between Wine’s Notepad and WordPad, typed separate notes and pressed Ctrl+S in each. The test checked both files, then moved the regular pointer to pause control, resumed and pressed Ctrl+Alt+Escape. A pending edit was discarded. The recording shows the older control strip.

Both recordings were made before the current border, pointer and pill. They used scripted proposals and real application input on isolated Xvfb desktops. The regular pointer stayed at (180, 510) during the edits. On X11 the bot pointer was purple in 463 of 466 frames with both pointers. Applications briefly changed its appearance in three frames. These tests covered the local supervisors. They did not exercise a live planner, packaged Tauri app or Windows host.

To repeat the Linux task, open a disposable empty file in Mousepad and open XCalc. Ask “Calculate 7 + 5 in Calculator and save the equation with the result in Notes.txt in Mousepad.” After stopping, read the file independently. For a scripted Win32 check on Linux, install Wine with Notepad and WordPad, Openbox, Xvfb, xcompmgr and xdotool. Give Windows Python access to Pillow and the checkout’s `sidecar` directory, then run `python3 sidecar/computer_use/tests/wine_desktop.py /path/to/python.exe`. It creates its own display and Wine prefix.

On Windows the bot’s pointer is a click-through overlay. The controller hit-tests the visible client area and sends window messages to the foreground application. Shortcuts use the shared keyboard. Windows can refuse foreground changes. Some custom controls, games and raw-input applications ignore these messages. There is no fallback to moving your regular pointer. Elevated apps, security prompts and secure desktops are unsupported. Restart after a display geometry change.

## Hands-free desktop control on X11

On X11, the composer action and the **Start hands-free** option in Settings both authorize clicks, typing and shortcuts in any app for this session. A small pill near the bottom center of the primary display says what the bot is doing, for example **Typing in Notepad**, and has a **Stop** button. While Skydocked stays open, the chat shows the same step above the message field with the full window title, for example **Typing in Inbox - Firefox**. In a browser, that names the open tab. Neither shows the typed text. The bot can make changes without another prompt, including sending a message or changing an account. Stay nearby. Use **Start with review** for sensitive tasks.

An arrow in the chosen color appears on the first pointer action. Skydocked creates a second XInput2 master pointer, so your mouse stays where you left it. Keyboard focus is shared. The bot can bring a different app to the front. Chrome can change the shape of your stationary pointer while the bot hovers over a link. If X11 cannot create or keep the separate pointer, pointer input fails without taking over yours. Stop removes the extra pointer.

You can move your mouse while the bot works. If you click, drag, scroll or press a key, the bot waits until you have let go and been quiet for one second, takes a new screenshot and continues from there. An action it had planned before that is discarded. When the task is done, the border fades, the pill shows **Done** and both leave the screen. **Stop** ends permission. Each new session requires a new choice. Window and tab sessions always require review.

[Watch the direct start in Chrome](directory/hands-free.mp4) which was recorded with the older control strip, or inspect [the composer action](directory/start.png), [the enabled account](directory/hands-free.png), [paused controls](directory/paused.png) and [the result after reload](directory/verified.png).

The recording uses the built React composer and the real Python supervisor in Chrome for Testing on Xvfb. A test bridge forwards the draft, model selection and desktop flag, hides the test window and restores it at the end. A script proposes the two clicks. The recorder reads both cursor images and their positions from XFixes. The purple pointer clicks at (1010, 544) and (1006, 662) while the regular pointer stays at (410, 587). The test clicks Pause, Resume and Stop on the strip. After a reload, Alex Lin is enabled and Alex Lee remains disabled. The recording uses no packaged Tauri app, live model or directory service.

## Wayland

Wayland has one pointer, so the bot moves yours. How you stop it depends on the desktop.

| Desktop | Permission | Stop a hands-free session | Switch between apps |
| --- | --- | --- | --- |
| Hyprland, Sway | None | Esc | Yes |
| niri, labwc, Wayfire, Phosh and other wlroots desktops | None | Touch the mouse or keyboard | Yes |
| KDE Plasma | The desktop asks every time | Touch the mouse or keyboard | Yes |
| GNOME, COSMIC | The desktop asks every time | Touch the mouse or keyboard | By clicking |
| Cinnamon, Pantheon | None | Touch the mouse or keyboard | By clicking |

**Stop** on the pill works everywhere. On Hyprland and Sway, the bot waits while you use the mouse or keyboard, takes a new screenshot after one quiet second and continues. Elsewhere a program cannot bind a key, so any touch ends the session. The pill says **Touch anything to stop** and the session begins after one second without input. On a very busy computer a short touch can be missed. Keep moving the mouse until the pill says **Stopped**. If you keep using the mouse or keyboard at the start, the session does not begin. With per-input review, a touch only pauses.

**Permission.** In GNOME's dialog turn on **Allow Remote Interaction**, choose every screen and press **Share**. In COSMIC's dialog choose the screens and press **Allow**. Skydocked does not store the permission.

**Clipboard.** GNOME cannot type a character that your keyboard layout lacks, such as **€** on a US layout. Skydocked pastes it instead, which replaces what you had copied. Terminals do not accept this. Cinnamon and Pantheon have the same limit without the clipboard. There the bot is told that it cannot type the character.

**Hyprland and Sway.** You do not need to edit your configuration. Skydocked asks the compositor to report Esc and checks that this works before it sends any input. It binds the key again after you reload your configuration, and removes it at the end. On Hyprland, the app in front receives your Esc too. On Sway, the Esc that stops the session does not reach the app, and Ctrl+Alt+Escape also works. With an older Hyprland configuration in `hyprland.conf`, only Ctrl+Alt+Escape stops the session, and the pill says so.

**The Skydocked window.** It stays open on X11, Hyprland and Sway. Other Wayland desktops do not tell Skydocked where its window is, so the bot could click in it. There the window hides during the session. On Hyprland and Sway the bot switches to another app by itself, but it cannot click an app where a Skydocked window may be on top. A mouse button that you hold still is not reported, so let go of it before you pause to think.

**Not supported.** Weston and Enlightenment on Wayland offer no way to control them. Skydocked says so and suggests an X11 session.

![Computer Use on Hyprland with two editors, a purple border and the pill at the bottom](desktop/hyprland.png)

This is Hyprland 0.57.2 in a virtual machine with scripted actions. See [how it works and what was checked](../../sidecar/computer_use/WAYLAND.md).

## Window managers on X11

The same scripted task ran in a virtual display on 18 setups: Cinnamon, which Linux Mint uses, Muffin, Marco (MATE), Metacity, Xfwm (Xfce), Enlightenment, Openbox, Fluxbox, IceWM, JWM, Window Maker, FVWM3, i3, bspwm, awesome, herbstluftwm, Qtile and xmonad. All switched to an editor, typed and saved the file with the pill at the bottom. xmonad needs its EWMH module. FVWM3 moves the pill a little to the left. Without a window manager, clicks work but switching between apps does not.

## Watch the pointer in Chrome

Open Chrome and sign in yourself. For example, ask “Find Alex Lin (alex.lin@example.com) in the test directory and enable that account.” Use X11 desktop control to watch the bot’s pointer move. To inspect each proposed click first, choose **Start with review** in Settings. Verify the full address and final state in the directory.

A colored outline marks the outer edge of the shared desktop, including while paused or waiting for approval. It fades to transparent over 16% of the shorter side of the screen, up to 220 pixels. Without transparency, X11 uses a six-pixel strip. Clicks pass through the outline. A popup can cover part of the outline until the next screenshot. Window and tab sessions do not show this outline.

The outline, the pointer and the mark in the pill share one color. It is purple at first. Change it in **Settings → Computer Use → Color**, or pick your own shade under **Any color**. The next session uses it. See [a session](overlay/session.png) and [the setting](overlay/settings.png).

[Watch the earlier Chromium test with per-input review](directory/session.mp4) or inspect the [approval](directory/approval-2.png), [account change](directory/enabled.png) and [result after stopping and reloading](directory/reloaded.png).

The recording starts at the local Python supervisor. A script supplied the goal, proposed two clicks and pressed **Allow once** for each. Skydocked moved the X11 pointer in Chrome for Testing on Xvfb. After Ctrl+Alt+Escape, the outline disappeared. Reloading the page confirmed that only Alex Lin was enabled. This exercise used no live service, model or chat client.

To repeat the task, open [the disposable directory](directory/directory.html) from a local checkout in a fresh browser profile. Both accounts should start disabled. Type “Enable Alex Lin (alex.lin@example.com) only.” in chat and choose **Start Computer Use**. Watch for **View account** on Alex Lin’s row and **Enable account**, then stop and reload. The page stores changes in that browser profile.

## Choose the smallest scope that works

| Scope | What Skydocked receives and does | Limits |
| --- | --- | --- |
| Chrome tab | The extension attaches to the tab chosen with its toolbar button. It sends viewport JPEGs and dispatches browser input in the tab. | The system pointer stays free. Other tabs are outside the share. Leaving the origin or disconnecting revokes it. No browser UI, file pickers or clipboard shortcuts. |
| X11 window | XComposite reads the window. Targeted X events stay inside its window tree. | Some toolkits ignore synthetic events. GTK and Qt controls that require XInput2 can refuse clicks. Separate dialogs are outside the target. No global input fallback. |
| X11 desktop | Root-window screenshots cover all monitors. XTEST moves the separate pointer and types on the shared keyboard. AT-SPI can add names and positions of visible controls in the active window. | A desktop session can affect any app. Use a 24 or 32 bit display with XInput2 master device creation, XTEST and SHAPE. Leave fullscreen if it covers the controls. |
| Windows desktop, experimental | Full virtual desktop, window titles, foreground controls and shortcuts. A chat task that names a page or app captures and controls only that window. A colored edge and pointer show the session. | Settings offer the desktop only. Requires [Windows Python and Pillow](../windows.md#computer-use). Tested under Wine. |
| Wayland desktop, experimental | Full desktop, outline, and window titles where the desktop gives them out. The bot moves your regular pointer. See [Wayland](#wayland). | Desktop only. No separate pointer. A key you press during a short input burst can go unnoticed. |

A window or tab restricts input and capture. The application can still act on that input, including saving files or opening links. The extension's socket trusts processes running as your Linux user. Only use it on a trusted account.

## Install

Debian and Ubuntu need `python3-gi gir1.2-gtk-3.0 python3-pil python3-xlib gir1.2-atspi-2.0` for the system Python. On Arch use `python-gobject gtk3 python-pillow python-xlib at-spi2-core`. Wayland also needs `python3-gi-cairo gir1.2-gtklayershell-0.1` on Debian and Ubuntu, or `python-cairo gtk-layer-shell` on Arch. GNOME, KDE Plasma, Cinnamon, COSMIC and Pantheon also need `gir1.2-gstreamer-1.0 gir1.2-gst-plugins-base-1.0 gstreamer1.0-pipewire gstreamer1.0-plugins-base`, or `gst-plugin-pipewire gst-plugins-base` on Arch. AppImage users need these on the host too.

For Chrome, follow [Skydrop Chrome Extension](https://github.com/l0cky12/Orbital-Chrome-Extension/tree/0131ce5d40612cc57b99f5efe86f01a18dc5f5b0). Load the unpacked extension and install its Linux native messaging host. Pin it and click its icon in the intended HTTP or HTTPS tab before starting. If Skydocked cannot connect, confirm that both processes use the same desktop login and click the icon again. A share lasts one connection.

## What leaves the computer

The local Tauri main window launches one Python controller. On X11 a helper creates the temporary pointer and removes it when the controller disconnects. Only the controller can operate the input backend. A remote Bot, a routine or a call to the planning endpoint cannot start it. The controller exchanges messages with the desktop process over pipes. The local agent service asks the selected model for one action with tools disabled. It validates the response before passing the proposal back.

The model receives the goal, screenshot, eligible window titles on desktop shares, accessible control labels when available, and up to 12 recent action descriptions including typed text. Hosted providers receive that data and may retain it. Skydocked does not add it to a conversation or a persistent action log. CLI providers can stage an image in a temporary file. The provider's own logging rules still apply.

Skydocked takes an observation before each decision and compares another local frame before acting. A resize or changed pointer target discards the proposal. Keyboard actions use a whole-screen comparison. Animation can cause retries, especially with keyboard actions. The next observation lets the model check the result. A model report is not independent proof of success. The controller stops at 32 decisions, before a consecutive duplicate click, drag, shortcut or text entry, or before a third identical movement or scroll.

## Reproduce the checks

Use test data. The scripts create disposable X servers, application profiles and test files. The model demo uses an already installed local model. It never uses a signed-in media account.

```bash
# In addition to the runtime packages, install pytest, Xvfb, xauth, Openbox,
# xdotool, x11-utils, x11-xserver-utils, x11-apps, xclip, Mousepad, ffmpeg, gir1.2-gstreamer-1.0,
# gstreamer1.0-plugins-base, and optionally sway and libxkbcommon.
export PYTHONPATH="$PWD/sidecar:$PWD/sidecar/computer_use"
SKYDOCKED_TEST_XVFB=1 xvfb-run -a python3 -m pytest -q sidecar/computer_use/tests
python3 sidecar/computer_use/tests/demo.py --record
python3 sidecar/computer_use/tests/benchmark.py
npm run build
python3 sidecar/computer_use/tests/demo.py --model qwen2.5vl:3b
npx vitest run test/computer-use.test.ts
npm --prefix app run build
node tools/visual/saving.mjs "Computer Use"
```

The [recording](native.mp4) uses scripted actions through the real X11 backend. The script verified Mousepad's saved file, switched back using Alt+Tab, verified the new contents, read 12 from XCalc after 7 + 5, then checked playing and paused states in a silent GTK/GStreamer player. The separate supervisor test clicked the GTK approval buttons on a disposable desktop and measured 22 to 54 ms between launching the stop chord and observing cancellation in three runs.

In a separate live model run the goal was to click Start once and report success when Playing appeared. The model made one correct click and no extra clicks. It recognized Playing on the second screenshot. GStreamer confirmed playback independently. The two calls took 147.01 and 69.18 seconds and used 2,794 context tokens and 29 output tokens in total. The script then pressed Space and verified pause. Earlier model trials produced invalid responses, which Skydocked rejected. This is one completed vision task with a test reviewer, not a general success rate.

In a ten-second idle Xvfb run at 1280 by 800, sampling every two seconds produced five JPEGs totaling 83,135 bytes. Taking one initial observation produced 16,627 bytes. Capture and encoding took 513 ms and 245 ms respectively in that sample. Skydocked sends images for decisions, with no fixed upload timer.

Hyprland 0.57.2 and 0.53.3 ran in virtual machines and Sway ran headless. See [what was checked](../../sidecar/computer_use/WAYLAND.md#verified-and-not). Physical hardware and branded Chrome remain unverified. The browser tests used headed Chromium. No Spotify account or real desktop was used.
