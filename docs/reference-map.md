# Reference map

> **Historical.** This map describes the old Grok Bot captures that once guided the interface.
> The screenshot checker no longer reads those captures. It compares the current app with Skydocked's own baselines in `design/baselines/`. See `tools/visual/README.md`.

This document says which private reference capture backs each part of the interface.

The reference is private.
Git ignores `reference/`, `verification/`, and `tools/visual/fixtures/`, and none of them go into `dist/skydocked.html`.
The old comparison tools read the captures from `reference/transfer/reference/media/`.

## Collections

There are two collections, and both stay unchanged.

| Folder | Contents |
| --- | --- |
| `reference/transfer/reference/` | 162 images and 7 videos in `media/`, with `screens.csv` as the index |
| `reference/` | The older collection, in 16 numbered folders |

`screens.csv` lists 453 screens: 154 found, 284 missing, and 15 outdated.
A missing screen has no usable capture, so its design here is our own.

## Scored comparisons

Each row is one scene in `tools/visual/scenes.mjs`.
The capture and our render have the same pixel size.

| Scene | Capture | Theme | Layout | What it checks |
| --- | --- | --- | --- | --- |
| `main-dark` | `Y890.png` | Dark | Wide | All three panes in one window |
| `activity-dark` | `win-activity.png` | Dark | Default | Current pane widths, Bot details, composer |
| `activity-light` | `pc14-activity-light.png` | Light | Default | Bot details |
| `compact-dark` | `Y552.png` | Dark | Wide | Compact rail and an open question card |
| `library-dark` | `pc14-library-dark.png` | Dark | Default | Library page |
| `library-light` | `pc14-library-light.png` | Light | Default | Library page |
| `library-empty` | `pc14-library-empty-dark.png` | Dark | Default | Library with nothing in it |
| `menu-bot` | `pc14-roster-dark.png` | Dark | Default | Right-click menu on a Bot |
| `menu-composer` | `pc14-composer-dark.png` | Dark | Default | Attachment menu |
| `menu-message` | `pc14-read-dark.png` | Dark | Default | Message menu |
| `dialog-create-dark` | `pc14-create-dark.png` | Dark | Default | Create Bot dialog |
| `dialog-create-light` | `pc14-create-light.png` | Light | Default | Create Bot dialog |
| `palette` | `win-palette.png` | Dark | Default | Search with nothing typed |
| `palette-settings` | `pc14-palette-dark.png` | Dark | Default | Search with settings results |
| `find` | `pc14-find-match-dark.png` | Dark | Default | Find in chat |
| `dialog-shortcuts` | `win-keyboard.png` | Dark | Default | Keyboard shortcuts |
| `settings-dark` | `pc14-settings-dark.png` | Dark | Default | Settings |
| `settings-light` | `pc14-settings-light.png` | Light | Default | Settings |

## Captures without a scored scene

These captures guided a part of the interface, but no scene scores the result.

| Part | Captures |
| --- | --- |
| Compact rail, second view | `Y594.png` |
| Sort menu | `pc14-sort-dark.png`, `pc14-sort-light.png` |
| Account menu | `pc14-account-menu-dark.png`, `pc14-account-menu-light.png` |
| About dialog | `pc14-about-dark.png`, `pc14-about-light.png` |
| Connect apps | `pc14-apps-dark.png` |
| Voice picker | `pc14-voice-dark.png`, `pc14-voice-light.png` |
| Emoji picker | `pc14-emoji-dark.png` |
| Draft card | `pc14-draft-dark.png`, `pc14-draft-light.png` |
| Manage | `pc14-manage-dark.png`, `pc14-manage-light.png` |
| Right pane in light | `k340.png` |
| Three pulsing dots | `k315.png` |
| Pinned Bots and reactions | `demo-light.png`, `demo-dark.png` |

## Videos

The videos were studied as sampled frames.

| Video | What it shows |
| --- | --- |
| `demo.mp4` | A conversation with a new Bot |
| `k313.5.mp4` | Sending a message |
| `k332.8.mp4` | A Bot at work |
| `Y574.mp4` | The header opens the right pane while the center pane narrows |
| `Y839.mp4` | Creating a Bot, with a live avatar preview |
| `Y1174.mp4` | Opening the computer view |
| `cB134.mp4` | An older floating voice panel with a timer, a mute button, and an end button. The index marks it as outdated. |

## Captures left out of layout checks

| Capture | Reason |
| --- | --- |
| `P88`, `G281` | The reference notes exclude them from layout comparison |
| Details, Library, and Computer tabs | Outdated tab layout |
| `k*` | Zoomed crops with an unknown scale |
| Blurred areas in `pc14-*` | Everything outside the open menu or dialog is blurred |

## Masks

A mask removes an area from the pixel score.
It does not affect the measured edges.
Every mask in `scenes.mjs` states its reason:

- Replacement artwork
- An area that the reference blurs or redacts
- A control that differs between versions
- A value that cannot match, such as the number of search results
- A recording overlay or a scrollbar

## Fixtures

A fixture is a script that fills the page with the text of one capture, so that text positions can be compared.
Fixtures contain text copied from the reference.
They stay in `tools/visual/fixtures/`, which Git ignores.
The scored scenes need these fixtures, so a fresh clone cannot run them.
