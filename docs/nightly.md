# Use nightly builds

## Choose a build

Use [Stable](https://github.com/l0cky12/Skydocked/releases/latest) for regular work once the first full release is published. Use Nightly to try changes early. On Linux both channels use your regular profile. If you switch back to Stable, the app waits for a newer full release.

| What you want to test | Build | Which chats it uses |
| --- | --- | --- |
| Daily changes on Windows 11 | [Windows Nightly](#install-a-nightly) | Separate Nightly chats |
| Latest tested changes on Linux x86_64 | [Linux Nightly](#test-on-linux) | Your regular chats |
| A specific branch on Arch Linux | [Package](#test-a-branch-on-arch-linux) | A fresh test profile |

## Test on Linux

Nightly builds after both checks pass on `main`. Linux and Windows share one version number. Back up your regular profile first. Choose **Download for Linux x86_64** on the [Nightly release](https://github.com/l0cky12/Skydocked/releases/tag/nightly), allow it to run as a program in your file manager and open it.

In **Settings → General → Updates**, choose **Nightly** and enable **Download updates automatically**. When you're ready to test, finish any active work and choose **Restart to update**. Reopen **Updates** for the changes and suggested tests. See [Linux Nightly](install.md#linux-appimage-updates) for backup and recovery details.

## Test a branch on Arch Linux

For changes that haven't reached `main`, open [Actions → Package](https://github.com/l0cky12/Skydocked/actions/workflows/release.yml), choose **Run workflow**, select the trusted branch and leave both release boxes unchecked. Once the run succeeds, [open the orbit-desktop artifact with the included script](install.md#try-a-build-without-installing-it). Keep the resume command it prints to return to that test profile.

## Record a test

Save the version or GitHub run link. Try one change with disposable data, then restart and check that your work is still there. If something breaks, include the steps, what you expected and what happened. Remove private details from screenshots.

## Windows Nightly

Skydocked Nightly is a second app for Windows 11 with the newest changes. It has a purple icon and its own chats, so your normal Skydocked stays as it is. You can run both at once.

## Install a nightly

1. Open the [download page](https://www.skydocked.com/download) and find **Skydocked Nightly**. You can also sign in to GitHub and open the [Skydocked Nightly page](https://github.com/l0cky12/Skydocked/issues?q=is%3Aissue+label%3Anightly), which lists what changed.

2. Download the nightly and run the file. Windows can warn you about an unknown publisher, because these builds are not signed. Choose **More info**, then **Run anyway**, only for a file from one of those pages.

3. Open **Skydocked Nightly** from the Start menu. The first time, set up a provider under **Settings**.

The next nightly installs over this one and keeps the Nightly chats.

## Each morning on Windows

GitHub posts results on the nightly issue after each build. Subscribe to the issue for notifications. A daily check at 3:17 AM US Central catches missed builds.

- **There is a download.** Install it and follow **What to try**. If something is wrong, tell the thread that made that change what you clicked, what you expected, and what you got.
- **The build failed.** There is nothing to install. Keep the nightly you have. The page says what broke and which changes could have caused it.
- **The website upload failed.** The checked installer is still available on GitHub. Use the link in the comment. The website may still list an older build.
- **There is no comment.** An unchanged build with a successful website upload needs no work.

To check for an unpublished build, open **Actions → Package → Run workflow** on `main` and select only **Nightly**. See [release automation](install.md#publish-stable-and-nightly) to promote a tested build.

## Go back to an older nightly

Choose a date under **Older good nightlies** on the page and install it over the newer one. The page keeps the last seven good ones, for up to 90 days each. An older nightly can fail to read chats that a newer one changed. If that happens, quit Nightly and delete the folder `.agentd-nightly` in your user folder. That deletes the Nightly chats and keys, and nothing of the normal Skydocked.

## Put nightlies on the website

Each good nightly of `main` goes to the `nightly` release of the public [website repository](https://github.com/l0cky12/Skydocked-site/releases/tag/nightly), and the download page offers it a few minutes later. Anyone can download it there. That release keeps the newest installer and the one before it.

The upload needs a token. Without one, the nightly still builds and the **website** job fails with **Not on the website**. The report shows the GitHub download and website status separately.

1. Create a [fine-grained token](https://github.com/settings/personal-access-tokens/new). Give it access to only `Skydocked-site`, with the repository permission **Contents: Read and write**. The token can also change the website's code, so do not use it anywhere else.

2. Run `gh secret set SITE_RELEASE_TOKEN --repo l0cky12/Skydocked` and paste the token.

3. When the token expires, the **website** job fails. Make a new one and repeat step 2. The next scheduled run on unchanged `main` retries the retained GitHub installer with its original version. A successful upload records a `website-<version>` artifact so later runs skip it. If the installer has expired or `main` has changed, the workflow builds a new one.

To take the nightly off the website, run `gh release delete nightly --repo l0cky12/Skydocked-site`.

## Turn nightlies off

Set the repository variable `SKYDOCKED_PREVIEW_ENABLED` to `false` to pause Nightly builds and Stable drafts. To remove the app, uninstall **Skydocked Nightly** in the Windows settings.

## What Nightly leaves to Skydocked

- Links from the Bot template site open the normal Skydocked.
- The Quick Chat and Point & Chat shortcuts work only in the normal Skydocked.
- Each Windows app downloads updates for its own channel. Choose **Restart to update** when ready. Older builds without a verification key need a one-time manual installation.

## Write the steps for a change

The list under **What to try** comes from the pull requests. In each one, fill in **Try it** with what to click and what should happen.
