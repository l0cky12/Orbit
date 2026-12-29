# Use nightly builds

Skydocked Nightly is a second app for Windows 11 with the newest changes. It has a purple icon and its own chats, so your normal Skydocked stays as it is. You can run both at once.

## Install a nightly

1. Sign in to GitHub and open the [Skydocked Nightly page](https://github.com/l0cky12/Skydocked/issues?q=is%3Aissue+label%3Anightly).

2. Choose **Download the nightly** and run the file. Windows can warn you about an unknown publisher, because these builds are not signed. Choose **More info**, then **Run anyway**, only for a file from that page.

3. Open **Skydocked Nightly** from the Start menu. The first time, set up a provider under **Settings**.

The next nightly installs over this one and keeps the Nightly chats.

## Each morning

GitHub builds a nightly at about 3 AM US Central and comments on the page, which also sends you an email if you watch the repository.

- **There is a download.** Install it and follow **What to try**. If something is wrong, tell the thread that made that change what you clicked, what you expected, and what you got.
- **The build failed.** There is nothing to install. Keep the nightly you have. The page says what broke and which changes could have caused it.
- **There is no comment.** Nothing was merged, so there is nothing new.

To build one now, open **Actions > Nightly**, choose **Run workflow**, and wait for the comment.

## Go back to an older nightly

Choose a date under **Older good nightlies** on the page and install it over the newer one. The page keeps the last seven good ones, for up to 90 days each. An older nightly can fail to read chats that a newer one changed. If that happens, quit Nightly and delete the folder `.agentd-nightly` in your user folder. That deletes the Nightly chats and keys, and nothing of the normal Skydocked.

## Turn nightlies off

Open **Actions > Nightly**, open the **…** menu, and choose **Disable workflow**. To remove the app, uninstall **Skydocked Nightly** in the Windows settings.

## What Nightly leaves to Skydocked

- Links from the Bot template site open the normal Skydocked.
- The Quick Chat and Point & Chat shortcuts work only in the normal Skydocked.
- Nightly never updates itself, and the normal Skydocked is never offered a nightly.

## Write the steps for a change

The list under **What to try** comes from the pull requests. In each one, fill in **Try it** with what to click and what should happen.
