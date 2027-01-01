# Debian and Ubuntu smoke tests

These scripts check that Skydocked can work on a Debian or Ubuntu machine: that `bwrap` can start a sandbox, that a `.deb` is put together correctly, and that `agentd` starts and reports healthy. By default they install nothing, remove nothing and change no settings. They never call `sudo`.

## Run everything

To test the daemon from this checkout, build it first with `npm ci && npm run build`.

```sh
scripts/smoke-deb/run-all.sh                    # bwrap and agentd
scripts/smoke-deb/run-all.sh path/to/skydocked.deb  # the same, and the package without installing it
```

`run-all.sh` ends with a `PASS`, `FAIL` or `SKIP` line for each check. A skipped check does not fail the run unless you add `--strict`, which suits CI.

Each script also runs alone, and prints its options with `--help`.

| Exit code | Meaning |
|---|---|
| 0 | Passed. From `run-all.sh`, no check failed. |
| 1 | A check failed. Look for the lines that start with `FAIL`. |
| 2 | Wrong options, or a file you named does not exist. |
| 77 | Skipped: a tool, a build or root is missing. `run-all.sh` never returns this. |

## verify-bwrap.sh

Checks that `bwrap` is installed, that it can run a command in a user namespace, and that it can start the same kind of sandbox that `agentd` uses for `run_command`. It also prints the kernel settings that can block `bwrap`.

Run it as a normal user. Root can pass where a normal user fails.

| Failure | What to do |
|---|---|
| `bwrap is not installed` | Install the `bubblewrap` package. |
| `likely cause: AppArmor blocks…` | See [Ubuntu 24.04 and AppArmor](#ubuntu-2404-and-apparmor). |
| `user.max_user_namespaces is 0` or `kernel.unprivileged_userns_clone is 0` | An administrator turned user namespaces off. Ask them to allow it. |
| `likely cause: this is a container` | Run the check on the host or in a virtual machine. |

When `bwrap` cannot start, `agentd` still runs, but it turns `run_command` off.

## verify-deb-install.sh

```sh
scripts/smoke-deb/verify-deb-install.sh path/to/skydocked.deb
```

Reads the package with `dpkg-deb` and checks:

- the name (`skydocked`, `orbit` or `orbit-desktop`), the version and the architecture (`amd64`). Use `--expect-name`, `--expect-version` and `--expect-arch` to require other values.
- that it depends on `libwebkit2gtk-4.1-0`, and depends on or recommends `bubblewrap`.
- that it contains `/usr/bin/skydocked`, `/usr/bin/orbit`, `/usr/bin/agentd` and a desktop entry, and puts files only in `/usr`, `/etc` and `/opt`.

`does not contain /usr/bin/agentd` means the package has the app without its daemon. Skydocked then finds no `agentd` unless the user installs one separately.

`verify-deb-install.test.mjs` tests this script on small packages that it builds itself, with folders listed the way Tauri and `dpkg-deb` each write them. CI runs it. To run it yourself, use `node --test scripts/smoke-deb/*.test.mjs`.

### Install mode

`--install` runs the checks above, then installs the package with `apt-get`, checks the installed `agentd`, purges the package and looks for leftover files. It needs root. Without root it installs nothing and prints the command for you to run.

Use a disposable virtual machine or container. `apt-get` also installs the dependencies, and can upgrade packages that are already there. The script lists the dependencies it added, but does not remove them.

It stops before it changes anything if the package is already installed, or if one of the package's files already exists. If you interrupt it, it purges the package before it exits.

`the purge left these files` lists each file or directory from the package that is still there, and any new path in `/etc`, `/usr`, `/opt` or `/var` whose name contains the package name, `agentd`, `agentctl` or `l0cky12.Orbit`. A maintainer script usually made these, and the package's `postrm` should delete them.

## verify-agentd-health.sh

Starts `agentd` with a temporary home, a free port and the built-in fake provider, so it needs no API key and does not touch `~/.agentd`. It waits up to 20 seconds for `GET /v1/health` to answer `{"status":"ok"}`, then stops the daemon and checks that it exits cleanly.

It starts `$SKYDOCKED_AGENTD` if that is set, then `agentd` on `PATH`, then `dist/main.js` in this checkout. The first line of the output says which one.

To check the daemon you already use, without stopping it:

```sh
scripts/smoke-deb/verify-agentd-health.sh --running
```

A failure prints the end of the `agentd` log. `Could not locate the bindings file` means `better-sqlite3` has no native build for this version of Node. Run `npm rebuild better-sqlite3`, and use the Node version in `package.json`.

## Ubuntu 24.04 and AppArmor

Since 24.04, Ubuntu lets a program create user namespaces without root only if an AppArmor profile allows it. `bwrap` needs them, so without a profile it stops with an error such as `setting up uid map: Permission denied`. On these systems `kernel.apparmor_restrict_unprivileged_userns` is `1`. `verify-bwrap.sh` reports this but does not change it.

To allow `bwrap` and keep the restriction for everything else, load a profile for it:

1. Check whether a profile already exists. Two profiles for `/usr/bin/bwrap` conflict, so if you find one, load that one and skip step 2.

	```sh
	grep -rl bwrap /etc/apparmor.d
	```

2. Install Ubuntu's own profile. If the second command finds no file, your release does not ship one there; `dpkg -L apparmor-profiles | grep bwrap` shows where it is.

	```sh
	sudo apt install apparmor-profiles
	sudo install -m 0644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/
	```

3. Load it, then run `verify-bwrap.sh` again.

	```sh
	sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict
	```

Setting `kernel.apparmor_restrict_unprivileged_userns` to `0` also makes `bwrap` work, but it removes the protection for every program on the machine.
