# Architecture

This document explains how the prototype, the React app, and the desktop app are built, and what is planned next.
Everything under "Planned application" is a design for later milestones and has not been built or tested.

## The prototype

The prototype is a static page in `prototype/`.
It has no framework, no package dependencies, and no network requests.
It settled how the interface looks and behaves, and it stays in the repository as the approved design.
The React app is compared with it.

Browsers block ES modules on pages opened from disk, so the scripts are classic scripts.
They share one global object, `Skydocked`.
`tools/build-prototype.mjs` joins the styles, scripts, and font into one file, `dist/skydocked.html`.

`prototype/chat-mockup/` is a proposal for a new chat design that matches the sidebar. The app does not use it yet.
Open `skydocked-chat.html` from that folder in a browser. After a change, run `node prototype/chat-mockup/build.mjs` to build it again.
`details.js` is the panel that opens from the name of a bot. `details-data.js` holds its example files, routines and computers.

### State and rendering

`scripts/store.js` holds the interface state in `Skydocked.state`.
`scripts/data.js` holds the fictional Bots, conversations, and files in `Skydocked.data`.

A change follows one path:

1. An action calls `Skydocked.set` with new state, or edits the data and calls `Skydocked.touch` with the name of the area it changed.
2. The store tells its listeners which keys changed.
3. `scripts/main.js` uses that list to choose which panes to render again.
4. Each pane updates a keyed list, and an entry is rebuilt only when its content changes.

The fourth step keeps running animations alive.
Without it, a new message would restart every avatar on the page.

All clicks go through one listener, which reads the `data-action` attribute of the element.
Keyboard shortcuts come from `Skydocked.shortcuts` in `scripts/settings.js`.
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

The desktop app keeps these kinds.
The simulation in `scripts/simulate.js` produces the same items that a real agent would, so the interface does not need to know the difference.

## The React app

The app in `app/` is the approved prototype as React components in TypeScript.
It keeps the prototype's style sheets, class names, and `data-` attributes, so the same checks run against both.
Vite builds it into one file, `app/dist/index.html`, which opens from disk like the prototype. The desktop app gets separate files instead (`SKYDOCKED_PAGE_FILES=1`), because its window then shows the page sooner.
The startup animation is plain HTML and CSS in `app/index.html` and `app/src/styles/splash.css`, so it shows before any script has run. `app/src/ui/splash.ts` opens it once Skydocked can be used. It must never delay that.
In a browser the Bots are simulated, and the app makes no network requests unless the address has the `agentd` option.

| Folder in `app/src/` | Contents |
| --- | --- |
| `core/` | The Bots and everything they own: types, the first Bot, sample data, reply scripts, the interview, and the simulated core |
| `native/` | The connection to the desktop app, and the Quick Chat window |
| `ui/` | Interface state, user actions, shortcuts, and menu and dialog state |
| `components/` | The React components |
| `lib/` | A store, browser storage, a parser, and the icon paths |
| `styles/` | The style sheets of the prototype, plus `app.css` and `routines.css` |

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

In a browser, the app keeps the `skydocked` document in the local storage, next to one for the interview and one for the memory.
The `skydocked` document has two parts.

| Part | Contents |
| --- | --- |
| `world` | Bots, conversations, Library, routines and their runs, and the example apps in Manage |
| `view` | Theme, panes, selected Bot, drafts, and settings |

Opening Skydocked saves nothing until something changes, even when the address names a Bot that is gone.
The document has no `world` until something in that part changes.

A new Skydocked has no document, and it opens with one Bot, the Chief of Staff in `core/fresh.ts`.
With `?demo` or `?freeze` in the address it opens the sample data instead, and the offline demo of the desktop app does the same.
A document from an older Skydocked opens with the Bots that it holds. If it has no `world`, the app opens the Bots which that Skydocked showed.

`ui/session.ts` collects the changes of one action and writes the whole document once.
A reload never finds half of what the user did, such as an empty message field without the message that was sent from it.
The steps of a simulated reply are saved one at a time.
When the storage is almost full, a reload can show a finished task without the file that it created.
If the document does not fit in the storage, the last saved document stays, and the window shows a notice once.
The next change tries again and saves everything that is new since then.

The document has a version number.
`core/saved.ts` and `ui/state.ts` check every field when the document is read.
If the document cannot be read, the app copies it to `orbit.unreadable`, starts over, and shows a notice.
If that key is taken, the app adds a number, such as `orbit.unreadable-2`, so an earlier copy is never replaced.
If there is no room for the copy, the app leaves the document in place and saves nothing over it.

New Bots, messages, and routines get a random ID, so a wrong clock cannot make the app use an ID twice.

A reply that is still being written does not continue after a reload.
A task that was running is shown as stopped, and an approval that was being processed is open again.

Two windows with the same storage overwrite each other, and the last change wins.
The desktop app has one owner for the data instead.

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
| `agentd` | Connects the Connect apps dialog, BYO Cloud in Boxes, and the rooms to an `agentd` behind the same address |
| `slow=1500` | Delays the first load and each conversation by 1500 ms, which shows the loading states |

The page also has a global object, `Skydocked`, that the checks use to set up a scene.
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

- `interact.mjs` runs 64 interaction checks against the prototype, or against the page in `SKYDOCKED_PAGE`.
- `saving.mjs` runs 87 checks for saving, loading, and Bot editing against the React app. It serves the page on `127.0.0.1` with a random port while it runs.
- `parity.mjs` puts the prototype and the React app in the same 116 states, and compares the markup, the position of each element, and every pixel.

`checks.mjs` holds what the first two share.
Each check runs in its own browser context, so no check sees the saved data of another.
CI builds the React app and runs the first two against it. It uses the full Chromium of the CI machine.

## The desktop app

On 2026-12-23 the user chose the core.
The desktop app is a Tauri 2 shell in `src-tauri/` around `agentd`, the Node daemon in `src/`.
`agentd` is not rewritten in Rust.

```text
React interface (app/)
    │  commands and channels
Rust shell (src-tauri/)
    ├── windows, tray, notifications, shortcut, Hyprland
    ├── interface data: names, settings, drafts
    │  HTTP and server-sent events on 127.0.0.1
agentd (src/)
    ├── SQLite: sessions, messages, approvals, memories, shared dictionary, schedules
    └── files: secrets, skills
```

The interface never talks to `agentd`, the file system, or the desktop directly.
The shell holds the token of `agentd`, and the page cannot read it.

### Library transfers

On Linux and Windows the local daemon publishes the workspace path and its filesystem identity in the private `endpoint.json`.
On Windows the shell matches the volume and file index of the opened root, then opens each component relative to the checked parent handle. It rejects reparse points, alternate data streams and non-files.
On Linux the shell checks the owner and permissions of the daemon home, matches the opened directory to that identity and uses `openat2` to read regular files beneath it without following symbolic links.
For local previews it applies the same text and image limits as the API. Downloads copy at most the size seen at open into a temporary file, sync it and publish it under an unused name.
If the local read is unavailable, the shell uses the authenticated API. A remote Home connection always uses the API.
The desktop requests raw image previews over the API and still accepts JSON from older daemons. It checks the path, type, size and 8 MiB limit before handing the image to the page.
Home can reuse a connection across transfers. It offers gzip for text previews and text downloads from 32 KiB through 8 MiB. The desktop verifies the compressed stream and limits the decoded size before saving it. Each request still requires a valid device token. Downloads stream into a temporary file and sync before publication.

The composer prepares up to three attachments at a time and lists them in selection order.
On Linux, a picker selection can use a copy-on-write clone when the source and workspace support it.
The page sends the selection index with the checked bytes. Only the main window’s WebKit dialog supplies a source path.
The shell checks the workspace identity and tries to clone a regular file into an unnamed file.
It compares every byte of a clone against the checked upload. If the source is unavailable, differs or cannot be cloned, the shell writes the checked bytes to a fresh unnamed file instead.
For two or three picker uploads started together, the composer sends a shared ID and an estimated file count.
On Linux the shell starts writeback for each ordinary copy before linking the completed file under a fresh name.
Copies in the same group wait up to 75 ms for one another before syncing. A different group releases the previous one.
Single files and clones skip the wait. Missing files, cancellations or unsupported writeback can reduce the group size.
Each of these Linux saves syncs both the file and its directory before reporting success.
The shell uses the daemon for names that need cleaning, unverified workspaces and filesystems that cannot create or link unnamed files.
The desktop uses the binary PUT route for uploads through the daemon.

On Windows the daemon queues a JSON header and the exact number of raw bytes on the storage helper's pipe.
The helper reads requests in order, writes within the workspace root, syncs the temporary file and renames it.
A refused write consumes the rest of its payload so the next request starts at a header. A short payload ends the helper without publishing the partial file.

### First run

The Chief of Staff of a new Skydocked asks for the name of the user, and then what the user wants to call it.
`core/interview.ts` holds the questions. They are scripted, so the interview works before a provider is set up.
The name of the user becomes a fact in the memory of `agentd`, which every later conversation can use.
The name of the Bot goes to the Bots list first. When that list is on the disk, the name goes to `agentd` as the title of the Bot's session. When the disk or `agentd` refuses, the Bot gets its old name back. Every message from the desktop also carries the current name of its Bot, in front of the instructions in `persona`, so the model knows a later name too. The title of a session never changes.
The interview keeps its position in a document under the key `interview`, so it goes on after a restart and does not ask an answered question again.
The document also holds an answer while that answer is on its way. The answer waits until the document is on the disk, because a memory that is ahead of the document would make the next start ask again. When Skydocked closes before the answer is confirmed, the interview sends the same answer again, and `agentd` keeps one copy of the fact and one session for the Bot. An answer that the disk, the browser storage or `agentd` refuses goes back to the composer.
Before it saves an answer, the interview reads the document again. When another tab went further or skipped the interview, it follows that tab, saves nothing, and leaves the text in the composer.
When another tab is still saving an answer to the same question, that answer settles the question, even if the user skips it here.
The user can skip one question or the whole interview. The first real message to the Chief of Staff, for example from Quick Chat, ends the interview. An answer that is on its way when the interview ends or is skipped is still saved, and the next launch asks nothing more. Until it is saved, a message to the Chief of Staff stays in the composer of the main window. A Skydocked that already has saved data is never interviewed.

A new user first sees a page about themselves and their Bot: a name, a name for the Bot, its look, and topics to get help with. Every answer is optional. These two names are the questions of the interview, so the interview starts only when the user closes setup before giving an answer or choosing Continue.
`core/introduction.ts` keeps the answers in a document under the key `introduction`, because setup can be closed before `agentd` has started. When setup closes, the Bot gets its name and look, and that list goes to the disk before the document says `given`. A crash before that makes the next launch do it again. After it, each name stays in the document until `agentd` has it. A name that `agentd` refuses is taken back and the user is told, and a name that the user gave the Bot in the meantime stays. The topics choose the ideas for the first message in `topics.ts`. They do not go to the memory. Someone who opens setup again, or who uses Skydocked Home, does not see this page.
`Host.tsx` shows the user's Bot at the top of setup. `moodOf` turns the state of setup into what the Bot does, and only `ready` makes it celebrate. The motion is in `onboarding.css`. It changes only `transform`, `opacity` and colors, and it is off with reduced motion.

The page with the AI accounts follows. `setupOf` in `components/onboarding/setup.ts` turns the state of `agentd`, the latest look at the providers and the chosen model into one `Setup` value, and only `ready` looks like success. A saved key that its provider refused counts as not confirmed. The wizard opens at each start until the user closes it. A look at the offline demo does not count as closing it. Settings, General opens it again.
`checkCommands` in the same file finds out whether Bots can run commands. `GET /v1/tools` leaves out `run_command` when the sandbox test failed, and the diagnostics have the reason. The result never changes `Setup`, because chat works without commands.
The first words in the chat come when the wizard closes, so a screen reader does not speak a question that the wizard covers. While a question is open, the composer names the expected answer. `Starters.tsx` offers first messages. It writes one in the composer and skips the interview, but it never sends one.

`components/onboarding/SetupBars.tsx` shows "Connect an AI account to get answers" above the composer while no provider can answer, with a button that opens the wizard. Quick Chat shows the same notice, and its button opens the Provider settings in the main window.
A signed-in CLI that lists a model counts. A CLI that does not say whether it is signed in counts only when the next message goes to it. An API provider with a key, or a local server that needs none, counts when it lists a model or gets the next message. A rejected key and a server that is off list no model.
A new Skydocked picks its provider by itself: the one that the user set up, or else the configured one when it is ready, or else a signed-in CLI, or else an API provider. The first provider that answers is kept in `setUp` in the preferences, so another one takes over only when the user chooses **Use**.
Within that provider, `core/providers/defaults.ts` picks the model and the effort. It is one table by provider, with a list for small plans and one for large plans, and the first model of the list that the account offers wins. The order for Claude comes from [measurements](#model-defaults). `fitsPlan` in the preferences marks a Skydocked that picks this way. One from before it keeps the first model of its provider. It never picks a provider that is not ready, and it picks a model that is turned off only when no other one is left.
A Bot's own model comes before the one that Skydocked picks. A model that the user picks in the chat bar comes before both.
`picksModel` in the preferences marks such a Skydocked. The pick itself is not saved. `ui/models.ts` works it out from the latest look at the providers, so the picker, the notice and every message agree in each window.
A message that has no ready provider makes Skydocked look at the providers once more before it sends. When there is still none, Skydocked sends nothing, says so, and keeps the text in the composer. Point & Chat follows the same rule. When that look fails, Skydocked cannot tell, so it sends the message. A user who picks a model by hand can always send.
Only the last message for a Bot is sent, whether it waited or not.
Quick Chat looks at the providers each time it opens. The main window looks each time it gets the focus.
The mark goes away when the user picks a model, and Start over sets it again. A Skydocked from before this version has no mark and keeps the model it had.

### Interface to shell

`app/src/native/` is the only part of the interface that calls Tauri.
`native/core.ts` implements the `Core` interface that the components already used.
In a browser, `core/mock.ts` still answers with simulated replies, `core/providers/sample.ts` simulates the sign-in to a provider, and `core/skills/sample.ts` keeps the skills in memory until a reload.
`app/src/ui/build.ts` lists where the shared components differ between the two, such as voice chat, allow rules, and wording.

Tauri's documentation says that events do not suit large or fast streams, and that channels are ordered and built for streaming.
The events of a conversation therefore use a channel, `tauri::ipc::Channel<T>`, that is passed as a command argument.

By default, Tauri lets every window call every command that the application registers.
Skydocked instead declares its commands in `build.rs` with `AppManifest::commands`.
Each window then gets only the permissions in its file in `src-tauri/capabilities/`.
The Quick Chat window can send a message and answer an approval, but it cannot change settings or delete a Bot.

### Connection to agentd

[Local-first ownership and recovery](local-first.md) describes the default desktop. Ordinary sync uses a separate private `home-sync.json`. The local daemon, sessions, settings directory, credentials and execution targets stay in place. The main window exchanges five appearance and editor options in the background. A separate user action transfers an encrypted read-only chat copy.

At startup the shell reads its private `home.json` selection for the legacy workspace. In a [remote workspace](skydocked-home.md) it checks the account with Skydocked Cloud and uses the account's remote daemon. The local daemon stays off. Switching modes restarts the shell so all windows use the same account.

In local mode, the shell reads `endpoint.json` and `token` from the home of `agentd` and asks for `/v1/health`.
If an `agentd` already answers, the shell uses it and leaves it running when Skydocked quits.
If none answers, the shell starts one, and stops it when Skydocked quits.
Linux also stops that daemon if Skydocked crashes or is killed, because the shell asks for a parent-death signal.
The daemon and the desktop app write a log to the `logs` folder in the home of `agentd`. In a remote workspace, the app uses `logs` in its data folder.
`agentd.log` in the data folder of the app has only the standard error of the daemon, up to about 1 MB of log lines. Each start empties it, and the shell reads its last line to say why a daemon ended.
A daemon that ends too early is started again after a delay that grows with each failure.

The shell starts the program in `SKYDOCKED_AGENTD`, or else the `agentd` on the `PATH`.
A debug build with neither starts `dist/main.js` from the repository.

### The log

`src/journal.ts` writes the files of the daemon and `src-tauri/src/journal.rs` those of the app. Each writer has its own files, so no two processes share one. A line goes to the disk at once, so it survives a crash.

- **Files**: `<service or app>-<normal or debug>-<time of the first line>.jsonl`. A file holds one day or 2 MB (1 MB for the app), whichever comes first. The oldest files go first, at 20 MB for the daemon and 4 MB (5 MB for debug lines) for the app. No file stays longer than 30 days.
- **Debug mode**: the file `debug-on` in the folder. Both writers look for it, so the switch needs no restart and works while the daemon is stopped.
- **Fields**: a line can have only the fields in `src/log-fields.ts`. The type checker refuses other fields and messages that are not fixed text, and the writer drops them.
- **Text of an error**: only the words in `src/log-words.json` stay. All others become `…`. Add a word there if an error of Skydocked is hard to read, and never one that can be a name.
- **Attempts**: `startAttempt` in `src/logger.ts` gives the lines of one meeting, call, model request or tool the same `attempt` id.

`test/log-diagnosis.test.ts` breaks one feature at a time and checks that the log names the cause and holds no private words.

### Saved data in the desktop app

This table describes a local installation including settings sync. In a remote workspace the daemon also owns the Bot list, Bot preferences, tasks and chat IDs. The main window keeps the last known revision, its draft changes and the device's settings in an account-specific directory. See [what moves](skydocked-home.md#what-moves).

| Data | Owner | Place |
| --- | --- | --- |
| Messages, approvals, and tool calls | `agentd` | `agentd.sqlite` in the home of `agentd` |
| The session of each Bot, and the sessions whose work must still stop | Shell | `sessions.json` in the data folder of the app |
| Names of Bots, settings, theme, and drafts | Shell | `documents/skydocked.json` in the data folder of the app |

The data folder is `~/.local/share/com.skydocked.Desktop/`.
Data from before the rename also keeps its old file name, which is a second link to the same document. An older version that you go back to then opens the latest data.
Only the main window writes the document.
The Quick Chat window has no permission to write it, so the two windows cannot overwrite each other.

`agentd` has no endpoint that deletes a session.
When a Bot is deleted, its work stops and its conversation leaves the interface, but the session stays in the database.
If `agentd` does not answer at that moment, the shell stops the work as soon as `agentd` answers again.

### Hyprland and Wayland

A small client asks Hyprland three questions over `.socket.sock`: its version, its monitors, and its registered shortcuts.
It opens the socket, writes, reads, and closes at once, because Hyprland handles requests one at a time.
It never sends a command that changes something.
On other compositors this part is off, and settings do not show the Hyprland section.

The global shortcut for Quick Chat goes through the XDG GlobalShortcuts portal, with the `ashpd` library.
On a desktop without that portal, a key can run `skydocked --quick-chat` instead, and settings say so.
Skydocked shows an example for the Hyprland configuration, and never edits the file.
The example is in Lua when the user has a `hyprland.lua`, and in the older syntax otherwise.

The tray icon uses the StatusNotifier interface through the `ksni` library, so it needs no appindicator library. The `.deb` still depends on `libayatana-appindicator3-1`, and the AppImage contains it. The Tauri CLI adds it, because it reads the `tray-icon` feature of the Windows dependencies on Linux too.
Closing the main window keeps Skydocked in the tray, and quits when no bar shows the tray.
Either way, Skydocked opens again on the last Bot, without the Page, file preview, room, Settings or other dialog that was open. Drafts stay.
The hidden window resets as it hides. A notification or a link that opens it can then choose another Bot.
The setup wizard and a move to Skydocked Home stay open.
When the last Bot is gone or archived, it opens on the first Bot of the sidebar, where the pinned ones come first. That Bot also shows the routines that have no Bot. Nobody can archive or delete the last Bot in sight.
Older versions marked one Bot as `primary`. `core/saved.ts` turns that mark into a pin. The settings that the app sends to `agentd` keep an empty `primaryBot`, because an older `agentd` refuses them without it.
Notifications use the Freedesktop interface, with one notification for each Bot.

### Point & Chat

Point & Chat answers a question about the screen, and draws the answer on it.
The shortcut Super Shift Space, the tray menu, and `skydocked --point-and-chat` all open it. A second press closes it.
On Hyprland, a line such as `bind = SUPER SHIFT, space, exec, skydocked --point-and-chat` works without the portal.

1. The shell captures the screen, and only then opens a window over it. The window shows the captured picture, because Wayland does not promise a full-screen window that you can see through.
2. The question and the picture go to `POST /v1/point-and-chat`. `agentd` asks the chosen model, and checks each drawing in the answer.
3. The window checks the drawings again and shows them. Text from the model is shown as text, never as HTML.

Skydocked captures only when the user opens Point & Chat or presses **Capture again**.
On Wayland it tries `grim`, then the desktop portal, then `gnome-screenshot`. On X11 it tries the portal, then `gnome-screenshot`, then `scrot`.
Skydocked keeps the picture in memory only, and it is gone when the window closes.
`gnome-screenshot` and `scrot` can only write a file. They write it to a private folder in the runtime directory, and Skydocked deletes it at once.
The portal picks a place for its own file, which can be on the disk. Skydocked deletes that file as soon as it has read it.
The picture does go to the model provider of the user, like an attached image would.
With `SKYDOCKED_SCREEN_CAPTURE=mock`, the shell uses a fixed picture and leaves the screen alone.

The microphone button uses the speech recognition of the web view. WebKitGTK has none, so the desktop app asks the user to type.

### Voice-to-text

The composer dictates with the engine that is chosen in Settings, Voice. **Local** is the default. The others are Deepgram, ElevenLabs, OpenAI Whisper, and xAI Grok.
The shell does the work in `src-tauri/src/voice.rs`, because WebKitGTK has no speech recognition and the page may not connect to a server.

1. `start_dictation` opens a shared WASAPI input stream through CPAL on Windows. On Linux it tries `parec`, then `pw-record`, then `arecord`. It records from the first connected microphone in the list of the user. If that one does not open, it tries the next one. If the microphones cannot be listed, the system chooses. The sound is 16 kHz mono and stays in memory while it records.
2. For a downloaded model, the shell starts loading the sherpa-onnx worker while the microphone opens. It can reuse the last successful worker for 20 seconds if the program, model arguments and language still match.
3. `finish_dictation` stops the recorder and gives the sound to the chosen engine. It waits up to four more seconds for a pending worker to load. If the library is missing, loading fails or the worker exits, the shell runs the command-line program on the same recording on Linux.
4. The page puts the text in the draft. `cancel_dictation` stops the recorder or the transcription at any point. A change of the engine also cancels, so a recording never goes to a provider that the user just left.

| Engine | Models | How the shell reaches it |
| --- | --- | --- |
| Local, from the list | Parakeet, Canary, Moonshine, Whisper, Distil-Whisper | Uses the sherpa-onnx CPU worker. Linux can also run `sherpa-onnx-offline` |
| Local, your own file | Any ggml file | Linux starts `whisper-cli`, which must be installed |
| Local, your own server | Any OpenAI-compatible server on this computer | Posts to a loopback address. The shell refuses any other address |
| Cloud | One model for each provider | Posts to `agentd`, which holds the key and calls the provider |

`app/src/core/voice/downloads.json` lists the files of each model with their size and SHA-256. The page and the shell both read it.
**Use** downloads a missing model, and sherpa-onnx with the first one. The shell checks each file against its SHA-256 before it moves the file into place. The model files come from a fixed commit on Hugging Face.
The user can also name the folder of a model that another app downloaded. The shell checks its files in the same way and links to them.

`detect_hardware` reads `/proc` on Linux and uses Windows system APIs and the processor registry key on Windows.
The answer stays on the computer and includes whether the offline voice runtime supports this platform.
`recommend.ts` picks the most accurate model that is not slow on this hardware and knows the language of the user. A model may use half of the memory.
The speed and memory numbers are estimates.

`src/speech.ts` holds the address, the model, and the answer format of each cloud provider. The routes are `/v1/speech-providers` and `/v1/transcriptions`.
The keys are `DEEPGRAM_API_KEY`, `ELEVENLABS_API_KEY`, `OPENAI_API_KEY`, and `XAI_API_KEY`, in `provider-keys.enc` or in the environment of `agentd`. OpenAI and xAI use the same key as their chat models. `agentd` never gives a key back to the shell or the page.

`whisper-cli` gives no text when it reads from a pipe, and `sherpa-onnx-offline` takes only file names. The worker reads sound from a pipe. For the two command-line programs the shell passes the sound as a temporary file without a name, which is gone when the program ends.
Models lose their way in long recordings, so sherpa-onnx gets a recording in pieces of up to 28 seconds, cut at the pauses.
The microphone also closes when the page reloads, when the main window goes to the tray, and after a time limit.
`upgrade.ts` reads the settings from before this page. A whisper.cpp file or a server that the old page set up stays in use.
The microphone test records for ten seconds and plays the sound back in the page. It uses no engine, and Skydocked does not keep the sound.
Quick Chat has no permission for these commands.

### Dictionaries, cleanup, and read aloud

These three work on text, so they do not depend on the speech engine that wrote the transcript.

- **Dictionaries.** Your own words are part of the settings on this device. The shared words are in the database of `agentd`. `app/src/core/voice/dictionary.ts` gives the words in a transcript their saved spelling, and your own spelling goes first.
- **Cleanup.** It is off until the user turns it on. The page sends the transcript, the draft, the cue, and the dictionary words that are in the transcript to `POST /v1/voice/cleanup`. It never sends the sound or the other words. agentd hides saved secrets, then sends the last 1,000 characters of the draft to the model. By default cleanup follows the chat. When that requires a provider lookup, the page starts it during recording and checks the current selection again at cleanup. Settings > Voice > Advanced lets the user choose a separate provider, model and reasoning effort. Claude Code edits the text without a tool schema. The page calls `POST /v1/voice/cleanup/prepare` while the person speaks, so Claude Code has already started when the text arrives. `src/claude-editor.ts` keeps at most one started process for up to two minutes, gives it one dictation, and returns the answer without waiting for the process to exit. The process gets the cleanup instructions at the start, and gets the transcript only after Stop. Both Claude Code and the Anthropic API skip automatic retries during cleanup so a rate limit does not hold up the draft. For Qwen3 on Ollama, built-in cleanup with default effort skips thinking and shows the model three short editing examples. Custom instructions and explicit effort choices keep the normal request. When the model fails, the draft gets the dictionary-corrected transcript.
- **Read aloud.** `app/src/native/speaking.ts` uses the voices of the web view, or plays the samples from `POST /v1/voice/speech` with WebAudio. A reply goes out in short passages, without its code blocks. `agentd` holds the key of the service, and the page never sees it. Offline voices skip `agentd`, as the next section explains. Quick Chat has no read aloud, because its page is not told when its window hides.

On Linux, the voices of the web view come from GStreamer. Without a speech plugin, such as flite in `gstreamer1.0-plugins-bad`, the computer has no voices, and Skydocked asks for another voice for the Bot.

### The voice of a Bot

`app/src/core/voice/voices.ts` has the catalog: the voices of each pack and of each provider, with their real names and our own short notes. A Bot saves the source, the id and the name of its voice next to its speed. Calls and Play both read it through `voiceOfBot` in `app/src/ui/bot-voices.ts`.

- **Upgrade.** Before each Bot had a voice, one choice in the settings applied to all of them. A Bot without a saved source still resolves to that choice, which Skydocked never changes again. Nothing is rewritten, so an older Skydocked can open the same data. An older Skydocked Home drops the source, and the Bot then goes back to that choice.
- **New Bots.** They start with the first voice of the voice model in use, the setting `voiceModel`.
- **What is offered.** The picker lists only voices whose pack is downloaded or whose key is set. For xAI and ElevenLabs it uses the list of the account, from `GET /v1/voice/voices`.
- **When a voice goes away.** `troubleWith` says why. Play and calls then open the picker and never choose for the user.
- **During a call.** A new voice applies to the next reply when it is on this computer or from the same service. A voice from another service is refused, because the user agreed to the first one only.
- **Samples.** `POST /v1/voice/sample` keeps the sound of a hosted sample, so a provider charges for each voice once.

### Offline voices

`src-tauri/src/kokoro.rs` installs and runs the downloaded voices. The names of its commands date from when Kokoro was the only one.

| Pack | Model | Voices |
| --- | --- | --- |
| `paradee` | [Paradee 1.3](https://huggingface.co/sahilmahendrakar/Paradee-8M-v1.3), English INT8 | Puck and Fable, graph indices 2 and 3 |
| `supertonic` | [Supertonic 3](https://huggingface.co/Supertone/supertonic-3), full precision | F1, M4 and F5, style indices 0, 8 and 4 |
| `pico` | [KittenTTS 2 Pico](https://huggingface.co/KittenML/kitten-tts-2-pico), English INT8 | Otis |
| `northern` | [Piper Northern English](https://huggingface.co/rhasspy/piper-voices/blob/main/en/en_GB/northern_english_male/medium/MODEL_CARD), medium | Northern English Male |
| `piper` | Piper medium | Kristin |
| `kitten` | KittenTTS nano 0.8, 8-bit | Six of its eight. The other two speak too slowly |
| `kokoro` | Kokoro v1.0, full precision | 26 of its 28 English voices. The other two, Santa and Fable, run sentences together. Skydocked does not offer its voices in other languages |
| `legacy` | Kokoro v1.1, 8-bit | Maple. Only for installations from before the packs, and not offered as a download |

The Conversation filter matches both source and speaker ID. It includes the seven voices in the first four rows plus Kokoro George and Emma. Existing Bots keep their saved choices. A model can be removed independently of other packs from the same publisher.

- **Install.** `assets.rs` pins the address, size and SHA-256 of every model download and of the sherpa-onnx runtime. A download that breaks off resumes once. The shell unpacks into a private folder and moves it into place at the end, so a cancelled or damaged download leaves nothing behind. The next download deletes what a Skydocked that ended early left there.
- **Small models.** Paradee and Pico use the same verified ONNX Runtime library as sherpa. The worker uses Misaki for US and British English, Pico’s CMU dictionary for additional pronunciations and letter names for unknown words. This differs from the Python reference implementations for some names. Each chunk selects the Paradee voice index or the length-specific Otis style vector. Neither requires Python.
- **Supertonic.** The sherpa archive provides the style bank, Unicode index and configuration. Its duration predictor and text encoder match the upstream FP32 SHA-256 values despite their filenames. The installer downloads the full-precision estimator and vocoder separately and discards the quantized pair. The worker uses English and five steps at 44.1 kHz. See the [model license and use restrictions](https://huggingface.co/Supertone/supertonic-3/blob/3cadd1ee6394adea1bd021217a0e650ede09a323/LICENSE).
- **Speak.** Skydocked starts itself again with `--kokoro-worker`, and that process loads the model. All packs share one worker, so only one model is in memory. The page asks for one passage at a time and stops a request by its ID, which ends the worker and starts a new one for the next passage.
- **Sound.** `speak_kokoro` answers with the sample rate as four little-endian bytes, then mono samples of 16 bits. The model speaks at the chosen speed. Playback never changes the speed, because that would shift the pitch.
- **Recommendation.** `recommendedPack` in `app/src/core/voice/local-speech.ts` uses the physical cores and the memory from `detect_hardware`.

For just the conversation voices, run `cargo test --manifest-path src-tauri/Cargo.toml --test kokoro conversation_voices_install_speak_and_remove -- --ignored --nocapture`. It downloads about 970 MB in a temporary directory. Set `SKYDOCKED_TEST_VOICE_SAMPLES` to an existing output directory to keep the raw PCM files. Each filename includes its sample rate.

No pack uses the graphics card. `cargo test --manifest-path src-tauri/Cargo.toml --test kokoro -- --ignored` downloads each pack and checks every speaker. One of these tests also needs an old Kokoro installation in `SKYDOCKED_TEST_LEGACY_DIR`.

### Quick Chat layouts

Quick Chat has four layouts with matching tray menus: palette, side panel, corner card, and bottom strip.
The **Layout** setting switches between them while Skydocked runs.
The user still has to decide which one stays.

## CLI subscription providers

`agentd` can use a Claude or ChatGPT subscription through the installed `claude` or `codex` program.
The program keeps its own login. `agentd` runs it and reads what it prints, and never opens its credential files.

### Turns

Both programs have an agent loop of their own, which would run tools without the approvals of `agentd`.
So `agentd` starts the program once for each model call, with its own tools turned off.
The answer must match a JSON schema with a text and a list of tool calls.
`agentd` then runs those calls itself, with the same approvals, event log, recovery and stop as for every other provider.

- No CLI process runs while an approval waits.
- Stop kills the process group of the CLI.
- Codex cannot turn off every tool with one setting. `agentd` turns off each known tool, gives Codex a read-only sandbox, and fails the turn if Codex reports anything other than text, reasoning, a plan or a warning.
- Each model call starts a new process and sends the whole conversation, so a call costs more time and tokens than an API call.

The CLI starts in the folder `cli/` in the home folder of `agentd`, with an allow-list of environment variables that leaves out the API keys and the token of `agentd`.
`agentd` empties that folder when it starts, so it refuses a workspace inside it.

### Choice of provider, model and effort

A session or a message can carry a `selection` with a `provider`, a `model` and an `effort`.
The selection of the message counts for one turn. Without it, the selection of the session counts, and then the configuration.
A client can select each provider that `agentd` lists.
The efforts are `low`, `medium`, `high`, `extra_high` and `max`. A CLI model that does not support the effort runs with its own default.
Without a known model, `agentd` sends the effort only if every listed model supports it.

### Coding agents

`src/acp` runs a coding agent through the Agent Client Protocol, and only as a model. It answers with text and with calls of the tools of `agentd`, as the CLI providers do.
Each run gets its own `bwrap` sandbox with the program, its account folder and an empty work folder. `agentd` offers the agent no file or terminal access. A permission request or a tool of its own ends the run.
`src/acp/agents.json` pins each version. `scripts/acp-agents/update.mjs` writes it from the ACP registry.

### Sign-in

`agentd` starts the sign-in of the program and reports its state, its link and its device code.
Only `https` links to the domains of the service are reported, and other output is dropped.
One sign-in runs for each program at a time. It ends after 15 minutes, on cancel, and when `agentd` stops.

### Plans

`GET /v1/providers` says which plan an account has, in the provider's own word. No request here reaches a model.

| Program | Where the plan comes from |
| --- | --- |
| Claude Code | `account` in the reply to `initialize`, which also lists the models |
| Codex | `account/read` of `codex app-server`. Codex leaves when its input ends, so the input stays open until the answer is there |
| Grok | `_x.ai/billing` over `grok agent stdio`. `grok usage` does not tell it |
| OpenCode | It has no plan to read |

agentd keeps a plan for ten minutes, and asks again after a sign-in. When a program pays with an API key, `usesApiKey` is true and there is no plan.
The desktop asks the user for the plan only when the provider does not tell it and the answer would change the model.

### Model defaults

`scripts/model-defaults` measures which model a Bot should start with. It runs 35 tasks through a real `agentd` with a stand-in calendar, and a check reads the calendar, the files and the replies. No model grades anything.

```sh
npm run build
node scripts/model-defaults/evaluate.mjs claude-cli claude-haiku-5-5 high holdout 2
node scripts/model-defaults/summary.mjs fails
```

This uses your own account, and stops at 20 US dollars. Set `EVAL_LIMIT_USD` for another limit.
After a new measurement, change the lists in `app/src/core/providers/defaults.ts` and the date above them.

### Install

The CLIs come from npm. On a computer without npm, `src/npm.ts` downloads one version of it, checks its SHA-512, and runs it with the Node that comes with Skydocked.

## Local AI

`src/local-ai/` sets up Ollama, and its routes start with `/v1/local-ai`.

| File | Contents |
| --- | --- |
| `computer.ts` | The memory, the graphics cards and the free disk space |
| `choose.ts` | Which models fit, and when one is quick enough |
| `program.ts` | One version of Ollama from GitHub, checked with SHA-256 and kept in the home folder of `agentd`. An Ollama that the user installed comes first |
| `ollama.ts` | The requests to the Ollama server on this computer |
| `setup.ts` | The steps, their progress, and what is undone after a failure |

agentd reads the models that Ollama recommends from ollama.com, with the video memory that each one needs. It does not ask the Ollama server, which gives an old list until it has reached ollama.com itself. Skydocked tries the largest one that fits. Without a graphics card it tries only the smallest one, and warns first.
A Bot sends about 18,500 tokens with its first message, and Ollama gives a model 4,096 on most computers and drops the rest without a word. So a model that Skydocked set up answers through `LocalModel`, which asks for enough context and forbids Ollama to cut the prompt. `local-ai.json` in the home folder names that model.
A model that the user installed runs with the settings of their Ollama. When Ollama refuses a prompt as longer than the context, that model answers through `LocalModel` too, until agentd restarts.
A model is used only after it has called a tool correctly, writes at least 8 tokens in a second, and can read a first message within 90 seconds. Otherwise the next smaller one gets a try, and what Skydocked downloaded for the last one is deleted.

## Teammates, rooms and background workers

[Design](design.md#teammates-rooms-and-background-workers) explains the rules, and [Reference](reference.md#http-api) lists the routes.

| Place | Contents |
| --- | --- |
| `src/multi-agent/` | The inbox, the list of Bots, rooms, workers, their tools and their routes |
| `src-tauri/src/multi_agent.rs` | One command, `multi_agent`, with one fixed route for each action |
| `app/src/native/roster.ts` | Sends the Bots to `agentd`, with the instructions and the model that a message from the composer would carry |
| `app/src/components/multi-agent/` | The room pane, the cards of the rooms, and the worker pills |
| `app/src/core/arrangement.ts` | The sections of the sidebar and the order of its cards. The place of a Bot is in the list of Bots, which the remote workspace shares. Rooms, empty sections and folded sections are kept on the device |
| `app/src/components/sidebar/drag.ts` | Dragging a card on another one, between two, or on a section |
| `apps/mobile/src/rooms/` | The same for the iPhone |

The sync gives each Bot a session, so a Bot can get a message before the user has written to it. These sessions also show in the chats of the iPhone.
Both apps ask `agentd` again every one to five seconds while a room or a chat is on the screen.
In a browser without the `agentd` option there are no rooms, because the simulated Bots cannot answer each other.

## Voice calls

A call on the desktop runs in a session of its own, a child of the Bot's chat. So tools, approvals and rules work as in the chat.

| Place | Contents |
| --- | --- |
| `src/voice-calls/calls.ts` | The running calls, what a client hears, the end of a call, its report, and recovery after a crash |
| `src/voice-calls/words.ts` | The words of calls without a report, in `call-words.sqlite` |
| `src/voice-calls/sentences.ts` | Cuts a reply into sentences while the model still writes it |
| `src-tauri/src/voice/call/speech.rs` | Finds speech and pauses |
| `src-tauri/src/voice/call/silero.rs` | Tells speech from other sound, with the Silero model next to it |
| `src-tauri/src/voice/resident.rs` | Keeps the recognition model loaded during and between calls, and during dictation |
| `src-tauri/src/voice/call.rs` | The running call, and the line that waits for the next one |
| `src-tauri/src/voice/windows.rs` | Capture on Windows, and removes the voice of the Bot from it |
| `app/src/ui/call-line.ts` | When the line for the next call loads, and when it is given back |
| `src-tauri/src/voice/dictation.rs` | Loads a worker while recording and expires it between dictations |
| `app/src/core/voice/call.ts` | What to send, to join and to cut |
| `app/src/native/live-speaking.ts` | Speaks sentences as they arrive, over one sound output |

**What counts as speech.** A small model, Silero, gives each 32 ms of sound a score for how much it is like speech. Loudness decides nothing, except that near silence is never speech. So a knock, a click or typing does not show **Hearing you** and is not recognized. Speech must score higher to start than to go on, because the score is still high just after a word. A voice on a television is speech too.

**A turn.** Recognition starts after 120 ms of quiet and its text goes out after 240 ms. When the caller goes on within a second, the whole sentence is recognized again and replaces the message, unless part of an answer was already heard. The engine passes text to `onText` while the model writes, and each finished sentence goes to the voice. Reasoning and tool arguments never do. Claude Code gives its answer the same way. After each answer, a new process of it starts and waits for the next words. The first answer of a call has to start its own. The other command-line providers give a reply only when it is complete.

**What cuts an answer off.** Sound alone never stops an answer that the caller already hears. While the Bot thinks or works, a lone word such as “mm” or “okay” does not start the turn again. Its words do, unless they are a lone word or only a nod such as “okay, got it”. These wait until the answer ends, and count only when it ends with a question. Another lone word counts unless the Bot said it. “Stop”, “wait” and similar words cut it on their own. Without echo cancellation, words that repeat the answer count as echo. Nothing tells the caller from other people near the microphone.

**The line.** Loading the recognizer, the voice and the microphone takes seconds. The first call loads them when it starts, and after it they stay loaded. The microphone is open but stopped, and `start_call` only starts it. The call shows **Listening** after the first sound arrives.

**A question during an action.** While a tool runs or an approval card waits, a new question must not stop it. So the question gets a session of its own next to the call, with `during` in its origin, no tools, and what was said so far. Its answer comes first, and the result of the action follows. Before its next step, the request that runs the action also gets these words, as `turn_steered`, even when the caller has hung up by then. So a change such as “use bullet points instead” is made and not only promised. Speech never settles the card, and "stop" ends a running tool but not a card. Words that only thank or say goodbye, in English, replace nothing while the Bot works. The side session joins the report of the call, and its words are deleted with it.

**Hanging up.** The call and the work have separate lives. `end` closes the call for every reason alike: the End button, "end call", a closed window, a failed microphone or voice, a lost connection, a new call in the chat, or a restart of the daemon. It never stops a turn. Each request that is still open gets one `call_task` in the chat, and one `call_result` with its answer when it ends. The result is a message of the chat, so search, exports, backups and notifications have it. What was said in the call stays out of them. `#deliver` compares the log of the call with what the chat already knows, so a crash neither loses a result nor gives it twice.

The spoken rules ask for one or two sentences. So before its next model call, an open request reads `HUNG_UP` from `call-mode.ts`, which asks for the whole result in writing. The note joins the messages and leaves the system text alone, because the provider can then reuse what it has read. A model call that runs at that moment starts again with the note. A tool that runs is left alone, so each action still runs once. When the last words were only a goodbye, the model answers `NOTHING` and the chat shows nothing.

A background worker can also outlive the call. Its end wakes a turn in the session of the call, which still has the words, and the answer of that turn becomes a `call_result`. During a call that turn waits, because the caller would not hear it and their next words would stop it.

| What is open | What happens when the call ends |
| --- | --- |
| The model thinks or answers | The model call starts again with the note, and the full answer comes in the chat |
| A tool runs | It finishes once, and then the same |
| An approval card waits | The card stays in the chat. The answer follows the decision |
| A background worker runs | It finishes, and the answer comes in the chat |
| A question on the side | Its answer comes in the chat as well |

The only exception is a restored backup. It has no words, so nobody can go on with the call, and `recover` stops its turns.

**Mute.** `CallIsland.tsx`, `ui/call.ts` and `voice/call.rs` are the only path. A click counts at once in the page, which then drops what the microphone reports, and the shell hears of each click in order. While the call connects, the page keeps the choice and tells the shell when the microphone opens. The Bot can go on speaking.

**Words.** The event log is append-only, and search, previews, notifications, exports and backups read it. So `EventLog.append` writes the steps of a call without what was said, and puts the full steps in `call-words.sqlite`. Only a read of the call itself joins the two. The chat shows the approval cards and actions of a call, as for any other request.

**The report.** `call_ended` in the chat marks the end, and `call_report` holds the report. It waits until nothing from the call is open. One transaction saves the report and deletes the words, with `secure_delete` on. The words leave the file, but a disk can keep old blocks that no file uses. While the report is missing, `contextOf` gives the Bot the words instead. A failed report is tried again, also after a restart. A call ends by itself when no client has listened for 20 seconds.

The older channel below carries raw sound for a client that has no recognizer. No voice engine answers it yet: see issues #153 and #154.

| Place | Contents |
| --- | --- |
| `src/live-call/calls.ts` | The running calls, one for each session, and everything that ends one |
| `src/live-call/routes.ts` | The token check and the WebSocket |
| `src/live-call/loopback.ts` | Sends the caller's sound back, until a voice engine takes its place as the `OpenLine` of `Calls` |
| `apps/mobile/relay/orbit-relay.mjs` | Passes calls on for the iPhone, and refuses every other upgrade |

SSE stays the channel for events, because a client can resume it. A call has nothing to resume, and needs both directions.
The bridge of a box does not pass on calls yet.

## MCP connectors

`agentd` owns the connectors, and the **Connect apps** dialog only shows and changes them.
[Design](design.md#connectors) explains the approval rule and the sign-in, and [Reference](reference.md#connectors) lists the routes.

| File | Contents |
| --- | --- |
| `src/mcp.ts` | One client for each MCP server, from the configuration or a connector |
| `src/mcp/connectors.ts` | Adding, changing, and signing in to connectors, and their status |
| `src/google/` | The Google sign-in, one refresh token for each account, and the tools of the five services |
| `src/connectors/slack/` | The Slack workspaces, Socket Mode, the signature of the Events API, the tools, and routine delivery |
| `src/triggers/slack-source.ts`, `slack-triggers.ts` | Reading and filtering Slack events, and the queue that starts routines |
| `src/mcp/store.ts` | The stored form of a connector, and its place in `secrets.json` |
| `src/mcp/oauth.ts` | The sign-in and its renewal, with the OAuth functions of the MCP SDK |
| `src/mcp/fetch.ts` | The size limit for an answer from a remote server |
| `src/mcp/presets.ts` | GitHub, Google Workspace, Vercel, and Tailscale |
| `src/mcp/services.ts` | The read-only Vercel tools for CLI and token connections and their local MCP server |
| `src/mcp/tailnets.ts` | The Tailscale accounts: signing in, the default, removal, and one process for each |
| `src/mcp/tailnet-node.ts` | The connection to one process of the sidecar |
| `src/mcp/tailnet-tools.ts` | The tools for Tailscale |
| `sidecar/tailnet/` | The sidecar in Go, which joins a tailnet with `tsnet`. `testnet/` is a control server for the tests. |
| `src/mcp/cli-accounts.ts` | The sign-ins of `gh` and `vercel` on this computer |

The page in `app/src/components/connectors/` uses the `ConnectorsClient` interface, which has three implementations.
`client.ts` has the one for the desktop app. It calls the commands in `src-tauri/src/connectors.rs`, which pass each request to `agentd` and add its token. The page never sees that token, and the shell opens a sign-in page in the browser itself.
`sample.ts` simulates connectors in a browser. It connects to nothing and keeps no key.
`agentd.ts` calls the HTTP API, and the page uses it when the address has the `agentd` option.
It sends no token, so a server on the same address has to add the token and pass the request on. `servePage` in `scripts/verify/harness.mjs` does that.
The Slack section in `components/connectors/slack/` has the same three clients, and its commands are in `src-tauri/src/slack.rs`.

## Boxes in your own cloud

`agentd` creates and controls the boxes through the web API of each cloud. [Reference](reference.md#boxes-in-your-own-cloud) explains what each cloud does and lists the routes.

| File | Contents |
| --- | --- |
| `src/boxes/byo-types.ts` | The `ByoBoxProvider` interface, and the table with the regions, sizes, and prices of each cloud |
| `src/boxes/byo-boxes.ts` | The tokens in the keychain, and one provider for each cloud |
| `src/boxes/fly-provider.ts`, `src/boxes/hetzner-provider.ts` | One cloud each |
| `src/boxes/byo-api.ts` | One request to a cloud, with secrets removed from its errors |
| `src/boxes/byo-image.ts` | The check that everyone can download the image |
| `.github/workflows/box-image.yml` | Builds the image, checks its layers and its start, and then publishes it |
| `scripts/check-box-image.sh` | The check that no layer of an image holds a secret or a private file |

A cloud is the only record of its boxes. `agentd` finds them by the app name on Fly.io and by a label on Hetzner, so it touches nothing else in the account.
The page in `app/src/components/byo-boxes/` has the same three kinds of client as the Connect apps dialog. `src-tauri/src/byo_boxes.rs` has the commands for the desktop app.
### A Bot on a cloud computer

`src/boxes/moved-bots.ts` moves the chat of a Bot to a box. The table `moved_bots` holds the box, the session there, and the last event that was read.

1. A message is saved here first, as a turn that is marked remote, so the engine of this computer never runs it.
2. `agentd` sends the permission rules of this computer to the box. If the box does not take them, nothing runs.
3. It sends the message with the same turn id. The box accepts an id once, so a repeated message starts nothing twice.
4. It follows the event stream of the box, and saves each event together with its place in the stream. After a lost connection it goes on from that place.

The box runs the turn with its own model, tools and files, so it needs nothing from this computer until the next message. Answers to cards and forms go to the box. Rooms, voice calls and routines of the Bot still run on this computer.

Fly.io stops a machine without connections, so a box with a Bot gets `autostop: off` until its last Bot leaves.

The tests and `npm run verify:live -- byo-boxes` use the stand-ins in `test/fake-clouds.ts`. They never reach a real cloud.

A push to `main` that changes the image publishes it to `ghcr.io/l0cky12/orbit-box`. The tag `debian13-<commit>` never changes. The tag `debian13` moves to the newest image from `main`, so an installed app gets it for its next new box without an update. It never moves to an older commit, so to go back, revert the change on `main`.
To publish the image of another branch under its commit tag only, start the workflow by hand on that branch.

## Boxes

`agentd` manages boxes on the hosts that the user attached, and the Boxes page in Settings only shows and changes them.
[Give Bots their own computers](boxes.md) has the steps, and [Reference](reference.md#boxes) lists the routes.

| File | Contents |
| --- | --- |
| `src/boxes/provider.ts` | `BoxProvider`, the contract that each kind of host implements |
| `src/boxes/docker-provider.ts` | `DockerHostProvider`, which runs each box as a container |
| `src/boxes/docker-host.ts` | The Docker Engine API over a Unix socket or through `ssh` |
| `src/boxes/vm-provider.ts` | `VmHostProvider`, which makes a VM for each box, runs one container in it, and reaches it through `ssh` |
| `src/boxes/vm-guest.ts` | The keys of a VM, and what the VM does at its first start |
| `src/boxes/desktop-vm*.ts`, `src/boxes/server-vm*.ts` | One `VmDriver` for each hypervisor |
| `src/boxes/server-vm-tls.ts` | Trusts one certificate that the user confirmed, and no other |
| `src/boxes/private-network.ts` | The way from a managed Home to the network of its owner, for TLS and for ssh |
| `src/home/network.ts` | The connector on that network, and everything that it refuses |
| `src/boxes/hosts.ts` | The attached hosts, in `box-hosts.json`, and who may use which box |
| `src/boxes/placement.ts` | Which Bot uses which box, in `box-placement.json` |
| `src/boxes/bot-computers.ts` | Sends the calls of a Bot to its box |
| `src/boxes/box-tools.ts` | The other end: runs these calls in the box |
| `src/boxes/seccomp.ts` | The system calls that a box may make |
| `docker/orbit-box-debian13/` | The image: the desktop, `agentd`, and the bridge |
| `scripts/proxmox-box-host.sh` | Turns a Debian 13 VM into a host |

`test/box-contract.ts` holds the tests for the contract. They run against a stand-in for the Docker Engine, and against real Docker when `SKYDOCKED_BOX_TEST_HOST` names one. `test/bot-computers-live.test.ts` gives four Bots computers on that host.

### How a Bot works in a box

The conversation, the model, the rules and the approvals stay in the `agentd` of the user. Only the file, command and browser tools run in the box.

1. The engine looks up the box of the Bot when the model asks for a tool, and writes it into the `tool_call` event. The approval names the box.
2. Right before the call is sent, the engine checks that the Bot still has this box. If it does not, the call fails.
3. `BotComputers` sends the call through the loopback port or the `ssh` tunnel, with the token of the box. If the box does not answer, the call fails. It never runs on the computer of the user instead.
4. The `agentd` in the box checks the input of the tool again, and runs it in its own sandbox and workspace.

A Box has no copy of the local Vault. Only an approved browser sign-in sends its separate Website Login to the selected Box. Tool arguments never expand Vault values. See [Vault storage and access](vault-parity.md).
In a box, `screens.mjs` starts one X server for each Bot, and Chromium runs there with a profile of its own. The commands of a Bot cannot reach these screens. The ticket for the screen of a Bot opens only that screen.

A VM gets a new SSH key pair and its host key from Skydocked through cloud-init, so the first connection is checked too. It then builds the image from `boxSource` with `scripts/proxmox-box-host.sh`, which also sets the firewall.

### How clients reach a box

Each box publishes one port, and the bridge in `bridge.mjs` answers on it.

- `/v1/` goes to the `agentd` of the box, through the same relay as the iPhone app. It needs the token of the box.
- `/desktop/` serves noVNC. Its socket needs a ticket that `agentd` signs with the token, and that opens a desktop for 10 minutes. The link never holds the token.
- `/healthz` says whether `agentd` and the desktop answer. Docker reads it, and restarts a box whose process ends.

The port is open on the loopback address of the host, and on its Tailscale address when the host names one in the `orbit.publish` label of its Docker daemon. The firewall of `scripts/proxmox-box-host.sh` keeps the home network out. Docker itself does that only since version 28.
The desktop app reaches a remote host through `ssh`, for Docker and for the desktop. So the host opens no port for Docker, and Skydocked stores no key.

### How a box is isolated

A box runs as a normal user, without any Linux capability, on a network where boxes cannot reach each other.
Its seccomp profile is the default profile of Docker and the calls that create namespaces. bubblewrap and Chromium need those calls for their own sandboxes, so the commands of a Bot stay as confined as on your computer.
For the same reason AppArmor does not confine a box, and Docker does not cover the kernel files in `/proc`. Docker's covers in `/sys` stay. Two things follow:

- A box can read some facts about its host that Docker hides by default, such as the interrupt counters and the list of SCSI disks.
- A box cannot change the kernel settings of its host, because its user is not root there. In a network namespace of its own, a process can change the network settings of that namespace.

A bug in the namespace code of the kernel is the main risk that this adds. So the setup guide asks for a VM of its own, with nothing else on it.
**This computer** has no such VM around it when Docker runs directly on Linux. Then both the facts and the risk are those of the computer you work on.

## Skydocked Cloud

The Skydocked Cloud page asks `agentd`, and `agentd` asks the control plane, which is in the private Skydocked-cloud repository.

| File | Contents |
| --- | --- |
| `src/cloud/cloud.ts` | The client for the control plane. It keeps the session token in the keychain, so the window never sees one. |
| `src-tauri/src/cloud.rs` | Passes requests to `agentd`, and opens payment pages and boxes in the browser |
| `app/src/components/cloud-subscription/` | The page, and a simulation for the browser |

## Planned application

These parts are designs for later milestones and have not been built or tested.

### Secrets

API keys go to the Secret Service, and the database stores only the name of the entry.
Logs never contain keys.

### Model services

The planned services are OpenAI, Anthropic, xAI, Gemini, OpenRouter, Ollama, and local servers with an OpenAI-compatible interface.
The last three can share most of one implementation.
They are added to `agentd`, not to the shell.

### Agents

`agentd` already runs the loop: ask the model, run a tool, and return the result.
Milestone 5 adds the interface for permissions and keeps these rules:

- Each tool has a permission level: allowed, ask, or blocked.
- An action that needs permission stops the loop and creates an `approval` item.
- Commands run in a sandbox that sees only the folders the user selected.
- Every tool call goes to an activity log.
- The stop control ends the loop and its child processes at once.

There is no unrestricted computer access at any level.

### Point and Chat, and voice

Point and Chat uses the screenshot portal, and local voice-to-text uses a recorder for PulseAudio, PipeWire, or ALSA.

### Packaging

Milestone 6 adds a `PKGBUILD`, a desktop entry, and an icon.
The package takes its interface from `app/`.
It never includes `reference/`, `verification/`, or `tools/`.

## Open questions

Milestone 3 answered these questions in code. A test in a real Hyprland session confirmed the first two:

- The tray does not depend on Tauri's own support, because that needs an appindicator library.
- The shortcut does not use Tauri's plugin, because the portal is the supported way on Wayland.
- Skydocked has its own small Hyprland client, because it needs three requests.
- `agentd` runs commands inside bubblewrap.

One question is still open: how text looks at fractional scale factors under WebKitGTK.
GTK 3 cannot ask for a fractional scale, so the compositor scales the window.
