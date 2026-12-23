# Architecture

This document explains how the prototype and the React app are built, and how the native application is planned around them.
The prototype and the React app exist today.
Everything under "Planned application" is a design for later milestones and has not been built or tested.

## The prototype

The prototype is a static page in `prototype/`.
It has no framework, no package dependencies, and no network requests.
It settled how the interface looks and behaves, and it stays in the repository as the approved design.
The React app is compared with it.

Browsers block ES modules on pages opened from disk, so the scripts are classic scripts.
They share one global object, `Orbit`.
`tools/build-prototype.mjs` joins the styles, scripts, and font into one file, `dist/orbit.html`.

### State and rendering

`scripts/store.js` holds the interface state in `Orbit.state`.
`scripts/data.js` holds the fictional Bots, conversations, and files in `Orbit.data`.

A change follows one path:

1. An action calls `Orbit.set` with new state, or edits the data and calls `Orbit.touch` with the name of the area it changed.
2. The store tells its listeners which keys changed.
3. `scripts/main.js` uses that list to choose which panes to render again.
4. Each pane updates a keyed list, and an entry is rebuilt only when its content changes.

The fourth step keeps running animations alive.
Without it, a new message would restart every avatar on the page.

All clicks go through one listener, which reads the `data-action` attribute of the element.
Keyboard shortcuts come from `Orbit.shortcuts` in `scripts/settings.js`.
The shortcuts dialog reads the same list.

### Message kinds

A conversation is a list of items.
Every item has an `id` and a `kind`, and the kind decides the other fields.

| Kind | Purpose | Main fields |
| --- | --- | --- |
| `time` | Time separator | `label` |
| `note` | Notice, such as the simulation notice | `label` |
| `event` | Something that happened, such as a new routine | `icon`, `lead`, `detail` |
| `text` | Message bubble with Markdown | `from`, `md`, `reaction`, `replyTo`, `author` |
| `question` | Question card with choices | `title`, `subtitle`, `options`, `multi`, `other`, `state`, `answer`, `otherText` |
| `tool` | Progress of a task | `title`, `app`, `state`, `took`, `steps`, `expanded` |
| `approval` | Request for permission | `app`, `icon`, `state`, `title`, `body`, `detail`, `rule`, `always`, `expanded` |
| `draft` | Message that waits for review | `app`, `icon`, `state`, `title`, `lead`, `leadValue`, `body`, `action` |
| `files` | Generated files | `from`, `items` |
| `images` | Generated images | `from`, `items` |

Four kinds have a `state` field, and each one allows only these values:

| Kind | States |
| --- | --- |
| `question` | `open`, `answered`, `skipped` |
| `tool` | `running`, `done` |
| `approval` | `open`, `processing`, `allowed`, `denied` |
| `draft` | `open`, `editing`, `sent`, `discarded` |

The native application is meant to keep these kinds.
The simulation in `scripts/simulate.js` produces the same items that a real agent would, so the interface does not need to know the difference.

## The React app

The app in `app/` is the approved prototype as React components in TypeScript.
It keeps the prototype's style sheets, class names, and `data-` attributes, so the same checks run against both.
Vite builds it into one file, `app/dist/index.html`, which opens from disk like the prototype.
The Bots are still simulated, and the app makes no network requests.

| Folder in `app/src/` | Contents |
| --- | --- |
| `core/` | The Bots and everything they own: types, sample data, reply scripts, and the simulated core |
| `ui/` | Interface state, user actions, shortcuts, and menu and dialog state |
| `components/` | The React components |
| `lib/` | A store, browser storage, a parser, and the icon paths |
| `styles/` | The style sheets of the prototype, plus `app.css` |

### The core

Components never change a Bot or a conversation themselves.
They read one immutable snapshot and call the commands of the `Core` interface in `core/types.ts`, such as `send`, `updateBot`, and `answer`.
`core/mock.ts` implements `Core` with the scripts in `core/script.ts`.
A real core can take its place behind the same interface, and the components do not have to change.

The interface state is separate.
`ui/state.ts` holds the theme, the open panes, the selected Bot, the drafts, and the settings.

A component subscribes to the part of the snapshot that it shows.
React then leaves every other component alone, which keeps the avatars moving while a reply arrives.

### Saved data

The app keeps one document in the browser's local storage, under the key `orbit`.
The document has two parts.

| Part | Contents |
| --- | --- |
| `world` | Bots, conversations, Library, routines, and connected apps |
| `view` | Theme, panes, selected Bot, drafts, and settings |

Opening Orbit saves nothing until something changes, even when the address names a Bot that is gone.
The document has no `world` until something in that part changes, and the app then opens the sample data.

`ui/session.ts` collects the changes of one action and writes the whole document once.
A reload never finds half of what the user did, such as an empty message field without the message that was sent from it.
The steps of a simulated reply are saved one at a time.
When the storage is almost full, a reload can show a finished task without the file that it created.
If the document does not fit in the storage, the last saved document stays, and the window shows a notice once.
The next change tries again and saves everything that is new since then.

The document has a version number.
`core/saved.ts` and `ui/state.ts` check every field when the document is read.
If the document cannot be read, the app copies it to `orbit.unreadable`, opens the sample data, and shows a notice.
If that key is taken, the app adds a number, such as `orbit.unreadable-2`, so an earlier copy is never replaced.
If there is no room for the copy, the app leaves the document in place and saves nothing over it.

New Bots, messages, and routines get a random ID, so a wrong clock cannot make the app use an ID twice.

A reply that is still being written does not continue after a reload.
A task that was running is shown as stopped, and an approval that was being processed is open again.

Two windows with the same storage overwrite each other, and the last change wins.
The native application needs one owner for the data instead.

Chromium can lose sight of the storage when a page is opened from a `file://` address.
In 3 of 418 reloads the page saw no saved data, although the data was still there.
Any change in such a window, even a new theme, would replace all of it.
This never happened in 515 reloads over HTTP, so use `npm run dev` for anything longer than a look.

### Address options

The checks use these options in the page address.

| Option | Effect |
| --- | --- |
| `theme=light` or `theme=dark` | Sets the theme |
| `bot=quill` | Opens a Bot |
| `layout=wide` | Uses the wider right pane and messages of some captures |
| `freeze` | Stops all motion, and neither reads nor writes saved data |
| `slow=1500` | Delays the first load and each conversation by 1500 ms, which shows the loading states |

The page also has a global object, `Orbit`, that the checks use to set up a scene.
It is part of the normal build, so that the tested file is the file that people open.
It can change all data on the page, so remove it from release builds before a real agent is connected.

## Visual checks

`tools/visual/` renders a page in headless Chromium and compares it with the private captures.
It talks to the browser over a pipe, so the browser opens no debugging port.

Font hinting is off during capture.
With hinting on, Chromium moves letters to whole pixels, and the letter spacing no longer matches the reference.

`compare.py` reports three things for each scene:

- The share of scored pixels that differ
- The distance between each pane edge and the same edge in the reference
- The shift of each text or control region

The edge distance is the pass condition, because the text and the artwork differ on purpose.

Three scripts need no private files:

- `interact.mjs` runs 64 interaction checks against the prototype, or against the page in `ORBIT_PAGE`.
- `saving.mjs` runs 86 checks for saving, loading, and Bot editing against the React app. It serves the page on `127.0.0.1` with a random port while it runs.
- `parity.mjs` puts the prototype and the React app in the same 116 states, and compares the markup, the position of each element, and every pixel.

`checks.mjs` holds what the first two share.
Each check runs in its own browser context, so no check sees the saved data of another.
CI builds the React app and runs the first two against it. It uses the full Chromium of the CI machine.

## Planned application

The native application uses Tauri 2, with Rust for the core and React with TypeScript for the interface.
The version details below were checked against the current Tauri 2 and Hyprland documentation on 2026-12-22.

```text
React interface
    │  commands and channels
Rust core
    ├── store        SQLite: Bots, messages, routines, files, activity log
    ├── providers    model services behind one trait
    ├── agents       task loop, tools, approvals, stop control
    └── desktop      Hyprland, portals, notifications, tray, secrets
```

The interface never talks to a model service, the file system, or the desktop directly.
It sends a command to the core, and the core decides whether the action is allowed.

### Interface

The interface is the React app described above.
In milestone 3 a client for the native core replaces `core/mock.ts`.
The simulated replies stay until real services arrive in milestone 4.

### Interface to core

Tauri offers events and channels for sending data to the interface.
Tauri's documentation says that events carry untyped JSON strings and do not suit large or fast streams.
Channels are ordered and built for streaming.
Model output and task progress therefore use a channel, `tauri::ipc::Channel<T>`, that is passed as a command argument.

By default, Tauri lets every window call every command that the application registers.
Orbit instead declares its commands in `build.rs` with `AppManifest::commands`.
Each window then gets only the permissions that its capability file lists.
The Quick Chat window, for example, can send a message but cannot change settings.

### Storage and secrets

SQLite holds the application data.
API keys go to the Secret Service, and the database stores only the name of the entry.
Logs never contain keys.

### Model services

Each service implements one Rust trait with a streaming reply, a tool-call format, and a list of what the model supports.
The planned services are OpenAI, Anthropic, xAI, Gemini, OpenRouter, Ollama, and local servers with an OpenAI-compatible interface.
The last three can share most of one implementation.

### Agents

An agent is a loop: ask the model, run a tool, return the result.
Agent execution is off until the user turns it on for a Bot.

- Each tool has a permission level: allowed, ask, or blocked.
- An action that needs permission stops the loop and creates an `approval` item.
- Commands run in a sandbox that sees only the folders the user selected.
- Every tool call goes to an activity log.
- The stop control ends the loop and its child processes at once.

There is no unrestricted computer access at any level.

### Hyprland and Wayland

Hyprland has two sockets in `$XDG_RUNTIME_DIR/hypr/$HYPRLAND_INSTANCE_SIGNATURE/`.

| Socket | Use | Rule |
| --- | --- | --- |
| `.socket.sock` | Requests, such as the window list | Open it, write, read, and close at once. Hyprland handles requests one at a time, and an open connection can freeze it for up to five seconds. |
| `.socket2.sock` | Events, such as a changed active window | Keep one connection open and read lines in the form `EVENT>>DATA`. |

On other compositors the `desktop` module turns these features off, and the rest of the application works as usual.

A global shortcut for Quick Chat goes through the XDG GlobalShortcuts portal.
The application registers a named shortcut, and the user binds a key to it in their own configuration.
Orbit can show an example line, but it never edits the Hyprland configuration.
The example has to match the installed version, because the configuration syntax differs between Hyprland versions.

Point and Chat uses the screenshot portal, voice input uses PipeWire, and notifications use the Freedesktop interface.

### Packaging

Milestone 6 adds a `PKGBUILD`, a desktop entry, and an icon.
The package takes its interface from `app/`.
It never includes `reference/`, `verification/`, or `tools/`.

## Open questions

The core is the user's decision, and it has to be made before milestone 3 starts.
This document plans a Rust core.
On 2026-12-22, `main` gained `agentd`, a Node daemon with sessions, approvals, an event log, and a local HTTP interface.
Building both would duplicate that work.

These points need research or a real Hyprland session, and milestone 3 settles them:

- Whether Tauri's tray support works with the bars that Hyprland users run
- Whether Tauri's own global shortcut plugin works on Wayland
- Whether to use the `hyprland-rs` library or a small client of our own
- How text looks at fractional scale factors under WebKitGTK, because the prototype was only checked in Chromium
- Which sandbox to use for agent commands
