# Implementation checklist

This document records what is done, what is simulated, and what has not been tested.
The last full check run was on 2026-12-22.

| Milestone | Status |
| --- | --- |
| 1. Visual prototype | Approved on 2026-12-22 |
| 2. React components | Not started |
| 3. Native Linux application | Not started |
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
Milestone 2 adds storage for the rest.

### Simulated

The interface labels these as simulated or fictional.

- Bot replies, which follow seven fixed scripts
- Tasks and their progress
- Results of approvals and drafts, because nothing is sent or bought
- Dictation, voice chat, and read aloud, because there is no sound and no microphone access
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
| Open the prototype | Open `prototype/index.html` or `dist/orbit.html` in a browser |
| Build the single file | `node tools/build-prototype.mjs` |
| Run the interaction checks | `node tools/visual/interact.mjs` |
| Check the single file | `ORBIT_PAGE=dist/orbit.html node tools/visual/interact.mjs` |
| Compare all scenes | `tools/visual/run.sh` |
| Compare one scene | `tools/visual/run.sh main-dark` |

The comparison writes to `verification/`, which holds reference imagery and stays out of Git.
It needs Node, Python with Pillow and NumPy, a headless Chromium, the private captures, and the private fixtures.

## Milestone 2: React components

- [ ] Vite, React, and TypeScript project that uses `tokens.css`
- [ ] Components for every part of the prototype
- [ ] Bot creation and editing
- [ ] Search, settings, menus, dialogs, and shortcuts
- [ ] Mock data and all settings that survive a restart
- [ ] Comparison scenes and interaction checks against the new page

## Milestone 3: Native Linux application

- [ ] Tauri 2 application with a Rust core
- [ ] SQLite storage
- [ ] Wayland and Hyprland behaviour, with fractional scaling and tiled windows
- [ ] Quick Chat window
- [ ] Point and Chat
- [ ] Notifications and tray
- [ ] Optional configuration examples, never applied automatically

## Milestone 4: Model services

- [ ] Common interface for all services
- [ ] OpenAI, Anthropic, xAI, Gemini, OpenRouter, Ollama, and local compatible servers
- [ ] API keys in the Secret Service
- [ ] Streaming replies and clear error messages

## Milestone 5: Autonomous agents

- [ ] Agent execution, off by default
- [ ] Permission levels and approvals
- [ ] Sandboxed commands
- [ ] Routines
- [ ] Activity log
- [ ] Immediate stop control

## Milestone 6: Release

- [ ] `PKGBUILD`, desktop entry, and icon
- [ ] Installation and removal instructions
- [ ] Tests on a real Hyprland session
