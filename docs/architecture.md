# Architecture

This document explains how the prototype is built and how the native application is planned around it.
Only the prototype exists today.
Everything under "Planned application" is a design for later milestones and has not been built or tested.

## The prototype

The prototype is a static page in `prototype/`.
It has no framework, no package dependencies, and no network requests.
Its job is to settle how the interface looks and behaves before any native code exists.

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

### Visual checks

`tools/visual/` renders the page in headless Chromium and compares it with the private captures.
It talks to the browser over a pipe, so it opens no network port.

Font hinting is off during capture.
With hinting on, Chromium moves letters to whole pixels, and the letter spacing no longer matches the reference.

The comparison script reports three things for each scene:

- The share of scored pixels that differ
- The distance between each pane edge and the same edge in the reference
- The shift of each text or control region

The edge distance is the pass condition, because the text and the artwork differ on purpose.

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

Milestone 2 turns the prototype into React components.
`tokens.css` moves across unchanged, and the comparison scenes run against the new page.
A mock core keeps the simulated replies until real services arrive in milestone 4.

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
The package takes its interface from `prototype/` or its React successor.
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
