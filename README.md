# grok-bot-clone

A personal agent daemon that runs on your own computer.
`agentd` is the daemon. `agentctl` is a thin command-line client for it.
The daemon keeps sessions in SQLite, runs tools in one workspace directory, asks you before it writes, and wakes up on a schedule.
It runs as a normal process, without Docker or a virtual machine.

You need Linux, and Node 20.19 or a later Node 20 release.
To let the agent run commands, you also need [bubblewrap](https://github.com/containers/bubblewrap). Most distributions have it as the package `bubblewrap`.
Ubuntu 24.04 blocks bubblewrap until an administrator adds an AppArmor profile that allows it.
Without bubblewrap the daemon still works, but it does not offer `run_command`. macOS is untested.

## Install Orbit

Orbit is the desktop app for the daemon. On Arch Linux, one package installs Orbit, `agentd`, and `agentctl`.
To build and install it, follow [Install Orbit on Arch Linux](docs/install.md).
The package includes Node and installs bubblewrap, so you do not need to install them first.
To run the daemon from source instead, start with [Try it without an API key](#try-it-without-an-api-key).

## Try it without an API key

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

## Use Claude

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

## Keep it running

If the daemon crashes, it continues open turns when it starts again. It does not start itself again.
On Linux, a systemd user service can do that.

1. Save this unit as `~/.config/systemd/user/agentd.service`. Change the two paths to match your computer.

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

## Read more

- [Reference](docs/reference.md) lists the configuration, tools, skills, commands, and HTTP API.
- [Design](docs/design.md) explains crash recovery, approvals, secrets, and what the workspace does not protect.
- [Prototype results](docs/prototypes.md) has the measurements behind three design choices.
