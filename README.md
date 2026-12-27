# Orbit

Orbit is a desktop app for personal AI Bots that run on your own computer.
A Bot chats with you, works with files in one workspace folder, runs commands in a sandbox, and wakes up on a schedule. It asks you before it writes a file or runs a command.

Three programs make up Orbit:

- `orbit` is the desktop app.
- `agentd` is the daemon. It keeps the conversations in SQLite, calls the model, and runs the tools. It is a normal process, without Docker or a virtual machine.
- `agentctl` is a command-line client for the daemon.

> [!NOTE]
> Version 1.0 is not released yet. Today you build Orbit from this repository. The [changelog](CHANGELOG.md) lists what is done and what is still in progress.

## Install

For the Windows 11 desktop preview, see [Build and run Orbit on Windows](docs/windows.md).

These are the packages for v1.0 on 64-bit x86 Linux. Each one includes the daemon and its own copy of Node 24.

| Package | For | State |
|---|---|---|
| Arch package | Arch Linux and its derivatives | [Build it from this repository](docs/install.md#arch-linux) today. An AUR package is planned for v1.0. |
| `.deb` | Debian 13, Ubuntu 24.04, and later versions | [Install it](docs/install.md#debian-and-ubuntu) when v1.0 is on the release page |
| Signed `AppImage` | Other distributions with glibc 2.39 or later | [Download it](docs/install.md#appimage) when v1.0 is on the release page |

Every v1.0 download will be listed in a signed `SHA256SUMS` file. [Check your download](docs/install.md#check-your-download) before you install it.

On Ubuntu 24.04, Bots cannot run commands until an administrator allows bubblewrap. [Troubleshooting](docs/troubleshooting.md#bots-cannot-run-commands-on-ubuntu) explains the fix.

## Start your first chat

You need an Anthropic API key, or the Claude Code or Codex program with a subscription.

1. Open Orbit from your application launcher, or run `orbit`. Orbit starts `agentd` for you.

2. Press **Ctrl+,** to open the settings, and choose **Providers**.

3. Connect one model service.

	- With an Anthropic API key, choose **Set up** next to Anthropic, paste the key, and choose **Save key**. You do not need to restart anything.
	- With a Claude or ChatGPT subscription, choose **Sign in** next to Claude Code or Codex, and follow the steps. Then close the settings and pick one of its models in the message field.

4. Close the settings, type a message, and press **Enter**.

The Bot answers in the conversation. If it wants to write a file or run a command, a card shows the whole call. Nothing runs until you choose **Allow**.

To use OpenAI, xAI, Gemini, OpenRouter, or Ollama:

1. Save the API key under **Providers**. Ollama needs no key.

2. Name the service and a model in `~/.agentd/config.json`. The names are `openai`, `xai`, `gemini`, `openrouter`, and `ollama`.

	```json
	{ "provider": { "kind": "ollama", "model": "<model>" } }
	```

3. Quit Orbit from its tray menu, and open it again.

If the chat does not answer, see [Troubleshooting](docs/troubleshooting.md).

## Call a Bot

In Settings > Voice, choose how to transcribe your speech. Try Moonshine Tiny for English on an older CPU or Parakeet v3 for more accurate recognition. Under Read aloud, download Kokoro Heart and press Preview. The same voice reads messages and speaks during calls.

Open a Bot's chat and choose Start voice chat beside the microphone. Wait for Listening. Speak again to interrupt. Use the chat cards to approve or deny tools. A spoken “yes” cannot approve a tool. Use headphones if Orbit reports that echo cancellation is unavailable.

For a fully local call, download both speech models, select an installed Ollama model on this computer and enable Offline calls only. Orbit disables tools for those turns and refuses a remote model. Offline mode applies to calls. It leaves dictation and manual playback settings alone. The transcript stays in the same conversation, so switching that chat to a hosted model later can send it the history.

For hosted speech, [check the provider options and costs](prototypes/orbit-voice/providers.md). Recognition sends audio, playback sends reply text, and the Bot's model receives the conversation. [Compare voice samples and desktop measurements](prototypes/orbit-voice/README.md).

## Common questions

**Where do my conversations go?** They stay in `~/.agentd` on your computer. `agentd` sends each conversation to the model service that you chose, because the model needs it to answer. With Ollama on the same computer, it does not leave the computer.

**Where are my API keys?** What you save in **Settings > Vault** is encrypted, and its key is in the keyring of your computer. A key that you save on the **Providers** page is in `~/.agentd/secrets.json`, which only your user can read. That file is not encrypted.

**Can a Bot change my files without asking?** The built-in tools ask before every write and every command. An MCP server is a program that you add yourself. Its tools ask too, unless you list them in `safeTools`. The [security policy](SECURITY.md) explains the limits.

**Do routines run while Orbit is closed?** Only if `agentd` runs as a service. See [Choose how agentd runs](docs/install.md#choose-how-agentd-runs).

**Does Orbit update itself?** Not yet. You install each new version yourself, as [Update Orbit](docs/install.md#update-orbit) explains. The app already contains an updater that refuses unsigned packages. [How Orbit checks an update](docs/install.md#how-orbit-checks-an-update) lists its checks.

**Does Orbit run on macOS or Windows?** No package is planned for them in v1.0. The daemon is untested on macOS.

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

- [Install Orbit on Linux](docs/install.md) covers each package, updates, removal, and how to publish a release.
- [Troubleshooting](docs/troubleshooting.md) covers Ubuntu, Wayland, and Hyprland.
- [Run Bots on a computer that stays on](docs/boxes.md) covers boxes on a Proxmox VM or another Docker host.
- [Set up a connector](docs/connectors.md) covers GitHub, Google, Slack, Vercel, and Tailscale.
- [Security policy](SECURITY.md) explains how to report a vulnerability, and what the sandbox protects.
- [Changelog](CHANGELOG.md) lists what is in v1.0.
- [Reference](docs/reference.md) lists the configuration, tools, skills, commands, and HTTP API.
- [Pages](docs/pages.md) covers what a Bot can put on a Page, share links, and how a Page is kept safe.
- [Design](docs/design.md) explains crash recovery, approvals, secrets, and what the workspace does not protect.
- [Prototype results](docs/prototypes.md) has the measurements behind three design choices.
