# <img src="src-tauri/icons/icon.svg" width="36" alt=""> Skydocked

Skydocked is a desktop app for personal AI Bots. They run on your computer by default.
A Bot chats with you, works with files in one workspace folder, runs commands in a sandbox, and wakes up on a schedule. It asks you before it writes a file or runs a command.

Three programs make up Skydocked:

- `skydocked` is the desktop app.
- `agentd` is the daemon. It keeps the conversations in SQLite, calls the model, and runs the tools. It is a normal process, without Docker or a virtual machine.
- `agentctl` is a command-line client for the daemon.

> [!NOTE]
> Version 1.0 is not released yet. Testing builds are available for Windows 11 and Linux x86_64. The [changelog](CHANGELOG.md) lists what is done and what is still in progress.

## Install

For the Windows 11 desktop preview, see [Build and run Skydocked on Windows](docs/windows.md).
To test the latest changes, [choose Nightly for Windows or Linux, or an isolated Arch build](docs/nightly.md).

These are the packages for v1.0 on 64-bit x86 Linux. Each one includes the daemon and its own copy of Node 24.

| Package | For | State |
|---|---|---|
| Arch package | Arch Linux and its derivatives | [Build it from this repository](docs/install.md#arch-linux) today. An AUR package is planned for v1.0. |
| `.deb` | Debian 13, Ubuntu 24.04, and later versions | [Install it](docs/install.md#debian-and-ubuntu) when v1.0 is on the release page |
| Signed `AppImage` | Other distributions with glibc 2.39 or later | [Download it](docs/install.md#appimage) when v1.0 is on the release page |

Every v1.0 download will be listed in a signed `SHA256SUMS` file. [Check your download](docs/install.md#check-your-download) before you install it.

On Ubuntu 24.04, Bots cannot run commands until an administrator allows bubblewrap. [Troubleshooting](docs/troubleshooting.md#bots-cannot-run-commands-on-ubuntu) explains the fix.

## Start your first chat

1. Open Skydocked from your application launcher, or run `skydocked`. Skydocked starts `agentd` for you.

2. Choose **Set up** next to the AI service you use, and sign in on the page that opens.

	- **Claude, ChatGPT, Grok or OpenCode**: Skydocked installs the program of the service and picks a model that makes the usage of your plan last.
	- **Ollama**: Skydocked says what it will download, then sets up the best model that your computer runs well. It needs no account.
	- **An API key**: choose **Use an API key instead**, paste the key, and choose **Save key**. The provider bills each use.

3. Choose **Start chatting**, type a message, and press **Enter**.

To use another model, choose it in the message field at any time. Skydocked keeps your choice. To open setup again, choose **Settings > General > Set up Skydocked**.

The Bot answers in the conversation. In **Auto-review** (the default), routine actions can run automatically, including file writes and commands the reviewer considers ordinary. **Run everything** skips risk review. Both modes honor blocks and matching **Ask first** rules. If an approval card appears, read the call before choosing **Allow**. See [how Skydocked decides](SECURITY.md#approvals).

To use one of these services for routines too, or a model that `agentd` should use by default:

1. Save the API key under **Settings > Providers**. Ollama needs no key.

2. Name the service and a model in `~/.agentd/config.json`. The names are `openai`, `xai`, `gemini`, `openrouter`, and `ollama`.

	```json
	{ "provider": { "kind": "ollama", "model": "<model>" } }
	```

3. Quit Skydocked from its tray menu, and open it again.

If the chat does not answer, see [Troubleshooting](docs/troubleshooting.md).

## Attach files in chat

In the main window, choose **+** and **Attach files**, or drop files on the chat. You can attach up to ten nonempty files of any type, up to 100 MB each. Skydocked copies each whole file to the Bot's workspace when you attach it. The Bot's tools and model determine which files it can read.

Whole Office files can include hidden sheets, comments, and notes. Attach a cleaned copy when that matters.

## Use multiple model accounts

Open **Settings → Providers**, choose a service, and select **Add account**. Give it a name such as Work, then sign in or paste its API key. A provider you have not signed in to has 0 accounts and stays out of the model picker. A sign-in that this computer already has shows up as **This computer**. CLI subscriptions and API keys have separate accounts, so choose **Codex** for a ChatGPT subscription or **OpenAI** for an API key.

Choose **Set default** to change the account used by chats and Bots that follow this provider’s default. The model list comes from that account. For a specific account, choose a model and **Account** in the chat bar or **Manage Bot**. A chat bar choice takes priority over the Bot setting. A pinned account stays selected when the default changes. If you remove it, choose another account before continuing.

Additional API keys are encrypted in `provider-keys.enc` in the agentd home. Each additional CLI sign-in has its own folder under `provider-accounts`. Removing an account deletes its saved key or local profile. It does not cancel a subscription. Skydocked Cloud boxes support API keys only.

## Control a local desktop

Choose a vision model, close private content on every monitor and type a task in chat. On [experimental Windows](docs/windows.md#computer-use), send a task such as “open x.com and click Following” and it starts at once in a new browser tab. On Linux, send a clear desktop task directly or choose **+ → Start Computer Use** before typing. Choosing it with a draft starts the task immediately. The session ends when the task is done. On X11, which includes Linux Mint, and on Windows, the bot has its own pointer. On [Wayland](docs/computer-use/README.md#wayland) it shares yours, and on most Wayland desktops touching the mouse or keyboard ends the session. If you click or type, the bot waits until you stop and looks at the screen again. A browser task on Windows shares only that browser window. In a full desktop session the model receives screenshots of all monitors and open window titles so it can switch between apps. Press **Stop** at any time, or **Esc** on Windows. Change the color of the border and the pointer in **Settings → Computer Use**.

For per-input review or, on Linux, a single Chrome tab or X11 window, use **Settings → Computer Use → Open Computer Use**. [Setup, privacy and test recording](docs/computer-use/README.md)

## Get a Bot template

Open **Apps** and choose **Bot templates**. Your browser opens the [Skydocked catalog](https://www.skydocked.com/bots). Choose **Add bot** and let your browser open Skydocked. Skydocked adds the bot automatically on a return to the same profile within 15 minutes, even after a restart. If you started in the browser or the return code expired, confirm the first install in Skydocked. Choosing the same template again keeps your edits.

The catalog also has Email Inbox Manager, Overheard, Projects Manager, Researchy and Tradbot. Adding one connects no apps and starts no routines.

Ask Dr. Eggbot or any other bot to make a bot that drafts email replies. Answer any questions about your preferences. When the bot is ready, open it in your bot list and try a sample email. Review each tool request as you would for any other bot.

To check the instructions before creating the bot, ask Dr. Eggbot for a draft. Choose **Review bot**, edit the instructions, and choose **Create**.

New templates and new versions work without another app update. Skydocked uses its offline copy when the ID and version match. Otherwise it downloads that template from www.skydocked.com. Only the public template ID goes in the request. A link cannot supply instructions, turn on an integration or start a schedule. If a template changes while the catalog is open, refresh the page and try again.

If an older build asks for an update, choose Set up manually on the site. Paste the instructions into a new bot in Manage Bot. Skydocked treats a manually created bot as a separate bot.

If Linux has no handler for the link, install or update Skydocked, start it once and try again. An AppImage registers itself for these links each time it starts.

To browse templates from your configured GitHub catalogs without leaving Skydocked, open **More** and choose **Browse in Skydocked**. You can still start with a blank bot there.

## Call a Bot

In Settings > Voice, the Models tab chooses how to transcribe your speech. Try Moonshine Tiny for English on an older CPU or Parakeet v3 for more accurate recognition. On the Read aloud tab, download the voice model that Skydocked recommends for your computer, or add the key of an online service. Offline packs run on the CPU on Windows x64 and Linux x64 or ARM64. Paradee is the smallest download. Kokoro offers 26 US and UK voices.

For the nine conversation voices, download Paradee 1.3 (Puck and Fable), Supertonic 3 FP32 (F1, M4 and F5), KittenTTS 2 Pico (Otis), Piper Northern English (Northern English Male) and Kokoro (George and Emma). In the Bot’s voice picker, choose **Conversation** to show just those installed voices. The filter appears when the picker has more than eight voices from multiple sources. Check the [Supertonic model terms](https://huggingface.co/Supertone/supertonic-3/blob/3cadd1ee6394adea1bd021217a0e650ede09a323/LICENSE) before using that pack.

On Windows x64, select Moonshine Tiny under **Settings > Voice > Models** for local English recognition. If it is installed and no recognition model is selected, Skydocked picks it automatically. Use **Microphone > Test** to check your input. Skydocked keeps up to 12 fixed preview clips in memory for quick replay. It does not cache the text or audio of your replies for this feature.

Each Bot has its own voice for calls and Play. Open the Bot's side panel and choose Voice to hear samples, choose a voice and set the speed. New Bots start with the first voice of the voice model in use. During a call, open the call and choose **Voice** to change the next reply.

Open a Bot's chat and choose Start voice chat beside the microphone. Wait for Listening. The Bot starts to answer with its first sentence, while it still writes the rest. Speak to interrupt, for example with “Change the report to use bullet points”. A noise or a short “okay” does not cut the Bot off. If a tool runs at that time, the Bot answers you first and makes the change when the tool ends. Other people who talk near the microphone can interrupt too. If you pause inside a sentence and go on, the Bot takes it as one message. Use the cards in the chat or in the open call to approve or deny tools. A spoken “yes” cannot approve a tool. Use headphones if Skydocked reports that echo cancellation is unavailable. After your first call, Skydocked keeps the speech models loaded and the microphone open, so that the next call starts at once. It does not record between calls. To save up to 900 MB of memory, turn off **Settings > Voice > Advanced > Keep calls ready**.

You can type in another chat, use a room or open Settings while you talk. The call is a small island at the top of the chat, and it follows you. Its waveform shows your voice in white and the Bot's in its color. Click the island to open the call over the chat, and press Escape or choose **Back to the chat** to fold it. A message that you type folds it too. Say “end call” on its own or choose **End voice chat**. While muted, use the button.

The words of a call stay out of the chat. After you hang up, the chat shows one line, such as **Call · 4 min**. Choose **Open** to read the report, which lists facts, decisions, corrections, actions and open questions. The Bot reads the same report before its next answer, so you can go on by typing or in another call. Until the report is saved, Skydocked keeps the words in a private file, and the Bot uses those instead. It deletes them once the report is saved.

For the fastest answers, pick a model with an API key, because the Claude Code, Codex, Grok and OpenCode programs give a reply only when it is complete. On a computer without a fast processor, Piper answers sooner than Kokoro.

Desktop voice calls work without Skydocked Home. For a fully local call, use a local Bot, select an installed Ollama chat model, download a speech recognition model and choose a downloaded voice for the Bot. Turn on **Settings > Voice > Advanced > Offline calls only**. Once the models are installed, calls need no internet connection or API key. Skydocked disables tools for those turns and refuses a remote model. Offline mode applies to calls. It leaves dictation and manual playback settings alone. Your local model writes the report too. The report belongs to the chat, so switching that chat to a hosted model later can send it the report.

For hosted speech, [check the provider options and costs](prototypes/orbit-voice/providers.md). Recognition sends audio, playback sends reply text, and the Bot's model receives the conversation. [Compare voice samples and desktop measurements](prototypes/orbit-voice/README.md).

## Send a Bot to Google Meet

Open a local Bot’s chat, choose **+** > **Google Meet** and paste a Google Meet link. Get permission to take notes before you join. Sign the Bot in with a Google account that the host has invited, because Meet often turns away guest note takers. Keep Skydocked running and your computer awake.

The Bot groups Meet captions into notes on your computer. To ask questions in the call, turn on **Reply in Meet chat** before joining. Try `@Pip what did we decide?` with your Bot’s name. **View meeting** shows recent captions and lets you leave. Choose **+** > **Google Meet** to read, copy or delete saved notes and captions.

[Google Meet setup](docs/google-meet.md) covers Chrome, signing in, what stays on your computer and how to test a call.

## Get a reminder in the original chat

In the main desktop window, open a private message’s menu and choose **Remind me**. Edit the words and choose a local time. You can also select a line under **Remind me about a note** in saved Meet notes. Deleting the notes removes their reminders.

- Choose **Ask if I heard back** for a private check-in, or **Track until done** to say what will count as done. Mark it done yourself or choose **Still waiting**. For a Google task, choose **Watch a Google task** to check its due date and completion automatically.
- Choose **Prepare for an event** to bring back that message or note before an appointment. Enter the time yourself or pick a timed Google Calendar occurrence in the next 90 days. Only you see the reminder.
- Linked items are checked every six hours and when due. Skydocked verifies old alerts when you return. Choose **Only if the date changes** to skip ordinary due alerts. Set quiet hours for one reminder, snooze it or stop tracking. You have a minute to undo.
- On a sent Gmail draft card, choose **Check later for a reply**. At the deadline Skydocked reads the thread’s message metadata. If you choose to follow up, review the text and original To recipients. Sending checks the thread again and leaves out Cc and Bcc.
- When a Bot asks to create or move a Google Calendar event, choose **Check availability**. You can check additional calendars on the same account. Keep the time, check another time or cancel. Saving requires confirmation and a fresh check.
- A warning in the Bot’s chat links to routines that need attention. Reviewing skipped matches leaves them skipped. In Settings, **Suggest routines** lets Skydocked offer schedules for repeated reminders and Google checks. Use **Count for routines** on an eligible reply to include a check it missed. Review the days before saving.

Keep the desktop app running for reminder notifications. Missed checks resume when the computer wakes. Reminder records and Gmail checks stay with the daemon where you set them up and do not move with a Home transfer. Private reminders do not call a model. A scheduled Bot routine can use a paid model.

## Continue on another device

[Skydocked Home](docs/skydocked-home.md) keeps your Bots, chats, memories, tasks and schedules on one private box in Skydocked Cloud. The box runs even when both computers are off. It needs a deployed Skydocked Cloud service and one free box on your plan.

On the computer that has your work, open Settings > Account and choose “Sign in to Skydocked Home”. Check “Move this installation to an empty Skydocked Home”. After the move, set up a model provider on the box. On your other computer, sign in to the same account with the move box unchecked. The [iPhone client](apps/mobile/README.md#sign-in-to-skydocked-cloud) and `agentctl home login` can join too.

## Common questions

**Where do my conversations go?** Local Skydocked keeps them in `~/.agentd` on your computer. Skydocked Home keeps them on your account's Cloud box. In both cases, `agentd` sends the conversation to your chosen model service so it can answer.

**Where are my API keys?** On your computer, encrypted. The keys you add under **Providers** are in `~/.agentd/provider-keys.enc`, and the keys for your Bots are in the Vault. Your computer's keyring keeps the key to both files. A move leaves both behind. A provider key you add while signed in to Skydocked Home goes to your Cloud box.

**Can a Bot change my files without asking?** Yes. Both **Auto-review** and **Run everything** can allow changes without a card, including through connected tools. To request confirmation, open **Settings > Permissions** and add “Ask before writing or changing any file” to **Ask first**. This applies to every Bot. A model matches the rule and can misunderstand it. See the [decision table](SECURITY.md#approvals).

**Do routines run while Skydocked is closed?** Skydocked Home runs scheduled routines while your devices are off. In local mode, [run agentd as a service](docs/install.md#choose-how-agentd-runs) and leave that computer on.

**Does Skydocked update itself?** Checks are manual. Choose **Settings > Updates > Check**. For Arch or a build without a configured updater, [install the new version yourself](docs/install.md#update-skydocked).

**Does Skydocked run on macOS or Windows?** No package is planned for them in v1.0. You can build a [preview for Windows 11](docs/windows.md) yourself. The daemon is untested on macOS.

## Run the daemon from source

You need Linux and Node 24.
If you use nvm, run `nvm install` in the repository root to select Node 24 before running `npm ci`.
To let the agent run commands, you also need [bubblewrap](https://github.com/containers/bubblewrap). Most distributions have it as the package `bubblewrap`.
Without bubblewrap the daemon still works, but it does not offer `run_command`.
The Tailscale connector also needs a program written in Go. With Go 1.27.4 or later, build it with `npm run build:tailnet:windows` on Windows or `npm run build:tailnet` on other platforms. The packages include it.

### Try it without an API key

The fake provider follows a script in your message, so you can try every feature offline.

1. Install and build.

	```sh
	npm ci
	npm run build
	alias agentctl="node $PWD/dist/cli.js"
	```

2. Choose a throwaway home, and select the fake provider.

	```sh
	export AGENTD_HOME=/tmp/agentd-demo
	mkdir -p "$AGENTD_HOME"
	echo '{"provider": {"kind": "fake"}}' > "$AGENTD_HOME/config.json"
	```

3. Start the daemon.

	```sh
	node dist/main.js &
	```

	`agentctl doctor` checks the setup and prints a fix for each problem.

4. Ask for a file. A line that starts with `call` tells the fake provider which tool to use.

	```sh
	session=$(agentctl new demo)
	agentctl send "$session" 'call write_file {"path": "hello.txt", "content": "hi"}'
	```

	`agentctl` prints the command that approves the call, and exits. The daemon waits for your decision.

5. Run the printed `agentctl approve` command.

	The file is now in `/tmp/agentd-demo/workspace/hello.txt`.

6. Stop the daemon.

	```sh
	kill %1
	```

### Use Claude

1. Sign in.

	```sh
	ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
	```

2. Unset `AGENTD_HOME`, or delete the `provider` key from `config.json`. The default provider is Claude.

3. Start the daemon and send a message.

	```sh
	node dist/main.js &
	agentctl send "$(agentctl new)" 'What files are in the workspace?'
	```

### Keep it running

If the daemon crashes, it continues open turns when it starts again. It does not start itself again.
On Linux, a systemd user service can do that. The Arch package and the `.deb` already contain one, so these steps are only for a daemon that you run from source.

1. Save this unit as `~/.config/systemd/user/agentd.service`. Change the two paths to match your computer. The first one must be Node 24, and the Node package of your distribution can be older.

	```ini
	[Unit]
	Description=Personal agent daemon

	[Service]
	ExecStart=/usr/bin/node /path/to/grok-bot-clone/dist/main.js
	Restart=on-failure

	[Install]
	WantedBy=default.target
	```

2. Start the service.

	```sh
	systemctl --user enable --now agentd
	```

## Run the tests

```sh
npm run typecheck
npm test
```

The tests use the fake provider and local MCP servers. They need bubblewrap, and no API key.

When Node reports more than eight available CPUs, `npm test` runs up to four test files at once. You can override the limit with `npm test -- --maxWorkers=8`. On shared machines, finish the full test suite before starting a Rust build. Running both together can cause daemon startup timeouts.

## Read more

- [Install Skydocked on Linux](docs/install.md) covers each package, updates, removal, and how to publish a release.
- [Troubleshooting](docs/troubleshooting.md) covers Ubuntu, Wayland, and Hyprland.
- [Give Bots their own computers](docs/boxes.md) covers shared and private computers on Docker, VirtualBox, Hyper-V, Proxmox VE, TrueNAS and vSphere.
- [Set up a connector](docs/connectors.md) covers GitHub, Google, Slack, Vercel, and Tailscale.
- [Security policy](SECURITY.md) explains how to report a vulnerability, and what the sandbox protects.
- [Changelog](CHANGELOG.md) lists what is in v1.0.
- [Reference](docs/reference.md) lists the configuration, tools, skills, commands, and HTTP API.
- [Pages](docs/pages.md) covers what a Bot can put on a Page, share links, and how a Page is kept safe.
- [Design](docs/design.md) explains crash recovery, approvals, secrets, and what the workspace does not protect.
- [Prototype results](docs/prototypes.md) has the measurements behind three design choices.
