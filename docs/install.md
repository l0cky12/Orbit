# Install Orbit on Arch Linux

This page shows how to build, install, start, and remove the `orbit-desktop` package. The package contains the Orbit app, the `agentd` daemon, and the `agentctl` command. It supports `x86_64` only.

## Install

1. Install the build tools.

	```sh
	sudo pacman -S --needed base-devel git
	```

2. Clone the repository.

	```sh
	git clone https://github.com/l0cky12/grok-bot-clone.git
	cd grok-bot-clone/packaging/arch
	```

3. Build and install the package. Run `makepkg` as your normal user. It asks for your password when it installs packages.

	```sh
	makepkg -si
	```

Orbit is now in your application launcher. You can also start it with `orbit`.

`makepkg` builds the last commit of your clone. It ignores changes that you have not committed.

The package includes its own copy of Node 20, because Orbit needs that version and Arch does not package it. `pacman -Syu` does not update this copy. Node 20 no longer gets security fixes from the Node project.

## Choose how agentd runs

Orbit starts `agentd` when no daemon is running, and stops it when you quit Orbit. To use only the app, you do not need to do anything else.

To run routines while Orbit is closed, run `agentd` as a user service. It then starts when you log in and stops when you log out. Orbit connects to it.

1. If you wrote `~/.config/systemd/user/agentd.service` yourself, stop that service and delete the file. Otherwise systemd uses your file instead of the packaged one.

	```sh
	systemctl --user disable --now agentd
	rm ~/.config/systemd/user/agentd.service
	```

2. Quit Orbit from its tray menu. Closing the window can leave Orbit and its daemon running, and two daemons cannot use the same `~/.agentd` directory.

3. Start the service, and enable it at login.

	```sh
	systemctl --user enable --now agentd
	```

4. Check that it is running.

	```sh
	systemctl --user status agentd
	```

To stop the service, run `systemctl --user stop agentd`. To stop it from starting at login, run `systemctl --user disable agentd`. To read its log, run `journalctl --user -u agentd`.

## Update

1. Quit Orbit from its tray menu.

2. In `grok-bot-clone/packaging/arch`, get the new version, then build and install it. The `-C` and `-f` options make `makepkg` build again when the version number is the same.

	```sh
	git pull
	makepkg -Csif
	```

3. If you use the service, restart it.

	```sh
	systemctl --user restart agentd
	```

## Remove

1. If you enabled the service, disable it first. `systemctl` made a link in your home directory that `pacman` does not remove.

	```sh
	systemctl --user disable --now agentd
	```

2. Quit Orbit from its tray menu, then remove the package.

	```sh
	sudo pacman -R orbit-desktop
	```

This removes every file that the package installed. Your own data stays in these directories:

| Directory | Contents |
|---|---|
| `~/.agentd` | Conversations, memories, routines, API keys, and the default workspace |
| `~/.local/share/io.github.l0cky12.Orbit` | Orbit's Bots, settings, and `agentd` log |

Delete these directories only if you no longer want that data. You cannot undo it.
