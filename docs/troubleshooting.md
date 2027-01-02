# Troubleshooting Skydocked on Linux

Find your problem in this list:

- [Bots cannot run commands on Ubuntu](#bots-cannot-run-commands-on-ubuntu)
- [A command cannot use the network](#a-command-cannot-use-the-network)
- [Bots cannot open web pages](#bots-cannot-open-web-pages)
- [Skydocked does not connect to agentd](#skydocked-does-not-connect-to-agentd)
- [Restore the database from a backup](#restore-the-database-from-a-backup)
- [Text looks soft on a scaled monitor](#text-looks-soft-on-a-scaled-monitor)
- [The tray icon is missing](#the-tray-icon-is-missing)
- [Skydocked does not open at login](#skydocked-does-not-open-at-login)
- [Quick Chat on Wayland](#quick-chat-on-wayland)
- [The window is blank or flickers](#the-window-is-blank-or-flickers)

## Read the log

Skydocked keeps a log on your computer. It leaves your computer only when you send a [problem report](#report-a-problem) with **Include the recent log** on. It says which step of a request, a call, a meeting or a routine failed, and why.

- `agentctl logs` prints the newest entries, and `agentctl logs --follow` keeps printing new ones. `agentctl doctor` checks the setup and prints a fix for each problem.
- **See what is sent** in **Report a problem** shows the newest part of the log. See [Report a problem](#report-a-problem).
- The files are in `~/.agentd/logs`. If `agentd` runs as a systemd user service, `journalctl --user -u agentd` has its lines too.

The lines of one attempt have the same `attempt` id. `step` says how far it got, and `error`, `type`, `code` and `at` say why it failed.

The log has no messages, captions, names, email addresses, meeting links, file contents or passwords. Skydocked keeps only the technical words of an error and writes `…` for all others.

It takes up to 25 MB, and Skydocked removes entries after 30 days.

### Log more details

1. Open **Settings**, **General**.
2. Under **Diagnostics**, turn on **Debug mode**. You don’t need to restart Skydocked.
3. Do what failed again, then [report the problem](#report-a-problem).

Debug mode adds each request, retry and wait. It takes up to 25 MB more and stays on until you turn it off. It leaves out the same private text.

## Bots cannot run commands on Ubuntu

### The symptom

A Bot chats, reads files, and writes files, but says that it has no way to run a command. The log has a line like this:

```json
{"level":"error","message":"run_command is off, because bubblewrap (bwrap) cannot start","reason":"bwrap: setting up uid map: Permission denied"}
```

The reason can also be `bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted`.
If the reason is `spawn bwrap ENOENT`, bubblewrap is not installed. Run `sudo apt install bubblewrap` and [restart agentd](#restart-agentd).

### The cause

`agentd` runs each command inside [bubblewrap](https://github.com/containers/bubblewrap), a program that is called `bwrap`. Bubblewrap builds its sandbox with an unprivileged user namespace, which is a Linux feature that needs no root access.

Since version 24.04, Ubuntu restricts that feature with AppArmor. A program without an AppArmor profile can create the namespace, but it cannot use any capability inside it. The [Ubuntu 24.04 release notes](https://documentation.ubuntu.com/release-notes/24.04/) describe the change.
`bwrap` then cannot set up the sandbox. `agentd` does not run commands without a sandbox, so it turns `run_command` off. Everything else still works.

To check that this is the cause, run these commands:

```sh
cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns
bwrap --unshare-user --ro-bind / / true
```

If the first command prints `1` and the second one prints an error, AppArmor blocks bubblewrap. If the first file does not exist or contains `0`, the cause is something else.

### Fix it with the AppArmor profile for bubblewrap

This is the better fix, because the restriction stays on for every other program. Ubuntu has a profile with the name `bwrap-userns-restrict`. It lets `bwrap` set up a sandbox, and gives no capabilities to the programs inside it.

The profile applies to every program that uses `/usr/bin/bwrap`, which includes Flatpak. Ubuntu [advises](https://discourse.ubuntu.com/t/understanding-apparmor-user-namespace-restriction/58007) that only administrators who know AppArmor add it by hand, because a later update can bring its own copy.

On Ubuntu 24.04, the profile is in the package `apparmor-profiles`, and it is not active:

1. Install the package.

	```sh
	sudo apt install apparmor-profiles
	```

2. Copy the profile to the folder that AppArmor loads at startup.

	```sh
	sudo install -m 0644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/
	```

3. Load it now.

	```sh
	sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict
	```

4. Run the `bwrap` command from the check again. It prints nothing when it works.

5. [Restart agentd](#restart-agentd).

On Ubuntu 25.04 and 25.10, the package `apparmor` already contains the profile in `/etc/apparmor.d/`. If `bwrap` still fails there, load the profile again with step 3.

To undo the fix on Ubuntu 24.04, run `sudo apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict`, and delete that file.

### Turn the restriction off instead

Use this only if the profile does not work for you. It removes the protection for every program on the computer, and Ubuntu added that protection because kernel exploits often use this feature.

To turn it off until the next restart of the computer, run this command:

```sh
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
```

To keep it off, put this line in `/etc/sysctl.d/60-apparmor-namespace.conf`, and restart the computer:

```ini
kernel.apparmor_restrict_unprivileged_userns=0
```

Do not run Skydocked or `agentd` with `sudo` to get around the restriction. An MCP server would then run as root too.

### Restart agentd

`agentd` checks bubblewrap only when it starts.

- If Skydocked started `agentd`, choose **Quit Skydocked** in the tray menu, and open Skydocked again.
- If the service started it, run `systemctl --user restart agentd`.

A conversation that is already open gets `run_command` only after its next summary. To use commands at once, create a new Bot. [Design](design.md#memory-and-summaries) explains why.

## A command cannot use the network

A command that a Bot runs fails with a message such as `Could not resolve host`. `npm install`, `git fetch`, and `curl` are examples.

This is intended. The sandbox has no network, so a command cannot reach the internet, your local network, or services on your own computer. No setting turns it on. Run the command yourself in the workspace folder, and let the Bot continue with the files.

## Bots cannot open web pages

If the Bot says that it has no browser, there is no Chromium that `agentd` can use.

On 64-bit x86 Linux, open the **Browser** tab and choose **Set up browser**. Skydocked downloads Chrome for the Bots. You don't need to restart anything.

On other computers, or to use a browser of your own:

1. Install Chromium or Google Chrome from the packages of your system. If it is not on `PATH`, set `browser.path` in `~/.agentd/config.json` to its absolute path. Skydocked then uses only that path.
2. Restart `agentd`.
3. If the log has the line `the browser tools are off, because there is no Chromium`, `agentd` still finds none. Otherwise create a new Bot, or wait for the next summary of an open conversation.

If the Bot has the tools but every page fails with a message from Chromium about its sandbox, the system does not let that Chromium create one. This happens on Ubuntu with a Chromium that did not come from a package. `agentd` does not start Chromium without its sandbox.

### The browser cannot start its sandbox on Ubuntu

Since version 24.04, Ubuntu lets only programs with an AppArmor profile create the sandbox. Give the browser of the Bots a profile:

```sh
sudo tee /etc/apparmor.d/skydocked-browser > /dev/null <<EOF
abi <abi/4.0>,
include <tunables/global>

profile skydocked-browser $HOME/.agentd/browser/*/chrome flags=(unconfined) {
  userns,
}
EOF
sudo apparmor_parser --replace /etc/apparmor.d/skydocked-browser
```

Then choose **Try again** in the setup. The profile lets a program at that path create user namespaces, which Ubuntu otherwise refuses. To undo it, run `sudo apparmor_parser --remove /etc/apparmor.d/skydocked-browser` and delete the file.

You can also install Google Chrome from its own package, which brings a profile. Restart Skydocked afterwards.

If the **Browser** tab says that no page is open, the page was not used for ten minutes, or the Bot has not opened one. Type an address there to open one yourself.

If the Vault cannot show or save a website login, the keyring of your desktop is locked or not running. Unlock it, then open the Vault again.

If Skydocked says that the saved API keys are locked, unlock the keyring in the same way, then try again. If it says that the keychain no longer has their key, move the file that it names away, and add the API keys again.

If only addresses on your own computer or network fail, this is intended. Bots can open only sites on the public internet.

## Skydocked does not connect to agentd

Open the settings with **Ctrl+,** and look at **General**, **About this build**, **agentd**. The note under it is the reason.

| Reason | What to do |
|---|---|
| "agentd is not running and was not found on this computer" | Install a package that contains `agentd`, or set `SKYDOCKED_AGENTD` to its full path before you start Skydocked. |
| "Unrecognized key", or a line that names `config.json` | Correct `~/.agentd/config.json`. `agentd` does not start with an unknown key or with JSON that is not valid. |
| A line that says that `secrets.json` or `token` "is readable by other users" | Run the `chmod 600` command from the message. |
| "another daemon is already running with home" | Another `agentd` uses the same folder. Quit the other Skydocked, or stop the service with `systemctl --user stop agentd`. |
| "address already in use" | Another program, or the `agentd` of another user, has the port. Set another `port` in `~/.agentd/config.json`, for example `{"port": 7718}`. |
| "no agentd of this user listens on port" | Skydocked did not send its token, because no `agentd` of your user has that port. If `agentd` does not start again within a minute, [read its log](#read-the-log). |
| "database is locked" | Another program has kept `~/.agentd/agentd.sqlite` locked for more than five seconds. Close programs that have the file open, such as a database browser or a backup tool. |
| "could not upgrade the database" | The database is as it was before. The end of the message is the cause, for example a full disk. Correct it, and `agentd` tries again at its next start. |
| "could not confirm the upgrade" | Saving the upgrade failed, so the database can be at the old or the new version. The end of the message is the cause. For a disk error, check the disk and its free space. Then start `agentd` again. If data is missing, [restore the backup](#restore-the-database-from-a-backup) that the message names. |
| "but this agentd knows only version" | A newer `agentd` has used the database. Install that version or a later one. |
| Another reason | [Read the log](#read-the-log). |

Skydocked tries again by itself. It waits longer after each failure, up to one minute.

## Restore the database from a backup

Before an upgrade changes the database, `agentd` writes a copy of it to `~/.agentd`, for example `agentd.sqlite.v0-20260131T093000000Z.bak`. The name contains the version of the database and the time in UTC.

A restore removes everything that happened after the copy was made. The version of `agentd` that you have installed upgrades the restored database again. To stay on the old version, install the old `agentd` first.

1. Stop `agentd`. If Skydocked started it, choose **Quit Skydocked** in the tray menu. If the service started it, run `systemctl --user stop agentd`.

2. Move the current database and all its backups to a new folder, together with the `-wal` and `-shm` files. SQLite could otherwise mix the old files with the restored database.

	```sh
	replaced=$(mktemp -d ~/.agentd/replaced-XXXXXX) && mv ~/.agentd/agentd.sqlite* "$replaced"/
	```

	If this command shows an error, do not continue. The next step would overwrite the current database.

3. In the same terminal, copy the backup to the name of the database. Use the name of your backup.

	```sh
	cp "$replaced"/agentd.sqlite.v0-20260131T093000000Z.bak ~/.agentd/agentd.sqlite
	```

4. Start `agentd` again.

The new folder holds the replaced database and every backup. Delete it only when you need none of them. To try another backup, do all the steps again, and take the backup from the first folder.

## Text looks soft on a scaled monitor

Skydocked draws its window with GTK 3, which does not support the Wayland protocol for fractional scaling. At a scale such as 1.25 or 1.5, the compositor scales the finished picture, so text can look soft.

Use a whole number as the scale of that monitor, such as 1 or 2. On Hyprland, **General** in the settings shows the scale of each monitor.

Tiled windows are tested in Hyprland 0.57.2 at the scales 1.25 and 1.5.

## The tray icon is missing

Skydocked shows its icon through the StatusNotifier interface, so your bar or desktop must support that interface. Skydocked needs no appindicator library.

- On Hyprland and other compositors without a panel, run a bar with a tray. In Waybar, add the `tray` module.
- On GNOME, install an extension that adds AppIndicator support. GNOME has no tray of its own.
- In the settings, check that **General**, **Show in system tray** is on. The note "No bar with a tray was found" means that nothing on the desktop shows tray icons.

The tray changes what the close button does. With a tray, Skydocked hides the window and keeps running. Without a tray, Skydocked quits, and it stops the `agentd` that it started. Routines then stop too, unless [agentd runs as a service](install.md#choose-how-agentd-runs).

The icon is tested in the Xfce panel. The icon and its menu are tested in Waybar on Hyprland. The bar that comes with Sway shows the icon but no menu.

## Skydocked stays on another workspace

On Hyprland, a click on a notification or on **Open Skydocked** in the tray menu may not take you to the Skydocked window. Skydocked asks for the focus, but Hyprland ignores that request unless you allow it.

To allow it for Skydocked only, add this rule to `hyprland.lua`:

```lua
hl.window_rule({
  name = "skydocked-focus",
  match = { title = "^(Skydocked)$" },
  focus_on_activate = true,
})
```

## Skydocked does not open at login

**General**, **Open at login** in the settings writes the file `~/.config/autostart/com.skydocked.Desktop.desktop`, or the same file under `$XDG_CONFIG_HOME` if you set it. Your desktop reads that file when you log in.

- After a login, Skydocked starts in the tray and opens no window. If there is no tray after 10 to 15 seconds, the window opens minimized. A compositor that cannot minimize windows, such as Sway, shows it as a normal window.
- On Hyprland and other compositors without a desktop environment, nothing may read the autostart folder. Start Skydocked from the configuration of the compositor instead, with the command `skydocked --at-login`.
- If you move the AppImage or replace it with a new version, start it once yourself. Skydocked then writes the new location into the file.

## Quick Chat on Wayland

**The shortcut does nothing.** Skydocked asks the desktop portal for a global shortcut. Some desktops have no portal for shortcuts, and some refuse a program without an installed desktop file. The note under **General**, **Keyboard shortcut** has the reason. Bind a key to this command in the settings of your desktop instead:

```sh
skydocked --quick-chat
```

**The window opens in the wrong place.** A Wayland program cannot choose the position of its window. On Hyprland, **General** in the settings has an example that you can copy. Skydocked never changes your Hyprland configuration. With a `hyprland.lua` file, the example has the key and a window rule. With the older `hyprland.conf` syntax, it has only the key, so write a rule yourself that makes the window with the title `Skydocked Quick Chat` floating and pinned.

**A click on a notification does not bring Skydocked to the front.** This is a known limit on Wayland. Open Skydocked from the tray menu.

On Hyprland, the main window has no title bar. That is intended.

## The window is blank or flickers

Some NVIDIA drivers have problems with the way that WebKitGTK shares graphics memory. Start Skydocked with that turned off:

```sh
WEBKIT_DISABLE_DMABUF_RENDERER=1 skydocked
```

## Report a problem

You do not need a GitHub account. For security problems, follow the [security policy](../SECURITY.md) instead.

1. Open **Settings**, **General**, **Report a problem**. It is in **About Skydocked** too.
2. Describe what went wrong. Leave out passwords and keys.
3. To add steps or an email address for a reply, open **Add steps or an email for a reply**.
4. To read the whole report first, open **See what is sent**. To leave out the log, turn off **Include the recent log**.
5. Choose **Send report**. Skydocked shows the number of your report.

To see how far a report is, open **About Skydocked**, **My reports**, then choose **Check status**. It says **Received**, **Accepted**, **Fixed** or **Closed**. Skydocked keeps the last 20 reports of this device.

### What a report contains

- Your description, and the steps and the email address if you add them
- The version and the package of Skydocked, the name of your system, your desktop, and whether you use Skydocked Home
- The kind of your default model service, and whether the service, its settings and the sandbox work
- The newest part of the [log](#read-the-log), up to 256 KB

Only the Skydocked team can read a report. The log and the email address are deleted after 90 days, and the rest 12 months after the report arrived. Our hosting service can keep a backup for 30 more days.

### If a report does not go out

Keep the text as it is, wait a minute and choose **Send report** again. Skydocked recognizes the report and does not file it twice. You can close the window and open it again while Skydocked runs. **Discard report** or quitting Skydocked clears it.

A build without the [reporting service](../infra/report-service/README.md) shows **Save report**, **Copy report** and **Open GitHub** instead. **Save report** puts the whole report in one file and sends it nowhere. **Copy report** leaves out the log, because anyone can read an issue on GitHub. If Skydocked does not open, use the [GitHub form](https://github.com/l0cky12/Skydocked/issues/new?template=bug_report.yml).
