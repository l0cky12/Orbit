# Release Skydocked

This page is for maintainers. It shows how to release Skydocked v1.0, check it, and undo it.
To install Skydocked, see [Install Skydocked on Linux](install.md). For problems on a user's computer, see [Troubleshooting](troubleshooting.md).

## Decisions that the owner still has to make

Nobody has made these decisions yet. Do not fill them in on the owner's behalf.

| Decision | State on `main` | Needed for |
|---|---|---|
| License | The repository has no license file, and `packaging/arch/PKGBUILD` says `LicenseRef-none`. | v1.0 |
| Updater signing key | The updater ships with a placeholder public key. [Set up signing](install.md#set-up-signing) before publishing. The owner makes the key pair, and decides who holds the private key and its backup. | The first package that has the updater |
| Signature of `SHA256SUMS` | [Install](install.md#check-your-download) promises a signed list. Nobody has chosen the key or the tool. | v1.0 |
| Address for update checks | Stable uses `latest.json` in the newest full GitHub release. The [update Worker](../infra/update-worker/README.md) is an alternative with staged rollouts and a kill switch. An installed app keeps the address that it shipped with. | The first package that has the updater |
| Cloudflare Worker deploys | The repository deploys none of the three Workers. The owner chooses which ones to deploy, and the account, the host names, and the secrets. | Only the features that use them |
| AUR package | The README plans one for v1.0. It does not exist, and nobody has named the account that publishes it. | v1.0, or a change to the README |

The README of each Worker has its deploy steps: [update](../infra/update-worker/README.md), [OAuth broker](../infra/oauth-broker/README.md), and [telemetry](../infra/telemetry-worker/README.md). The [GitHub App connector](connectors.md#configure-github-for-a-distribution) requires the OAuth broker. Builds without it can use device sign-in, GitHub CLI, or a token.

## Build Skydocked with Google sign-in

[Set up Google for Skydocked](google-setup.md) lists what the project owner does at Google, first for test users and later for everyone.

Use one Desktop client for all nine apps. Existing Gmail builds can keep the same client.
Enable these APIs in [Google Cloud](https://console.cloud.google.com/apis/library). Under **Google Auth Platform > Data Access**, add `openid`, `email`, and the scopes below. Prefix each scope with `https://www.googleapis.com/auth/`.

| App | API | Scopes |
|---|---|---|
| Gmail | `gmail.googleapis.com` | `gmail.readonly`, `gmail.compose` |
| Calendar | `calendar-json.googleapis.com` | `calendar.calendarlist.readonly`, `calendar.events` |
| Drive and Sites | `drive.googleapis.com` | `drive.metadata.readonly` |
| Sheets | `sheets.googleapis.com` and Drive | `spreadsheets`, `drive.metadata.readonly` |
| Docs | `docs.googleapis.com` and Drive | `documents`, `drive.metadata.readonly` |
| Slides | `slides.googleapis.com` and Drive | `presentations`, `drive.metadata.readonly` |
| Tasks | `tasks.googleapis.com` | `tasks` |
| Contacts | `people.googleapis.com` | `contacts.readonly` |

1. Use a dedicated project for Skydocked. Removing the last app can revoke access for other clients in that project.
2. In Google Auth Platform, set the app name to Skydocked and enter the support and developer contact addresses.
3. Select **External** and **Testing**. Add a disposable Gmail account under **Audience**.
4. Check that the consent screen describes the apps and permissions in the table.
5. Create a [Desktop app client](https://console.cloud.google.com/auth/clients). Skydocked uses PKCE and a local callback. Google checks both the client ID and the value it calls a client secret during sign-in and renewal.
6. Anyone with the package can read both values. Use a dedicated Desktop app client. Never use a Web application client or commit credentials.
7. Set the GitHub Actions variable `SKYDOCKED_GOOGLE_DESKTOP_CLIENT_ID` and the Actions secret `SKYDOCKED_GOOGLE_DESKTOP_CLIENT_SECRET`. Set the same two values as secrets of the [Worker](../infra/oauth-broker/README.md#serve-the-google-desktop-client), and change all four together. A build reads the same names with the prefix `ORBIT_` when a `SKYDOCKED_` one is not set.
   `npm run build` uses the two `SKYDOCKED_GOOGLE_DESKTOP_CLIENT_` variables when you export them, and otherwise downloads the client from the Worker. To use another address, set `SKYDOCKED_GOOGLE_CLIENT_URL`. Without a client, `npm run build` prints a warning. The packages and `makepkg` set `SKYDOCKED_REQUIRE_GOOGLE_CLIENT`, so they fail.
8. Check that the package includes `dist/google/desktop-client.json` without printing its contents. The box image omits the file, because Google sign-in does not work in a box. A manually configured Google client takes precedence.

### Check the package before release

Start the installed app with an empty test profile and no Google environment variables.
Cancel a Gmail sign-in and check that Skydocked saved no account. Connect the test account and approve all requested scopes.
If Google shows `403 access_denied` and says only approved testers can sign in, check **Audience > Test users** in the project that owns the Desktop client. Add the address shown on the error page, save, and retry with that account.
Restart Skydocked and its daemon. Search for a unique test message to check that Google accepts the refresh request.
Read the message, create a draft, and approve a test send to the same test account. Confirm delivery in Gmail.
Connect each of the nine Google apps with the test account. Restart Skydocked and check each app with test data.
Create a calendar event without guests. Create a spreadsheet, document, and presentation. Write a unique value to each and read it back.
Find the files in Drive. List Sites, look up a contact, and create and complete a task.
Change the default Calendar account and confirm Gmail still uses the original account.
Remove one app and verify the others still work.

Revoke access in the Google account and restart the daemon. Try another search and check that Skydocked offers **Reconnect**.
Reconnect and remove the account. Check that Skydocked no longer offers that mailbox.

Check [Google data sharing and verification](google-data-review.md) before a public release.
Use a local recording provider and fictional data to see what each request contains.
Check requests after a restart and after switching providers in a conversation that already contains Google results.

Google [expires test grants after seven days](https://support.google.com/cloud/answer/15549945).
For public distribution, complete [restricted scope verification](https://developers.google.com/workspace/gmail/api/auth/scopes).
Review [Google's data use rules](https://developers.google.com/workspace/workspace-api-user-data-developer-policy) for every model provider that receives Google data.
Disclose those transfers and obtain consent. Do not use Google data to train shared models.
Google requires a security assessment when restricted data passes through or resides on servers.

## What the build makes today

A tag that starts with `v` starts the `Package` workflow in `.github/workflows/release.yml`. You can also start it by hand. The workflow never makes a GitHub release.

| Artifact | Contents |
|---|---|
| `skydocked-arch` | Arch package and the preview script |
| `skydocked-linux` | The tested `.deb` and `AppImage` |
| `updater` | Package signatures and `latest.json` when signing is configured. An unsigned run only supplies `latest.unsigned.json` and cannot be released. |

Maintainers create and sign `SHA256SUMS` after staging the downloads.

## Release checklist

Finish this list before you push the tag.

- [ ] The owner made every decision that the table above lists for v1.0.
- [ ] The [security audit](security-audit.md) has no High or Medium finding left, or the owner accepted the rest in writing. H2 and M1 are not finished at `95c658f`.
- [ ] The version is the same in `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and `pkgver` in `packaging/arch/PKGBUILD`. All three say `0.2.0` today.
- [ ] `CHANGELOG.md` has the release date and no draft note. Its **In progress** list still names the sandbox limits, the restart of `agentd`, the activity log, and connectors, which are on `main` now.
- [ ] `SECURITY.md` and `docs/design.md` describe the current sandbox. Both still say that a command can use the network, which stopped being true with PR #44.
- [ ] The `CI` and `Desktop` workflows pass on the commit that you will tag. `Desktop` starts by itself only when the desktop code changes, so start it by hand.

	```sh
	gh workflow run desktop.yml --ref main
	gh run list --commit "$(git rev-parse origin/main)"
	```

- [ ] The `Package` workflow passes on `main` without a tag.

	```sh
	gh workflow run release.yml --ref main
	```

- [ ] The [smoke checks](#smoke-checks) pass with the packages from that run.

To repeat the checks of `CI` on your computer, use the Node version from `engines` in `package.json`, and install bubblewrap. `npm --prefix app test` and `npm run verify:live` also need Chromium. Set `SKYDOCKED_CHROMIUM` to its path.

```sh
npm ci && npm run build
npm --prefix app ci && npm --prefix app run build
npm run typecheck && npm run lint && npm run lint:rules
npm test
npm --prefix app test
npm run verify:live
```

## Build a package on your computer

On Arch Linux, commit your changes first, because `makepkg` builds the last commit.

```sh
cd packaging/arch
makepkg -s
```

[Install](install.md#build-the-package-from-this-repository) explains what the package contains. Use the [Package workflow](../.github/workflows/release.yml) for the `.deb` and the `AppImage`.

## Smoke checks

Use a disposable virtual machine with a desktop for each package. Test the file that you will publish, not a new build. Run the scripts from a clone of this repository.

1. For the `.deb`, check the file, then install and remove it. The second command needs root, and changes the machine.

	```sh
	scripts/smoke-deb/verify-deb-install.sh path/to/skydocked.deb
	sudo scripts/smoke-deb/verify-deb-install.sh --install path/to/skydocked.deb
	```

2. Install the package as [Install](install.md) describes.

3. Check the sandbox and the daemon. This uses a temporary home, and needs no API key. An `AppImage` does not install `/usr/bin/agentd`, so run only the first command for it.

	```sh
	scripts/smoke-deb/verify-bwrap.sh
	SKYDOCKED_AGENTD=/usr/bin/agentd scripts/smoke-deb/verify-agentd-health.sh
	```

4. Start Skydocked, and check these points by hand:

	- **General**, **About this build** in the settings shows that `agentd` is connected.
	- A Bot answers a message.
	- A file write and a command each wait for your approval, and run after it.
	- A command cannot open a network connection. `curl https://example.com` fails with `Could not resolve host`.
	- **Quit Skydocked** in the tray menu also ends the `agentd` that Skydocked started.

5. Start `agentd` as a [user service](install.md#choose-how-agentd-runs), and open Skydocked again. The same conversation is there. Skip this step for an `AppImage`, because it has no service.

6. Remove the package. `~/.agentd` must still exist.

From v1.0.1 on, also install the previous release first, make a conversation, and update. The conversation must still open.

[The smoke test guide](../scripts/smoke-deb/README.md) explains each failure of the scripts.

## Tag and publish

A published tag is final. If you find a mistake after you publish, release a new version.

1. Update your clone, and choose the version.

	```sh
	git switch main && git pull --ff-only
	export VERSION=1.0.0
	```

2. Check that the versions match. Each command must print a line. The Linux job also checks the tag against Cargo.toml and PKGBUILD.

	```sh
	grep -x "version = \"$VERSION\"" src-tauri/Cargo.toml
	grep -A1 -x 'name = "skydocked-desktop"' src-tauri/Cargo.lock | grep -x "version = \"$VERSION\""
	grep -x "pkgver=$VERSION" packaging/arch/PKGBUILD
	```

3. Push the tag. This starts the `Package` workflow.

	```sh
	git tag -a "v$VERSION" -m "Skydocked $VERSION"
	git push origin "v$VERSION"
	```

4. Wait for the tag push run to succeed. Use one Bash shell from the repository root for the rest of these steps. Stop on any error. If the query returns no run, check the **Package** workflow before continuing.

	```bash
	set -euo pipefail
	tag="v$VERSION"
	commit=$(git rev-parse "$tag^{commit}")
	run=$(gh run list --workflow release.yml --event push --branch "$tag" --commit "$commit" \
	  --status success --limit 1 --json databaseId --jq '.[0].databaseId // empty')
	test -n "$run"
	stage=$(mktemp -d)
	printf 'Run %s, staging in %s\n' "$run" "$stage"
	gh run download "$run" --name skydocked-arch --dir "$stage/arch"
	gh run download "$run" --name skydocked-linux --dir "$stage/linux"
	gh run download "$run" --name updater --dir "$stage/updater"
	```

5. Stage exactly one of each package and the final signed update manifest. Leave the preview script, screenshots and loose updater signatures out. Check that the manifest names these packages and includes their signatures.

	```bash
	out="$stage/downloads"
	mkdir "$out"
	one_package() { test "$#" -eq 1 && test -s "$1" && basename "$1"; }
	arch=$(one_package "$stage"/arch/*.pkg.tar.zst)
	deb=$(one_package "$stage"/linux/*.deb)
	image=$(one_package "$stage"/linux/*.AppImage)
	cp "$stage/arch/$arch" "$stage/linux/$deb" "$stage/linux/$image" "$stage/updater/latest.json" "$out/"
	jq -e --arg version "$VERSION" --arg deb "$deb" --arg image "$image" '
	  .version == $version and
	  (.platforms["linux-x86_64-deb"] | (.url | endswith("/v" + $version + "/" + $deb)) and (.signature | length > 0)) and
	  (.platforms["linux-x86_64-appimage"] | (.url | endswith("/v" + $version + "/" + $image)) and (.signature | length > 0))
	' "$out/latest.json"
	(cd "$out" && sha256sum -- "$arch" "$deb" "$image" latest.json > SHA256SUMS)
	```

6. Run the [smoke checks](#smoke-checks) on these packages. Sign `$out/SHA256SUMS` with the owner's chosen tool and key. Save the detached signature as `$out/SHA256SUMS.sig`. Put the release notes in `$stage/notes.md`, including the signature filename, trusted public key and verification command. If the key or tool is undecided, stop here.

7. Create a draft. Compare the draft's asset names with the complete inventory and download a fresh copy of every asset.

	```bash
	test -s "$out/SHA256SUMS.sig"
	gh release create "$tag" --verify-tag --draft --title "Skydocked $VERSION" --notes-file "$stage/notes.md" "$out"/*
	printf '%s\n' "$arch" "$deb" "$image" latest.json SHA256SUMS SHA256SUMS.sig | sort > "$stage/expected"
	gh release view "$tag" --json isDraft,assets --jq 'select(.isDraft) | .assets[].name' | sort > "$stage/actual"
	diff -u "$stage/expected" "$stage/actual"
	gh release download "$tag" --dir "$stage/check"
	while IFS= read -r file; do cmp "$out/$file" "$stage/check/$file"; done < "$stage/expected"
	```

8. In `$stage/check`, verify the downloaded signature using the exact command in the draft notes. Follow [Check your download](install.md#check-your-download) for each package. Require an explicit `OK` for all three packages and the manifest. A missing file, failed check or unverified signature blocks publication.

	```bash
	(cd "$stage/check" && sha256sum --check --strict SHA256SUMS)
	```

9. Only after every check passes, publish the unchanged draft.

	```bash
	gh release edit "$tag" --draft=false
	```

## Roll back

### The release is not published yet

If the workflow or a smoke check fails, delete the draft and the tag. Then fix the problem on `main` and start again. Do this only while nobody can have used the tag.

```sh
gh release delete "v$VERSION" --yes
git push origin --delete "v$VERSION"
git tag --delete "v$VERSION"
```

If there is no draft yet, skip the first command.

### The release is public

Do not move the tag and do not replace a file, because the checksums of people who already downloaded it would no longer match.

1. Write at the top of the release notes what is wrong and who is affected. If it is a security problem, follow the [security policy](../SECURITY.md) first.

2. Stop offering the release as the newest one.

	- If an older release is good, run `gh release edit <older tag> --latest`.
	- If there is none, as with v1.0.0, run `gh release edit "v$VERSION" --prerelease`.

3. If the update Worker is live, use its [kill switch](../infra/update-worker/README.md#stop-a-release-with-the-kill-switch).

4. Revert or fix the change on `main`, and release a higher version, such as 1.0.1. The updater installs only a version that is newer than the installed one, so an older version does not reach people who already updated.

### A user goes back to an older version

Nobody has tested an older `agentd` with the data of a newer one. Restore a copy of the data from before the update, or keep the newer version and wait for the fix.

Tell people to make that copy before they update. It contains API keys, so they must keep it private.

1. Quit Skydocked from its tray menu. If `agentd` runs as a service, stop it.

	```sh
	systemctl --user stop agentd
	```

2. Make a fresh private snapshot for this update. If `~/.local/share/com.skydocked.Desktop` does not exist, use the old name `io.github.l0cky12.Orbit` in the commands here and in the restore. Record the printed path with the installed version. If either copy fails, leave the programs stopped and retry with a new snapshot. Use only a snapshot marked complete.

	```sh
	(
	  set -e
	  snapshot=$(mktemp -d "$HOME/skydocked-backup.XXXXXXXX")
	  cp -a "$HOME/.agentd" "$snapshot/agentd"
	  cp -a "$HOME/.local/share/com.skydocked.Desktop" "$snapshot/desktop"
	  touch "$snapshot/complete"
	  printf 'Backup saved in %s\n' "$snapshot"
	)
	```

To go back, stop both programs again and install the older package. On Arch Linux, use `sudo pacman -U <older file>`. Replace the example path below with the recorded snapshot for that version. The restore saves the current directories separately. If any step fails, keep both programs stopped and check the printed location before retrying.

```sh
(
  set -e
  snapshot="$HOME/skydocked-backup.EXAMPLE"
  test -f "$snapshot/complete"
  test -d "$snapshot/agentd"
  test -d "$snapshot/desktop"
  previous=$(mktemp -d "$HOME/skydocked-before-restore.XXXXXXXX")
  printf 'Saving current data in %s\n' "$previous"
  mv "$HOME/.agentd" "$previous/agentd"
  mv "$HOME/.local/share/com.skydocked.Desktop" "$previous/desktop"
  cp -a "$snapshot/agentd" "$HOME/.agentd"
  cp -a "$snapshot/desktop" "$HOME/.local/share/com.skydocked.Desktop"
)
```

## Common failures

### Build and publish

| Symptom | Cause | Fix |
|---|---|---|
| The tag started no workflow | The name of the tag does not start with `v`. | Before you publish, delete the tag and push the right one. |
| `makepkg` says that a file did not pass the validity check | `_nodever` and `sha256sums` in the `PKGBUILD` do not belong together, or the download is damaged. | Take the checksum from `SHASUMS256.txt` of that Node version on `nodejs.org`. Do not skip the check. |
| The Arch package has old code | `makepkg` builds the last commit and ignores other changes. | Commit, then run `makepkg -Csf`. |
| `does not contain /usr/bin/agentd` | The `.deb` comes from a plain `tauri build`, which packs only the app. | Use the `.deb` from `skydocked-linux`. |
| `Could not locate the bindings file` | `better-sqlite3` was built for another version of Node. | Use the Node version from `package.json`, and run `npm rebuild better-sqlite3`. |
| Daemon tests time out in different places | The computer is busy. | Run them again while nothing else runs. A test that fails alone is a real failure. |

The updater job can also report these problems.

| Symptom | Cause | Fix |
|---|---|---|
| `Signing was skipped` | The secret `TAURI_SIGNING_PRIVATE_KEY` is not set. | The owner sets it. Packages from this run cannot be updates. |
| `plugins.updater.pubkey … is not the public key of TAURI_SIGNING_PRIVATE_KEY` | The key in `src-tauri/tauri.conf.json` belongs to another key pair. | Commit the right public key, and release a new version if the tag is already public. |

### On a user's computer

These problems are in [Troubleshooting](troubleshooting.md):

- [Bots cannot run commands on Ubuntu](troubleshooting.md#bots-cannot-run-commands-on-ubuntu)
- [A command cannot use the network](troubleshooting.md#a-command-cannot-use-the-network)
- [Skydocked does not connect to agentd](troubleshooting.md#skydocked-does-not-connect-to-agentd), which includes a port that is in use and a second daemon
- [The window is blank or flickers](troubleshooting.md#the-window-is-blank-or-flickers)

If a new release causes a problem that is not there, add it to that page, and link it from the release notes.
