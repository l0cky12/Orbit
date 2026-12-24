# Install Orbit

This page shows how to install, update, and remove Orbit, and how to publish a release. Every package contains the Orbit app and the `agentd` daemon, and supports `x86_64` only.

| Package | Use it on | Includes `agentctl` and the user service |
|---|---|---|
| `orbit-desktop` | Arch Linux | Yes |
| `.deb` | Ubuntu 24.04 or later, Debian 13 or later | Yes |
| AppImage | Other distributions with glibc 2.39 or later | No |

Each package includes its own copy of Node 24. The package manager of your distribution does not update this copy. It changes only when you install a newer version of Orbit.

## Install on Arch Linux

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

## Install the .deb

1. Download the `.deb` file from the [Releases page](https://github.com/l0cky12/grok-bot-clone/releases).

2. Install it. `apt` also installs bubblewrap.

	```sh
	sudo apt install ./Orbit_*_amd64.deb
	```

## Run the AppImage

1. Install `ca-certificates`, `fuse3` and [bubblewrap](https://github.com/containers/bubblewrap) with your package manager. Orbit does not work without the first two. Without bubblewrap, `agentd` works but cannot run commands.

2. Download the `.AppImage` file from the [Releases page](https://github.com/l0cky12/grok-bot-clone/releases).

3. Make the file executable, and start it.

	```sh
	chmod +x Orbit_*_amd64.AppImage
	./Orbit_*_amd64.AppImage
	```

## Choose how agentd runs

Orbit starts `agentd` when no daemon is running, and stops it when you quit Orbit. To use only the app, you do not need to do anything else.

To run routines while Orbit is closed, run `agentd` as a user service. It then starts when you log in and stops when you log out. Orbit connects to it. The AppImage does not include this service.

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

2. Install the new version. For the `.deb` and the AppImage, download the new file and repeat the steps above. On Arch Linux, run these commands in `grok-bot-clone/packaging/arch`. The `-C` and `-f` options make `makepkg` build again when the version number is the same.

	```sh
	git pull
	makepkg -Csif
	```

3. If you use the service, restart it.

	```sh
	systemctl --user restart agentd
	```

Orbit contains an updater that accepts only signed packages, but the app has no button for it yet.

## Remove

1. If you enabled the service, disable it first. `systemctl` made a link in your home directory that `pacman` does not remove.

	```sh
	systemctl --user disable --now agentd
	```

2. Quit Orbit from its tray menu, then remove the package. If you use the AppImage, delete the file instead.

	```sh
	sudo pacman -R orbit-desktop   # Arch Linux
	sudo apt remove orbit          # Ubuntu and Debian
	```

This removes every file that the package installed. Your own data stays in these directories:

| Directory | Contents |
|---|---|
| `~/.agentd` | Conversations, memories, routines, API keys, and the default workspace |
| `~/.local/share/io.github.l0cky12.Orbit` | Orbit's Bots, settings, and `agentd` log |

Delete these directories only if you no longer want that data. You cannot undo it.

## Publish a release

This section is for maintainers. The `Package` workflow builds the three packages when you push a `v*` tag. You can also start it from the Actions tab.

### Set up signing

Do this once. The updater accepts a package only if its signature matches the public key inside the installed app.

1. Make a key pair. Choose a password when the command asks for one.

	```sh
	npm --prefix app ci
	npm --prefix app run tauri -- signer generate -w ~/.tauri/orbit.key
	```

2. Back up `~/.tauri/orbit.key` and its password outside the repository. If you lose either one, installed copies of Orbit cannot update, and people must install the next version by hand. Never commit the key.

3. Add the two repository secrets. The second command asks for the password.

	```sh
	gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/orbit.key
	gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
	```

4. In `src-tauri/tauri.conf.json`, replace `REPLACE_WITH_THE_UPDATER_PUBLIC_KEY` with the content of `~/.tauri/orbit.key.pub`, and commit that change. The public key is not a secret.

Without `TAURI_SIGNING_PRIVATE_KEY`, the workflow still builds the packages and warns that it skipped signing. It then writes `latest.unsigned.json`, which shows the layout of the manifest with empty signatures. Do not publish that file. If the public key does not match the private key, the workflow fails.

To build a package on your own computer without the key, add `--no-sign` to `tauri build`.

### Release a version

1. Set the same version in `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and `pkgver` in `packaging/arch/PKGBUILD`, and merge that change into `main`.

2. Push a tag for that version, for example `v1.0.0`. The workflow fails if the tag does not match.

3. When the workflow is done, download its files and publish them. Orbit looks for `latest.json` in the latest release, so upload it with the packages.

	```sh
	gh run download <run-id> --dir release
	gh release create v1.0.0 --verify-tag release/{orbit-desktop,orbit-linux}/* release/updater/latest.json
	```

`latest.json` lists the `.deb` and the AppImage only. The Arch package updates through `makepkg`.
