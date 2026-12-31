# Run Skydocked on Windows 11

## Open the desktop preview

Open the release folder and double-click **orbit.exe**. Keep **node.exe** and the **agentd** folder beside it. Skydocked starts its own local daemon. You can close the provider setup prompt and open **Library** without a model account. To chat, add a provider under **Settings**.

Closing the window normally puts Skydocked in the notification area. Right-click its icon and choose **Quit Skydocked** to stop the app and the daemon it started. With **Show in system tray** off, closing the window quits.

## Computer Use

Experimental desktop control requires a registered 64-bit Python 3.11 through 3.14 installation from python.org. Install Pillow with `python -m pip install Pillow` in that interpreter. Skydocked checks your user installations before system installations and prefers the newest supported version in each group.

To open a page, say so in your own words in a local Bot's main chat, such as “open x.com”. Skydocked opens it in a new tab of your default browser at once. This needs no model, screenshot or approval. Name Helium, Chrome, Edge or Firefox to use another installed browser. If Skydocked does not recognize the wording, the Bot can open the page itself.

To have work done in the page, add the task, such as “open x.com and click Following”. Skydocked opens a new tab as soon as you send the message and lets the model click and type in that tab until the task ends. There is no confirmation. The model receives pictures of that browser window only. Your other tabs and windows stay as they are. Press **Esc** or **Stop** on the pill to end it.

This works with a subscription, such as Claude Code when you are signed in. It needs no API key. While you have not picked a model yourself, a signed-in subscription comes before an API key of the same company that was only in the environment.

Notepad, Calculator and Paint work the same way. With several windows open, Skydocked uses the one you used last. A task for another app, such as “Open Spotify”, uses the whole desktop instead. The model then sees all monitors and up to 20 window titles, also without a confirmation. For a GUI-only request, open the app first. If Skydocked cannot identify the new tab, it stops. The optional leading `$cua-driver` shows that this build has no driver adapter and offers the native controller separately. See [the verification limits](computer-use/README.md#send-a-task-in-windows-chat).

For per-input review of the whole desktop, type a task and use **Settings → Computer Use → Open Computer Use** with the draft in place. A colored border, a pointer and a pill show while Skydocked works. Moving your mouse does not interrupt it. After you click or type, it waits until you are quiet for a second and looks again. **Esc** on your keyboard ends every session, also when another app is in front. The app in front receives that Esc too. Ctrl+Alt+Escape works as well.

[Watch the Win32 test under Wine](computer-use/desktop/windows.mp4). The test used Windows Python, Notepad and WordPad on Linux. Native Windows 11, the installer and modern Windows app frameworks still need validation. See [controls and limitations](computer-use/README.md#work-across-apps).

## Build from source

Use x64 Windows 11 with WebView2, the Visual Studio C++ desktop workload and Windows SDK, Rust 1.98 or newer with the MSVC target, Go 1.27.4 and Node 24 with npm. Run these commands in PowerShell in the repository root as a regular user.

```powershell
npm.cmd ci
npm.cmd --prefix app ci
npm.cmd --prefix app run tauri -- build --no-sign --bundles nsis -- --locked
```

The build embeds the interface, compiles the daemon and Go helpers, and installs production dependencies from the lockfile. Tauri puts the app under `src-tauri\target\release` and the unsigned per-user installer under `release\bundle\nsis`. If you set `CARGO_TARGET_DIR`, look under that directory instead.

To rebuild just the Tailscale helper, run `npm.cmd run build:tailnet:windows`.

To check the Windows build on GitHub, open **Actions**, choose **Windows**, and select **Run workflow**. Pull requests do not start it. It runs the tests on Windows, and its `orbit-windows` artifact holds the installer. For a quick build, select **Build and check only the installer**. It skips the other tests, so run them before you share the installer.

For development, run `npm.cmd --prefix app run tauri -- dev --no-watch -- --locked`. It builds and loads the local interface. Quit and restart to pick up edits.

## Check the connection

The tray menu should say **agentd: connected**. To check a real read, save a short text file in `%USERPROFILE%\.agentd\workspace` and open it in **Library**. The daemon serves the local API at the loopback address in `%USERPROFILE%\.agentd\endpoint.json`. Keep the adjacent token private.

If Bots cannot run commands, look for `run_command is off` in the [log](troubleshooting.md#read-the-log), or in `%APPDATA%\io.github.l0cky12.Orbit\agentd.log`. The same line gives the reason.

If the daemon cannot start, quit Skydocked and check that `agentd\dist` contains `main.js`, `orbit-storage.exe` and `orbit-tailnet.exe`. Check `%APPDATA%\io.github.l0cky12.Orbit\agentd.log` for the first startup error. Rebuild the whole folder if a file is missing or SQLite reports a Node version mismatch. Use the same Windows account that created the data.

## Keep the launch fast

Windows checks each file that a program opens for viruses, one after another. The build therefore puts agentd in a few files that are already compiled, with `scripts/bundle-agentd.mjs`. After a build, `node --test src-tauri/tests/agentd-bundle.test.mjs` checks that agentd still starts from those files.

To measure whole launches, unpack two Skydocked Nightly builds into folders of their own. Then run `node scripts/bench-launch.mjs --app before=<folder> --app after=<folder> --profile large --runs 20 --out launches.jsonl`. It uses synthetic chats in its own folder, and does not touch your Bots. The comments in the script explain the other options.

## Voice conversations

1. Open **Settings > Voice > Models** and choose **Moonshine Tiny** for local English recognition. The app uses it automatically when it is already installed and no recognition model was chosen.
2. Under **Microphone**, move your preferred device to the top and choose **Test**. The recording plays locally and is discarded. If audio is missing, check **Windows Settings > Privacy & security > Microphone > Let desktop apps access your microphone**.
3. In **Read aloud**, download a voice pack. In the Bot’s side panel, choose **Voice** and preview a speaker.
4. Choose **Start voice chat** beside the composer. A chat provider must be configured. For a fully local call, choose an installed Ollama chat model and enable **Offline calls only**.

During a call, Skydocked removes what your speakers play from the microphone. It uses the default output device. If you play the reply on another device, use headphones.

Windows x64 uses WASAPI capture and the downloaded sherpa-onnx runtime. Custom whisper-cli executables remain Linux-only.

## Windows limits

- **Add bot** links from the template site open Skydocked only after you run the installer. The release folder does not register them.
- The Vault key is protected by Windows for the current account. Provider keys follow the existing [provider storage policy](../README.md#common-questions). The provider file is access-controlled and unencrypted.
- Bots run commands in a sandbox that is part of Windows. It needs no setup. Commands can use `cmd.exe`, PowerShell, Git and Node, but not Git Bash. A program that is installed only for your account, or that keeps other apps out of its folder, does not work. [Security](../SECURITY.md#the-command-sandbox) says what a command can read.
- Browser automation needs a compatible Chromium installation.
- Linux speech tools and signed AppImage updates are unavailable. This build does not configure a Windows update service.
