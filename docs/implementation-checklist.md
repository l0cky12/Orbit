# Implementation checklist

This document records what is done, what is simulated, and what has not been tested.
The last full check run was on 2026-12-23.

| Milestone | Status |
| --- | --- |
| 1. Visual prototype | Approved on 2026-12-22 |
| 2. React components | Built on 2026-12-22, waiting for approval |
| 3. Native Linux application | Built on 2026-12-23, not yet tested on Hyprland |
| 4. Model services | Not started |
| 5. Autonomous agents | Not started |
| 6. Packaging and release | Not started |

## Milestone 1

- [x] Inspect the references, and sample the videos as frames
- [x] Record measurements as design tokens
- [x] Build the three-pane interface in dark and light themes
- [x] Draw original animated avatars
- [x] Write fictional conversations
- [x] Adapt the layout to narrow windows
- [x] Compare 18 scenes with the references and correct differences
- [x] Check the interactions in a browser
- [x] Build one self-contained file
- [x] Write the documentation
- [x] Visual approval, given on 2026-12-22

### Working

Each of these has at least one automated check in `tools/visual/interact.mjs`.

- Conversation switching, by click and by keyboard
- Pin, hide, and rename a Bot
- Create a Bot
- Send messages, with Enter to send and Shift+Enter for a new line
- Question cards, with single and multiple choice
- Approval cards and editable drafts
- Reactions, message menus, and copy
- Find in chat
- Search, with keyboard control
- Library search and filters
- Settings for theme and accent
- Every shortcut in the shortcuts dialog
- Right-pane toggle, compact sidebar, and drawers at narrow widths

### Kept after a reload

The prototype keeps four things in the browser's local storage: the theme, the compact sidebar, the right-pane toggle, and the selected Bot.
A reload resets everything else, including the accent, the other settings, new messages, and new or changed Bots.
Milestone 2 adds storage for the rest, in the React app.

### Simulated

The interface labels these as simulated or fictional.

- Bot replies, which follow seven fixed scripts
- Tasks and their progress
- Results of approvals and drafts, because nothing is sent or bought
- Voice chat and dictation in the browser preview. The desktop app supports both
- The Bot's computer, which is a drawn screen
- Files, images, and app connections
- Sharing, because no invitation is sent

### Not tested

- Any Hyprland or Wayland session, because the work was done on a machine without a display
- Any browser except headless Chromium
- WebKitGTK, which Tauri uses on Linux
- Screen readers
- Touch input on a real device

### Comparison results

All 64 measured edges are within 2 physical pixels of the reference, and the limit is 4.
116 of the 131 measured text and control regions are within 1 physical pixel.

"Scored" is the share of the window that counts toward the pixel comparison after masks.
It is low for menus and dialogs, because the reference blurs everything around them.
"Differs" is the share of scored pixels that differ by more than 24 of 255 levels.

| Scene | Scored | Differs | Edges | Largest edge offset | Regions within 1 pixel |
| --- | --- | --- | --- | --- | --- |
| `main-dark` | 96.6% | 3.81% | 9 | 1 | 19 of 20 |
| `activity-dark` | 48.3% | 1.05% | 7 | 1 | 13 of 13 |
| `compact-dark` | 98.7% | 1.66% | 6 | 1 | 10 of 12 |
| `library-dark` | 7.7% | 2.04% | 1 | 1 | 5 of 5 |
| `library-light` | 7.7% | 1.92% | 1 | 0 | 5 of 5 |
| `library-empty` | 15.2% | 1.32% | 0 | None | 3 of 4 |
| `activity-light` | 11.2% | 2.43% | 3 | 1 | 6 of 6 |
| `menu-bot` | 3.5% | 7.79% | 0 | None | 6 of 8 |
| `menu-composer` | 1.6% | 9.05% | 4 | 2 | 2 of 3 |
| `menu-message` | 2.7% | 8.80% | 0 | None | 3 of 6 |
| `dialog-create-dark` | 9.4% | 3.46% | 6 | 1 | 7 of 7 |
| `dialog-create-light` | 9.4% | 4.59% | 6 | 1 | 7 of 7 |
| `palette` | 3.1% | 2.53% | 3 | 1 | 2 of 2 |
| `palette-settings` | 16.4% | 2.18% | 4 | 1 | 4 of 5 |
| `find` | 0.7% | 3.54% | 4 | 1 | 1 of 2 |
| `dialog-shortcuts` | 34.3% | 3.86% | 0 | None | 9 of 10 |
| `settings-dark` | 44.7% | 3.42% | 5 | 1 | 7 of 8 |
| `settings-light` | 44.7% | 3.58% | 5 | 1 | 7 of 8 |

Two of the 15 larger offsets are menu separators.
A separator is a plain line, so its horizontal position cannot be measured this way.
The other 13 are 2 or 3 pixels.

`docs/design-specification.md` lists the known differences from the reference.

### Commands

| Task | Command |
| --- | --- |
| Open the prototype | Open `prototype/index.html` or `dist/skydocked.html` in a browser |
| Build the single file | `node tools/build-prototype.mjs` |
| Run the interaction checks | `node tools/visual/interact.mjs` |
| Check the single file | `SKYDOCKED_PAGE=dist/skydocked.html node tools/visual/interact.mjs` |
| Compare all scenes | `tools/visual/run.sh` |
| Compare one scene | `tools/visual/run.sh main-dark` |

The commands for the React app are in the section for milestone 2.

The comparison writes to `verification/`, which holds reference imagery and stays out of Git.
It needs Node, Python with Pillow and NumPy, a headless Chromium, the private captures, and the private fixtures.

## Milestone 2

- [x] Vite, React, and TypeScript project that uses `tokens.css`
- [x] Components for every part of the prototype
- [x] Bot creation and editing
- [x] Search, settings, menus, dialogs, and shortcuts
- [x] Mock data and all settings that survive a restart
- [x] Comparison scenes and interaction checks against the new page
- [x] Code review by GPT Sol
- [ ] Approval

### Check results

| Check | Result |
| --- | --- |
| Interaction checks on the React app | 64 of 64 |
| Interaction checks on the prototype | 64 of 64 |
| Checks for saving, loading, and Bot editing | 87 of 87 |
| Comparison scenes within 4 pixels | 18 of 18 |

Every scene has the same share of differing pixels, the same edge offsets, and the same region shifts as in the table for milestone 1.
The match score of the color swatches is 0.001 lower in `dialog-create-dark` and 0.002 lower in `dialog-create-light`.
The prototype gets the same scores when its hidden live region is off, because Chromium then smooths edges in a dialog differently.

`parity.mjs` finds two intended differences.
The version line reads "Milestone 2 build" instead of "Milestone 1 prototype".
The message field also carries its text in the markup, which is not visible.
It turns off the prototype's hidden live region, which the app does not have, and skips `aria-live` on the conversation.

### Kept after a reload

- Bots, with their name, look, order, section, and the apps they can use
- Messages, reactions, answers, approvals, and edited drafts
- Routines and their runs, the Library, and the example apps in Manage
- Unsent text for each Bot
- Theme, accent, tab, sort order, the selected Bot, and every setting
- The width of the sidebar, and whether the details pane of a wide window is open

In a narrow window, a side pane that covers the conversation is closed after a reload.
A task or routine run that was working is shown as stopped after a reload. A routine run that waits for approval still waits.
With `?demo` in the address, **Settings**, **Account**, **Sample data** puts the sample back. Without it, **Start over** leaves only the Chief of Staff.

### Simulated

Everything in the list for milestone 1 is still simulated.
The delay that shows the loading states is simulated too, and appears only with `?slow=1500` in the address.
Routines do not run on a schedule. **Run now** in the Routines window plays a simulated run that asks for approval.
**Attach files**, **Point and Chat**, **Teach a task**, and **Sign out** only show a notice.

### Differences from the prototype

- **Settings**, **Account** has a new row that puts the sample data back, with a confirmation.
- The app shows "Opening Skydocked" and "Loading conversation" while it loads.
- **Save** in the Manage dialog also saves the app switches, for that Bot only. **Cancel** changes nothing.
- The label of the computer window changes after **Wake up**.
- Read aloud continues when it is started again on the same message.
- A section or routine name that holds only spaces is ignored.
- Code inside the label of a link is shown. The prototype shows a digit in its place.
- Find marks "İ" when you search for "i", and marks the right letters after it.
- A running task folds on the first click and stays folded.
- **Move to section** is off for the primary Bot, and its submenu does not open.
- Shortcuts do nothing until Skydocked has opened.
- A notice appears when saved data cannot be read, or when a change cannot be saved.
- A notice stays on screen when the dialog under it closes.
- Notices and replies are announced with `document.ariaNotify`, because a screen reader hears nothing from a live region outside an open dialog.
  The conversation itself is not a live region, so each reply is announced once.
  The outcome of a request is announced too, and pictures are announced when they can be opened.
  A draft that is sent or discarded is announced by its notice alone.
  The title of a task is announced by the status line alone.

### Known limits

- The palette does not find messages in a conversation that is still loading. This happens only with `?slow=` in the address.
- A click on a notice that lies behind an open dialog closes the dialog, like any click outside it. The prototype does the same.
- Skydocked announces notices and replies with `document.ariaNotify`. Browsers older than Chrome 141, Edge 141, Firefox 150, and Safari 27 lack it, and announce nothing.
  WebKitGTK, which Tauri uses on Linux, is reported to lack it too. The desktop app may need its own way to announce.
- The status line is a live region that also shows when a message is read aloud. What a Bot is doing is not announced during that time, or while a dialog is open. The reply is.
  The title of a task that starts and ends while Skydocked is in a background tab is not announced. The reply is announced when you return.
  When you go back to a Bot that is still working, its task is announced again.
- When two announcements come close together, a screen reader may speak only the last one.
- A notice that is raised again while it is still on screen is not announced again. A held key would otherwise announce it many times.
- Below 620 pixels, the **Tab** key can reach the conversation header behind an open drawer. The prototype does the same.
- Two open windows overwrite each other. The last change is kept.
- While the browser's storage is full, nothing new is saved. The app says so once in each window.

### Not tested

The list for milestone 1 still applies.
These points are new:

- Local storage in a full Chrome, in Firefox, and in WebKitGTK
- Names typed with an input method editor
- Conversations with thousands of messages

### Commands

| Task | Command |
| --- | --- |
| Install the packages | `cd app && npm ci` |
| Open the app and reload it on each change | `cd app && npm run dev` |
| Check the types and build `app/dist/index.html` | `cd app && npm run build` |
| Run the two check suites that CI runs, after a build | `cd app && npm test` |
| Run the interaction checks | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs` |
| Run the checks for saving, loading, and Bot editing | `node tools/visual/saving.mjs` |
| Compare the app with the prototype | `node tools/visual/parity.mjs` |
| Run only the checks whose name contains a text | `node tools/visual/saving.mjs "deleted"` |
| Compare all scenes | `SKYDOCKED_PAGE=app/dist/index.html tools/visual/run.sh` |

## Milestone 3: Native Linux application

- [x] Tauri 2 shell around the existing `agentd` daemon, decided as Option A in [Architecture](architecture.md#the-desktop-app)
- [x] The React app in a native window, with replies from `agentd`
- [x] Sessions in the SQLite database of `agentd`, and interface state in a file that both windows share
- [x] Quick Chat window, in four layouts
- [ ] Choice of one Quick Chat layout
- [x] Tray icon and notifications
- [x] Optional Hyprland examples, shown and never applied
- [ ] Tests on a real Hyprland session, with tiled windows and fractional scaling
- [ ] Point and Chat

### Check results

These checks ran on a server without a desktop session, on a virtual X11 display.

| Check | Result |
| --- | --- |
| Rust unit tests | 14 of 14 |
| Rust tests of the connection to `agentd` | 10 of 10 |
| Tests for the connection between the interface and the shell | 21 of 21 |
| Interaction checks on the React app | 64 of 64 |
| Checks for saving, loading, and Bot editing | 87 of 87 |
| Launch check, which looks for the interface and then ends Skydocked with TERM, HUP, and KILL to see that `agentd` stops | Passed |

### Acceptance checks

| Check | Result |
| --- | --- |
| Skydocked opens in a desktop window with the interface of milestone 2 | Passed on X11 |
| Bots, messages, and settings survive a restart | Passed |
| Tiled windows and fractional scaling on Hyprland | Not tested |
| Hyprland features turn off elsewhere | Passed on X11, not tested on another Wayland compositor |
| Quick Chat opens from a GlobalShortcuts portal shortcut | Tested only with a stand-in for the portal |
| Notifications use the Freedesktop interface | Tested only with a stand-in for the notification service |
| The tray icon works with the bars that Hyprland users run | Passed in the Xfce panel, not tested in a Hyprland bar |
| Skydocked never edits the Hyprland configuration | Passed. The code has no write to it, and a sample file did not change. |
| Tested on a real Hyprland session | Not tested |

A stand-in is a small test program that answers in place of the real service.

### Known limits

- Replies come from the provider that `agentd` is set up with. Skydocked has no settings for it until milestone 4.
- Routines are saved in the window only and cannot run, because the desktop app has no commands for the routines in `agentd`.
- The Library, apps, and the computer view are still simulated.
- The desktop app does not update itself.
- A release build needs `agentd` on the `PATH`, or its location in `SKYDOCKED_AGENTD`. Milestone 6 packages both.
- GTK 3 does not support the Wayland protocol for fractional scaling. The compositor scales the window, so text can look soft.
- Some versions of the desktop portal refuse the Quick Chat shortcut until Skydocked is installed with a desktop file. A key that runs `skydocked --quick-chat` works without the portal.
- On Wayland an application cannot place its own window. Quick Chat needs the example window rules to appear where its layout belongs.
- A click on a notification may not bring Skydocked to the front on Wayland, because no activation token is passed on.
- When a Bot is deleted or Skydocked starts over, the old sessions stay in `agentd`. Starting over also keeps the saved facts.
- Skydocked reads the whole history again at each start.
- A reply that you read in Quick Chat still shows as unread in the main window.
- When `agentd` is missing or stops, a chat that already shows messages says so only after you send. A restart takes a few seconds.
- Some NVIDIA drivers may need `WEBKIT_DISABLE_DMABUF_RENDERER=1`.

### Commands

| Task | Command |
| --- | --- |
| Build the daemon and the interface | `npm ci && npm run build && cd app && npm ci && npm run build` |
| Build the desktop app and a Debian package for debugging | `npm --prefix app run tauri -- build --debug` |
| Run the Rust tests | `cd src-tauri && cargo test` |
| Start the built app and check it | `src-tauri/tests/launch.sh "${CARGO_TARGET_DIR:-src-tauri/target}/debug/skydocked" launch.png` |

## Milestone 4: Model services

- [ ] Common interface for all services
- [ ] OpenAI, Anthropic, xAI, Gemini, OpenRouter, Ollama, and local compatible servers
- [ ] API keys in the Secret Service
- [ ] Streaming replies and clear error messages

## Milestone 5: Autonomous agents

- [ ] Agent execution, off by default
- [ ] Permission levels and approvals
- [ ] Sandboxed commands
- [x] Routines in `agentd`, on cron and interval schedules
- [x] Routines window with run history, approvals, and stop, simulated in the browser
- [ ] Routines window connected to `agentd` in the desktop app
- [ ] Activity log
- [ ] Immediate stop control

## Milestone 6: Release

- [ ] `PKGBUILD`, desktop entry, and icon
- [ ] Installation and removal instructions
- [ ] Tests on a real Hyprland session
