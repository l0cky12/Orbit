# Install Orbit on Linux

This page shows how to install, start, update, and remove Orbit. Orbit supports 64-bit x86 (`x86_64`) only.

Version 1.0 is not released yet. Until then, only [Arch Linux](#arch-linux) has a package, and you build it yourself. The other sections describe the packages that are planned for v1.0. They have placeholders, such as `<file>`, where a name is not final.

| Package | State |
|---|---|
| Arch package, built from this repository | Works today |
| Arch package from the AUR | Planned for v1.0 |
| `.deb` for Debian and Ubuntu | Planned for v1.0 |
| Signed `AppImage` | Planned for v1.0 |

After you install Orbit, [start your first chat](../README.md#start-your-first-chat).

## Check your download

This section applies to the files on the v1.0 release page. The release will have a `SHA256SUMS` file with the checksum of each download, and a signature of that file.

1. Download the package, `SHA256SUMS`, and its signature into the same folder.

2. Check the signature of `SHA256SUMS`. The release notes will name the signature file, the public key, and the command.

	The signature shows that the list comes from the Orbit project. If the check fails, stop and delete the files.

3. Compare the package with the list.

	```sh
	sha256sum --check --ignore-missing SHA256SUMS
	```

	The command prints the name of your file and `OK`. If it prints `FAILED`, or finds no file to check, do not install the package.

A checksum without a valid signature shows only that the download is complete. It does not show who made the file.

## Arch Linux

The `orbit-desktop` package contains the Orbit app, the `agentd` daemon, and the `agentctl` command. It also installs bubblewrap.

### Build the package from this repository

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

### Install from the AUR

An AUR package is planned for v1.0 and does not exist yet. An AUR package with a similar name is not from this project. This page will name the package when it is published.

## Debian and Ubuntu

The `.deb` package is planned for v1.0. When it is on the release page:

1. [Check your download](#check-your-download).

2. Install the file. The `./` tells `apt` to install a local file with its dependencies.

	```sh
	sudo apt install ./<file>.deb
	```

3. Check that bubblewrap is installed. Bots need it to run commands.

	```sh
	bwrap --version
	```

	If the command is missing, run `sudo apt install bubblewrap`.

4. On Ubuntu 24.04, [allow bubblewrap in AppArmor](troubleshooting.md#bots-cannot-run-commands-on-ubuntu).

## AppImage

The signed `AppImage` is planned for v1.0. It is one file that runs without installation. When it is on the release page:

1. [Check your download](#check-your-download).

2. Install bubblewrap with the package manager of your distribution. An `AppImage` cannot install other packages. Without bubblewrap, Orbit works, but Bots cannot run commands.

3. Make the file executable, and start it.

	```sh
	chmod +x <file>.AppImage
	./<file>.AppImage
	```

	If it reports that FUSE is missing, start it with `./<file>.AppImage --appimage-extract-and-run`.

4. On Ubuntu 24.04, [allow bubblewrap in AppArmor](troubleshooting.md#bots-cannot-run-commands-on-ubuntu).

Some desktops refuse the Quick Chat shortcut for a program without an installed desktop file. [Quick Chat on Wayland](troubleshooting.md#quick-chat-on-wayland) shows another way to open it.

## Choose how agentd runs

Orbit starts `agentd` when no daemon is running, and stops it when you quit Orbit. To use only the app, you do not need to do anything else.

To run routines while Orbit is closed, run `agentd` as a user service. The Arch package contains the unit file for it. It then starts when you log in and stops when you log out. Orbit connects to it.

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

## Update the Arch package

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

## Remove Orbit

These steps are for the Arch package.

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
