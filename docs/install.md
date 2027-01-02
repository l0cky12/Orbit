# Install Skydocked on Linux

This page shows how to install, start, update, and remove Skydocked, and how to [publish a release](#publish-a-release). Skydocked supports 64-bit x86 (`x86_64`) only.

Version 1.0 is not released yet. Until then, [build the Arch package](#arch-linux) yourself. The release workflow already builds the `.deb` and the `AppImage`, but no release has them yet.

| Package | Use it on | State | Includes `agentctl` and the user service |
|---|---|---|---|
| Arch package, built from this repository | Arch Linux | Works today | Yes |
| Arch package from the AUR | Arch Linux | Planned for v1.0 | Yes |
| `.deb` | Debian 13 or later, Ubuntu 24.04 or later | Download it when v1.0 is released | Yes |
| Signed `AppImage` | Other distributions with glibc 2.39 or later | Download it when v1.0 is released | No |

Every package contains the Skydocked app, the `agentd` daemon, and its own copy of Node 24. The package manager of your distribution does not update this copy. It changes only when you install a newer version of Skydocked.

After you install Skydocked, [start your first chat](../README.md#start-your-first-chat).

## Check your download

This section applies to the files on the v1.0 release page. The release will have a `SHA256SUMS` file with the checksum of each download, and a signature of that file.

1. Download the package, `SHA256SUMS`, and its signature into the same folder.

2. Check the signature of `SHA256SUMS`. The release notes will name the signature file, the public key, and the command.

	The signature shows that the list comes from the Skydocked project. If the check fails, stop and delete the files.

3. Compare the package with the list.

	```sh
	sha256sum --check --ignore-missing SHA256SUMS
	```

	The command prints the name of your file and `OK`. If it prints `FAILED`, or finds no file to check, do not install the package.

A checksum without a valid signature shows only that the download is complete. It does not show who made the file.

## Arch Linux

The `skydocked` package contains the Skydocked app, the `agentd` daemon, and the `agentctl` command. It also installs bubblewrap.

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

Skydocked is now in your application launcher. You can also start it with `skydocked`. The old command `orbit` still works.

Before the rename, the package was called `orbit-desktop`. When pacman asks to replace or remove `orbit-desktop`, answer yes. Your chats and settings stay.

`makepkg` builds the last commit of your clone. It ignores changes that you have not committed.

### Try a build without installing it

Each run of the **Package** workflow has a `skydocked-arch` artifact with the Arch package and `skydocked-test-build.sh`. The script runs the package with a separate, empty profile, so your installed Skydocked and its data stay as they are. Web links still open in your default browser.

1. Download the `skydocked-arch` artifact and extract the ZIP file.

2. Quit Skydocked from its tray icon.

3. In the extracted folder, run the script.

	```sh
	bash skydocked-test-build.sh skydocked-*.pkg.tar.zst
	```

The script prints the folder of the test profile, and the command that opens the same profile again.

### Deploy your own changes

`scripts/deploy.sh` updates an app that you started with `skydocked-test-build.sh`, and the Skydocked Home container that it uses. Both get the last commit of your clone.

1. Create `~/.config/skydocked-deploy.conf`. `APP_ROOT` is the folder that has `reopen.sh`. The server needs Docker with buildx, and an SSH user that can use `sudo` without a password.

	```sh
	APP_ROOT=/home/you/skydocked-test.AbCd1234
	HOME_SSH=you@server
	HOME_CONTAINER=name-of-the-container
	```

2. Commit your changes, then deploy them.

	```sh
	scripts/deploy.sh
	```

The script builds both parts first, and changes nothing when a build fails. Home is offline while the script saves its data and starts the new version. Skydocked then closes and opens again. When a Bot is working, the script stops before it changes anything.

If a new version does not start, the script puts the old one back. To go back later, use the old versions that it keeps:

- The old app and a copy of its data are in `previous` in `APP_ROOT`. The copy has no downloaded models.
- The old Home is a stopped container with `-before-` in its name. Its data is in `/var/lib/skydocked-updates` on the server. Delete old versions when you no longer need them.

### Install from the AUR

An AUR package is planned for v1.0 and does not exist yet. An AUR package with a similar name is not from this project. This page will name the package when it is published.

## Debian and Ubuntu

When v1.0 is on the [release page](https://github.com/l0cky12/grok-bot-clone/releases):

1. Download the `.deb` file, and [check your download](#check-your-download).

2. Install the file. The `./` tells `apt` to install a local file with its dependencies. One of them is bubblewrap, which Bots need to run commands.

	```sh
	sudo apt install ./Skydocked_*_amd64.deb
	```

3. On Ubuntu 24.04, [allow bubblewrap in AppArmor](troubleshooting.md#bots-cannot-run-commands-on-ubuntu).

## AppImage

The `AppImage` is one file that runs without installation. When v1.0 is on the [release page](https://github.com/l0cky12/grok-bot-clone/releases):

1. Download the `.AppImage` file, and [check your download](#check-your-download).

2. Install `ca-certificates`, `fuse3`, and `bubblewrap` with the package manager of your distribution. An `AppImage` cannot install other packages. Without CA certificates, Skydocked does not work. Without bubblewrap, Skydocked works, but Bots cannot run commands. To [set up a browser for your Bots](#set-up-a-browser-for-your-bots), also install NSS, ALSA and xz: `nss alsa-lib xz` on Arch and Fedora, `libnss3 libasound2t64 xz-utils` on Debian and Ubuntu.

3. Make the file executable, and start it.

	```sh
	chmod +x Skydocked_*_amd64.AppImage
	./Skydocked_*_amd64.AppImage
	```

	If it reports that FUSE is missing, start it with `./Skydocked_*_amd64.AppImage --appimage-extract-and-run`.

4. On Ubuntu 24.04, [allow bubblewrap in AppArmor](troubleshooting.md#bots-cannot-run-commands-on-ubuntu).

Some desktops refuse the Quick Chat shortcut for a program without an installed desktop file. [Quick Chat on Wayland](troubleshooting.md#quick-chat-on-wayland) shows another way to open it.

## Set up a browser for your Bots

Do this once if Bots should open web pages. If Chrome or Chromium is already installed, Skydocked uses it and skips this step.

1. Open the **Browser** tab next to a chat.
2. Choose **Set up browser**. Skydocked downloads Google Chrome from Google, about 150 MB, and needs about 850 MB of free space while it installs. [Chrome’s terms](https://www.google.com/chrome/terms/) apply.
3. Wait until the tab shows the browser. You don’t need to restart Skydocked.

All Bots share this browser program. Each Bot has its own sign-ins, and none of them can see the browser you use. Skydocked looks for a new version once a day.

The browser is in `~/.agentd/browser`. To remove it, quit Skydocked and delete that folder. On Ubuntu, the setup can stop with a [message about the sandbox](troubleshooting.md#the-browser-cannot-start-its-sandbox-on-ubuntu).

## Choose how agentd runs

Skydocked starts `agentd` when no daemon is running, and stops it when you quit Skydocked. To use only the app, you do not need to do anything else.

To run routines while Skydocked is closed, run `agentd` as a user service. The Arch package and the `.deb` contain the unit file for it. The `AppImage` does not. The service starts when you log in and stops when you log out. Skydocked connects to it.

1. If you wrote `~/.config/systemd/user/agentd.service` yourself, stop that service and delete the file. Otherwise systemd uses your file instead of the packaged one.

	```sh
	systemctl --user disable --now agentd
	rm ~/.config/systemd/user/agentd.service
	```

2. Quit Skydocked from its tray menu. Closing the window can leave Skydocked and its daemon running, and two daemons cannot use the same `~/.agentd` directory.

3. Start the service, and enable it at login.

	```sh
	systemctl --user enable --now agentd
	```

4. Check that it is running.

	```sh
	systemctl --user status agentd
	```

To stop the service, run `systemctl --user stop agentd`. To stop it from starting at login, run `systemctl --user disable agentd`. To read its log, run `journalctl --user -u agentd`.

## Update Skydocked

Open **Settings → General → Updates** to see the installed version and choose a channel. Standard builds default to **Stable**, which tracks the latest full release. **Nightly** tracks the rolling `nightly` tag. On either channel, click **Check** to look for updates. On Windows, each installer follows its own channel.

- **Skydocked is up to date** means the selected channel has no newer version. For a Stable or Nightly update, review the notes, choose **Download** if needed, then **Restart to update**.
- **This build cannot check for updates** means the build lacks a verification key. [Install an update manually](#install-an-update-manually).
- **No stable release has been published yet** or **No nightly release has been published yet** means the channel has no manifest. Check again later or install a package manually when available.

### Linux AppImage updates

The signed [Nightly AppImage](https://github.com/l0cky12/Skydocked/releases/tag/nightly) is for Linux x86_64. Keep it in a writable folder on a filesystem that supports hard links. Use the same file each time. It uses your regular Skydocked profile and starts its bundled service when no service is already running. Back up your profile before switching.

An Arch package, a Debian package or a development binary cannot update itself. To get automatic updates, switch to this AppImage once. It keeps your Bots, chats and settings.

1. Quit Skydocked from its tray menu.

2. If you enabled the `agentd` service, turn it off. Otherwise the AppImage keeps using the old `agentd` of the package, also after an update.

	```sh
	systemctl --user disable --now agentd
	```

3. [Remove the package](#remove-skydocked), then open the AppImage.

Each AppImage defaults to its own channel. An existing Preview preference becomes Nightly. Switching channels never downgrades the app. With **Download updates automatically** on, the app checks at startup, when the window becomes visible, when connectivity returns and every 15 minutes. Data Saver pauses automatic checks where the system reports it. You can still check and download manually.

- **Update ready** means you can review the notes. Once the download is verified, **Restart to update** works offline. Finish active calls, recordings and bot work first. If a Bot starts to work after you click, Skydocked does not restart and keeps the download.
- If another build appears, **Get latest** replaces the pending download only after verification. Leaving it alone keeps your original download.
- After an update, reopen **Updates** to see the guide. **Use prompt** fills an empty draft for review. You decide whether to send it. When the previous revision is unknown, the guide shows recent changes.

Before the switch, the app checks the candidate's version and key and tries its database migration on a disposable copy. The old executable remains next to the AppImage with a `.previous` suffix. The service saves a database backup before changing an existing schema. If startup fails, preserve the current profile and inspect the failure before restoring anything. An older executable may require its matching database, and restoring an earlier database can lose later conversations.

### Install an update manually

Use these steps for Arch, which updates through `makepkg`, and for builds without a working updater. [Back up your data](release-runbook.md#a-user-goes-back-to-an-older-version) before updating.

1. Quit Skydocked from its tray menu.

2. Install the new version.

	- For the `.deb` and the `AppImage`, download the new file and repeat the steps in [Debian and Ubuntu](#debian-and-ubuntu) or [AppImage](#appimage).

	- For the Arch package, run these commands in `grok-bot-clone/packaging/arch`. The `-C` and `-f` options make `makepkg` build again when the version number is the same.

		```sh
		git pull
		makepkg -Csif
		```

3. If you use the service, restart it.

	```sh
	systemctl --user restart agentd
	```

### How Skydocked checks an update

The updater reads the selected channel’s `latest.json` from GitHub over HTTPS. It lists the version, package addresses and signatures for supported platforms. Skydocked verifies the following before installing a package.

1. The version in `latest.json` must be newer than the installed one. A beta such as `1.2.0-beta.3` is older than `1.2.0`.

2. The signature must match the downloaded package and the public key inside the installed app.

3. The version inside the signature must be the version in `latest.json`. Nobody can offer an old package as a new version, even though `latest.json` itself is not signed.

If a check fails, the updater installs nothing, and the installed version stays. Skydocked has no setting that turns these checks off.

The source configuration contains a placeholder. The Stable and Nightly workflows supply the verification key at build time. Other packagers must [set up signing](#set-up-signing).

## Remove Skydocked

1. If you enabled the service, disable it first. `systemctl` made a link in your home directory that the package manager does not remove.

	```sh
	systemctl --user disable --now agentd
	```

2. Quit Skydocked from its tray menu, then remove the package.

	- Arch Linux: `sudo pacman -R skydocked`

	- Debian and Ubuntu: `sudo apt remove skydocked`

	- AppImage: delete the file.

This removes the program. Your own data stays in these directories:

| Directory | Contents |
|---|---|
| `~/.agentd` | Conversations, memories, routines, API keys, and the default workspace |
| `~/.local/share/com.skydocked.Desktop` | Skydocked's Bots, settings, and `agentd` log |

Before the rename, the second folder was called `io.github.l0cky12.Orbit`. If you had it, the old name is now a link to the new folder, so an older version still finds your data.

Delete these directories only if you no longer want that data. You cannot undo it.

## Publish a release

This section is for maintainers. The `Package` workflow builds the three packages when you push a `v*` tag. You can also start it from the Actions tab.

### Publish Stable and Nightly

Use a GitHub environment named `preview` restricted to the `main` branch. Store the dedicated Tauri private key in the environment secret `SKYDOCKED_PREVIEW_KEY` and its base64 public key in the repository variable `SKYDOCKED_PREVIEW_PUBLIC_KEY`. The workflow uses a key without a password. Protect and back up the original separately. Configure both desktop sign-in clients before enabling releases.

Set `SKYDOCKED_PREVIEW_ENABLED` to `true` for the Package workflow. The existing secret and variable names keep older Preview installations on the same signing key.

- **Merge approved changes** checks open pull requests from this repository after PR checks and every 15 minutes. A non-author with write access must approve the current commit. Drafts, forks, requested changes and incomplete or failing checks block merging. The job squash-merges one eligible PR at a time and starts both checks on `main`. Disable this workflow in Actions to pause auto-merge.
- **Nightly** starts when CI and Desktop pass for the same commit on `main`. The Package workflow checks again at 3:17 AM Central and skips unchanged builds. If CI or Desktop failed on `main`, this daily run fails too, because no update reaches anyone until `main` passes. Both platforms use one version, such as `0.2.2-nightly.20261231.102`. The suffix is the UTC date and the Package run number. Gaps are normal. The initial 0.2.2 target sorts above earlier Linux Preview builds.
- **Promote to Stable** from **Actions → Package → Run workflow** on `main` by selecting only **Stable**. The workflow rebuilds the exact revision in the latest shared Nightly, tests both platforms and creates a draft without the Nightly suffix. Review the packages and notes before publishing it as the latest full release. The next Nightly advances the patch number automatically. The version in `src-tauri/Cargo.toml` provides the starting version before the first publication.

The [Nightly release](https://github.com/l0cky12/Skydocked/releases/tag/nightly) has direct downloads and a changelog. Both signed packages must pass before publication. The workflow keeps the newest three builds per platform, removes older ones and mirrors the combined `latest.json` to the old Windows and Preview endpoints. Keep the legacy Preview prerelease so older clients can upgrade.

Fill out **What changes**, **Try it**, **Expected result** and optionally **Test prompt** in each pull request. The guide includes up to 500 first-parent changes and uses commit titles when matching instructions are unavailable. Write **Internal only** under **What changes** to hide maintenance entries.

### Set up signing

Do this once, before the first release. [How Skydocked checks an update](#how-skydocked-checks-an-update) explains what the updater does with the key.

1. Make a key pair. Choose a password when the command asks for one.

	```sh
	npm --prefix app ci
	npm --prefix app run tauri -- signer generate -w ~/.tauri/orbit.key
	```

2. Back up `~/.tauri/orbit.key` and its password outside the repository. If you lose either one, installed copies of Skydocked cannot update, and people must install the next version by hand. Never commit the key.

3. Add the two repository secrets. The second command asks for the password.

	```sh
	gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/orbit.key
	gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
	```

4. In `src-tauri/tauri.conf.json`, replace `REPLACE_WITH_THE_UPDATER_PUBLIC_KEY` with the content of `~/.tauri/orbit.key.pub`, and commit that change. The public key is not a secret.

Without `TAURI_SIGNING_PRIVATE_KEY`, the workflow still builds the packages and warns that it skipped signing. It then writes `latest.unsigned.json`, which shows the layout of the manifest with empty signatures. Do not publish that file. If the public key does not match the private key, the workflow fails.

To build a package on your own computer without the key, add `--no-sign` to `tauri build`.

### Release a version

Follow [Tag and publish](release-runbook.md#tag-and-publish) for the tag, packages, signed checksums and draft verification. For a version tag, the workflow builds the packages. The maintainer signs the checksum list and publishes the release. Only [Nightly](#publish-stable-and-nightly) publishes automatically.
