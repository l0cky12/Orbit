# Skydocked for iPhone and Android

Connect to Skydocked Cloud or to Skydocked on your computer. You can chat, approve or stop work, manage routines and memory, edit skills, open files, and back up chats.

You do not need a Mac or a paid Apple Developer account. On Android, build the app yourself with the steps in [Build for Android](#4-build-for-android).

The first screen lists your Bots and rooms. Tap a Bot to continue its chat, or **New** to make a Bot or a room. When the phone connects straight to a computer, **New** starts a chat instead of a Bot. The bar at the bottom has **Settings**, **Chat** and **More**. Chat brings you back to the list, and its number counts the Bots and rooms that need you. More has Routines, Memory and Skills. Settings has seven pages: General, Providers, Voice, Account, Usage, Permissions and Vault. Chats that do not belong to a Bot are in Settings, under Other chats.

## Sign in to Skydocked Cloud

Skydocked Cloud keeps your chats, Bots, memory and scheduled work running on its own box, so you can pick them up on the iPhone, the laptop or the desktop while your other devices are off. You need a Skydocked Cloud account with a plan. You choose the plan in Skydocked on your computer, under Settings, then Account. You can skip the relay setup below.

1. On the connection screen, choose Skydocked Cloud. If the phone already uses a relay, open Settings, then Account, and tap Disconnect first.
2. Enter your email and password. Tap Sign in.
3. In the list of Bots, tap a Bot to continue its desktop conversation. Tap More for Routines, Memory and Skills. When you create a routine, pick the bot that should run it.

The first sign-in may start a new box, which can take a few minutes. The app then says that your box is starting. Wait a little and tap Sign in again. If your plan is missing or full, the app says where to fix it, and nothing you typed is lost.

**The address of Skydocked Cloud.** A regular build already knows it, so the screen asks for an email and a password only. The build gets the address from the environment variable `EXPO_PUBLIC_SKYDOCKED_CLOUD_URL`, which must be an `https://` address without a path. Set it when you build, for example `EXPO_PUBLIC_SKYDOCKED_CLOUD_URL=https://cloud.example.com eas build`, or in `apps/mobile/.env.local` for a local `expo start`. The address is not part of this repository. When the variable is missing or not usable, the screen shows a Skydocked Cloud address field, which is meant for test and operator builds. It accepts an `https://` address, and `http://127.0.0.1:<port>` for a Home on the same machine.

The app saves the address, account details, and a device token in the iPhone keychain. It never saves your password. The app never shows the text that Skydocked Cloud sends with an error, only its own words for the problem. Each Skydocked Cloud address and account has its own unsent messages, drafts, model choice, and imported copies.

### Drafts and messages that did not send

What you type in a chat or a room is kept in the iPhone keychain, a moment after you stop typing, for that account only. A line under the message box says "Saving draft", "Draft kept on this iPhone", or "Not saved yet" when the phone cannot write, for example while it is locked. Closing the chat, closing the app and restarting the phone keep the draft. A draft goes to Skydocked only when you tap Send.

When a message cannot reach Skydocked, it stays in the chat as "Not sent". Send again uses the same id, so a message that did arrive is dropped by Skydocked instead of sent twice. Edit moves the text back to the message box. Before the changed text goes out, the app looks in the chat for the earlier version. If it is already there, the app does not send the change and tells you, so you decide. If the app cannot look, it waits and keeps your text.

If Skydocked Cloud ends your session, the app signs you out and keeps the drafts and unsent messages of that account. Sign in again with the same account to get them back. Sign out in Settings > Account is different: it deletes the session, the drafts and the unsent messages from this iPhone, after telling you how many there are. Your chats stay in Skydocked Cloud. Imported copies stay on this phone for the same account. If Skydocked Cloud cannot confirm that it ended the session, the app warns you that the session may still be valid on the server.

## Connect to your computer with the relay

Skydocked accepts connections only from the computer it runs on. A small program in this folder, the **relay**, passes requests from your phone on to it over [Tailscale](https://tailscale.com). `tailscale serve` alone does not work, because Skydocked refuses requests that carry another computer's name.

1. Install Tailscale on the computer and on the iPhone, and sign in to the same account on both.
2. Start Skydocked on the computer.
3. In a copy of this repository on the computer, start the relay. It needs Node.js 20 or later, and nothing else:

	```sh
	node apps/mobile/relay/orbit-relay.mjs
	```

	It prints the address to type in the app, for example `100.101.102.103:7718`. Leave it running. If Skydocked runs in WSL, install Tailscale inside WSL too, because the relay needs a Tailscale address of its own.
4. Show the token, which works like a password for your Skydocked:

	```sh
	cat ~/.agentd/token
	```

	Get it onto the phone in a private way, for example through your password manager or [Taildrop](https://tailscale.com/kb/1106/taildrop). Anyone who has the token and can reach the relay controls your Skydocked.

To start the relay each time you sign in on Linux, save this as `~/.config/systemd/user/orbit-relay.service`. Change `/usr/bin/node` to the path that `command -v node` prints, and the other path to your copy of the repository. Then run `systemctl --user enable --now orbit-relay`.

```ini
[Unit]
Description=Skydocked relay for the iPhone app

[Service]
ExecStart=/usr/bin/node %h/grok-bot-clone/apps/mobile/relay/orbit-relay.mjs
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
```

## 1. Try it now with Expo Go

This is the fastest way to see the app. It runs only while your computer serves it.

1. Install **Expo Go** from the App Store.
2. On the computer, run these commands:

	```sh
	cd apps/mobile
	npm install
	npx expo start
	```

3. Scan the QR code with the iPhone camera. The phone and the computer must be on the same Wi-Fi. If they are not, run `REACT_NATIVE_PACKAGER_HOSTNAME=<Tailscale address of the computer> npx expo start`.
4. Choose Skydocked Cloud and sign in, or keep Relay selected and enter your relay address and token. For the relay, tap Connect.

## 2. Install the real app without a Mac

GitHub builds the app on its own Macs. You download `Skydocked.ipa` and install it with a sideloading tool, which signs it with your free Apple Account.

### Download Skydocked.ipa

1. Sign in to GitHub and open the [iOS workflow](https://github.com/l0cky12/grok-bot-clone/actions/workflows/ios-sideload.yml).
2. Open the newest run with a green check mark. To make a new build, choose **Run workflow**. That button appears after this workflow is on the `main` branch. Before that, each push to the pull request makes a build.
3. Under **Artifacts**, download `Skydocked.ipa`. GitHub deletes it after 30 days.

### Install it

| Tool | First install from | How to install Skydocked |
|---|---|---|
| [SideStore](https://docs.sidestore.io/docs/installation/prerequisites) | Linux, Windows, or macOS | Set up SideStore with its guide. Save `Skydocked.ipa` in the Files app. In SideStore, open **My Apps**, tap **+**, and choose the file. |
| [AltStore](https://faq.altstore.io) | Windows or macOS | Set up AltServer and AltStore. Save `Skydocked.ipa` in the Files app. In AltStore, open **My Apps**, tap **+**, and choose the file. |
| [Sideloadly](https://sideloadly.io) | Windows or macOS | Connect the iPhone with a cable, drag `Skydocked.ipa` into the window, enter your Apple Account, and choose **Start**. |

If the iPhone does not open the app the first time:

- Turn on **Settings > Privacy & Security > Developer Mode**, and restart.
- Trust your Apple Account in **Settings > General > VPN & Device Management**.

### What a free Apple Account limits

- The app stops opening after 7 days unless the tool refreshes it. AltStore and SideStore can do that for you. With Sideloadly, install it again. Your connection stays saved.
- You can have three sideloaded apps at once, and the store app counts as one.
- SideStore uses its own VPN to install and refresh, and an iPhone runs one VPN at a time. Switch from Tailscale to that VPN to refresh, then switch back to use Skydocked.

## 3. Optional: TestFlight

This needs the paid Apple Developer Program and a free [Expo](https://expo.dev) account. It does not need a Mac. TestFlight builds last 90 days.

```sh
cd apps/mobile
npx eas-cli@latest login
npx eas-cli@latest init
npx eas-cli@latest build --platform ios --profile production
npx eas-cli@latest submit --platform ios --latest
```

`init` adds a project id to `app.json`. Increase `buildNumber` in `app.json` before each upload. `eas.json` has two more profiles: `preview` installs straight on registered iPhones, and `development` makes a debug build for the simulator.

## 4. Build for Android

You need JDK 17 and the Android SDK, with `JAVA_HOME` and `ANDROID_HOME` set. Use a phone with USB debugging on, or an emulator.

```sh
cd apps/mobile
npm ci
npx expo prebuild --platform android --no-install
cd android && ./gradlew assembleRelease
adb install -r app/build/outputs/apk/release/app-release.apk
```

The APK is signed with a debug key, so it is for your own devices and not for a store. Notifications have not been tested on Android.

Voice calls need Android 13 or later, with speech recognition and a voice for your language on the phone. Before the first call, Android may ask to download speech recognition for your language. Start the call again when the download is done.

What you say in a call, and the reply, stay out of the chat on the phone. The Bot still remembers them. An approval or a message that could not be sent does show in the chat. The desktop app shows the words of a phone call in the chat.

A call that says **No sound from your microphone** gets silence from the phone. Check that no switch or other app blocks the microphone. An emulator gives silence until it gets the microphone of the computer.

## If it does not connect

| The app says | What to do |
|---|---|
| Cannot reach Skydocked Cloud | Check your internet connection, and the HTTPS address if your build asks for one. The app refuses redirects. |
| Your Skydocked Cloud box is starting | A new box can take a few minutes. Wait, then tap Sign in again. |
| No plan, or no room for another box | Choose a plan or delete a box in Skydocked on your computer, under Settings, then Account. |
| Cannot reach Skydocked | Check that Tailscale is on in both places, and that the relay is running. |
| Skydocked is not running on the computer | The relay works, but Skydocked does not. Start Skydocked. |
| The token does not match | Check that Tailscale is on, then copy the token again. It is one line of 64 characters. |
| This address does not go through the Skydocked relay | Use the address that the relay prints, with port 7718. Port 7717 is Skydocked itself. |
| This address would send your token unencrypted | Use the Tailscale address, not a home network address such as `192.168.1.20`. |

## Good to know

- Replies appear one message at a time, not word by word, because that is how `agentd` publishes them.
- If your Skydocked is too old to save a memory from the app, the app offers to do it in a chat instead.
- Skills need a Skydocked that has them. If yours is too old, the **Skills** screen asks you to update Skydocked on your computer.
- If a skill changes on the computer while you edit it on the phone, the last save wins.
- A Page that a Bot wrote opens from its card in the chat. Its menu has the earlier versions, the export, and a link for the other devices on your tailnet.
- **Settings > General > Library** shows the files in the workspace of your Skydocked. It needs a Skydocked that has the Library. If yours is too old, the screen asks you to update Skydocked on your computer.
- **Settings > Vault** manages the keys, logins, addresses and cards on your computer. The phone keeps none of them, and a saved secret never comes back to it. With Skydocked Cloud, the Vault has its own passphrase, which you choose the first time. The app asks for it again after 15 minutes, and when you start the app. Nobody can recover that passphrase for you.
- Skydocked lists only the 50 latest chats, so a backup has at most those. The backup does not include imported copies.
- The microphone button in a chat uses the speech recognition of iOS, on the iPhone when it can. It needs the real app, because Expo Go does not include speech recognition, so Expo Go shows no microphone button.
- To add a Bot, sign in to a Skydocked Home, tap **+**, then **New Bot**. Give it a name and a color, and say what it does. The Bot is in all your apps that use the same Home, and its chat opens when it is made. With a computer instead of a Home, add Bots in the desktop app.
- Group rooms and background workers need a Skydocked that has them. Rooms are in the list with your Bots. Tap **+**, then **New room**, once Skydocked knows two Bots. A room shows what each Bot says, and asks you before a Bot changes a file. A pill above the message field shows each background worker that runs, or ended in the last 5 minutes. Tap it to see its result, to approve a call, or to stop it. If your Skydocked is too old, the rooms and the pills stay hidden.
- For the relay, the address and token are in the iPhone keychain, on this device only. **Settings > Account > Disconnect** deletes them.

## Notifications

Turn them on in **Settings > General > Notifications**. You then hear when a Bot replies, when a routine finishes or fails, and when a card needs your approval. A routine that has nothing to report stays silent. When quiet hours end, you get one message about everything they held back. The same screen has quiet hours, a switch for each Bot, and a test.

Skydocked on your computer picks the first way that works for your phone:

| Way | Needs | Arrives |
|---|---|---|
| Apple push | The paid Apple Developer Program | At once |
| [ntfy](https://ntfy.sh), a free app from the App Store | Nothing. It works with a sideloaded Skydocked. | At once |
| Background refresh | Nothing | When iOS lets the app run, which can take hours. While the app is open, within 15 seconds. |

With a free Apple Account, set up ntfy: tap **Set up ntfy**, copy the topic, and subscribe to it in the ntfy app. Whoever knows the topic can read what is sent there, so Skydocked makes a long random one. To use your own ntfy server, type its `https://` address first. The server needs [`upstream-base-url`](https://docs.ntfy.sh/config/#ios-instant-notifications), otherwise iOS delivers late.

A notification says only that something happened, for example "A Bot needs your approval". **Show what the message says** adds the name of the chat and the text. The text then passes through Apple or the ntfy server.

For background refresh, the app keeps a second copy of the address and token in the keychain, which it can read while the phone is locked, after the first unlock. **Turn off** and **Disconnect** delete it. If the computer does not answer while you disconnect, it goes on sending to ntfy, so unsubscribe from the topic there too.

### Apple push

1. In your Apple Developer account, create a key for the Apple Push Notifications service, and download the `.p8` file.
2. On the computer that runs Skydocked, save the file as `~/.agentd/AuthKey.p8`, and save this as `~/.agentd/apns.json` with your own values:

	```json
	{ "keyFile": "AuthKey.p8", "keyId": "ABCDE12345", "teamId": "ABCDE12345" }
	```

3. Run `chmod 600 ~/.agentd/AuthKey.p8 ~/.agentd/apns.json`, and restart Skydocked.
4. Build the app with `SKYDOCKED_APNS=1`. The `preview` and `production` profiles in `eas.json` set it. Without it, the build has no push entitlement, because a free Apple Account cannot sign one.

Never add these two files to the repository.

## Links, Siri and the share sheet

| Link | Opens |
|---|---|
| `orbit://bot/<id>` | The newest chat of a Bot or a routine |
| `orbit://chat/<id>` | One chat |
| `orbit://card/<id>` | The chat with that approval card. The id is the id of the chat, a dot, and the id of the call. |

A link only opens something. It never sends or approves anything. An unknown link opens the app and does nothing else.

The Shortcuts app has two actions, and Siri knows them too:

- **Ask Skydocked** starts a new chat with your question.
- **Send to Bot** sends text, a link, or an image to a Bot.

To share from Safari or another app, make a shortcut once:

1. In Shortcuts, tap **+**, and add **Send to Bot**. Choose the Bot.
2. Open the details of the shortcut, and turn on **Show in Share Sheet**.
3. Tap **Message**, and choose **Shortcut Input**. For pictures, make a second shortcut, and choose **Shortcut Input** as the **Image**.

The shortcut then appears in the share sheet of every app. Skydocked has no share extension of its own. An extension can pass data to its app only through an App Group, and `Skydocked.ipa` has no signature, so it carries no App Group. The sideloading tool then signs the app under another identifier.

The Swift code for the two actions is in `native/ios/Intents`, because `ios/` is generated. `plugins/with-device-hooks.js` copies it into the app. `e2e/links.yaml` tries the links in the iOS Simulator.

## Backup and import

**Settings > General > Backup and import** opens the iOS share sheet for each file, so you choose where it goes.

- **Back up all chats** writes one JSON file in the format of the desktop app (`skydocked-workspace`, version 1). The desktop app can import it.
- **Export one chat as a web page** writes one HTML file that loads nothing from the network and runs no scripts. Skydocked cannot import it.
- **Choose file** opens a JSON file of up to 50 MB from this app or the desktop app. It shows each conversation before it saves anything. The imported conversations are read-only copies on this phone. The app never sends them to your computer, and deleting the app deletes them.

The desktop format stores what the desktop app draws, not the events that `agentd` saves. The app turns the events into those items in `src/backup/events.ts`, with the same result as the desktop app. A test compares the two:

| Events | Item in the file |
|---|---|
| The chat | A conversation whose Bot has the id and title of the chat |
| `turn_started`, `assistant_message` | `text`. A quote at the start of your message becomes `replyTo` |
| `tool_call` and its result | `tool`, with the start of the output as its step |
| `tool_call` that needs approval, `waiting_approval`, `approval_decided` | `approval`, and a `tool` after it if you allowed the call |
| `turn_ended` that failed or stopped | `note` |
| A gap of more than 30 minutes | `time` |

The desktop app also has items that no chat on the phone makes, such as questions, drafts, and images. The app keeps them when it imports a file, and shows them as text.

## Network security

- The relay listens on the Tailscale address only, and refuses to use any other network. It passes on `/v1/` requests that carry a token, and nothing else, except the one Page behind a share link that you made.
- Before each relay request over plain `http://`, the app asks the other side to prove that it knows the token, and sends nothing if it cannot. This protects the token on a Wi-Fi network that claims the address of your computer while Tailscale is off.
- Home sign-in requires HTTPS. Tests can also use `http://127.0.0.1:<port>` on the same device.
- Tailscale encrypts the connection, so the relay allows plain `http://` for Tailscale addresses, names without a dot, and the phone itself. Everything else must use `https://`. The rules are in `src/api/address.ts`, and in `NSAppTransportSecurity` in `app.json`. Since iOS 17, an IP address needs its own entry there, which is why the Tailscale range `100.64.0.0/10` is listed.
- A program of another user on the same computer could pretend to be Skydocked while Skydocked is not running, and receive the token. `SECURITY.md` describes this open problem. The relay does not change it.

## Work on the app

```sh
npm run typecheck
npm test                 # API client, state, relay, Library, and backup
npm run test:live        # the same code against a real daemon; run `npm ci && npm run build` in the root first
npm run export:ios       # the JavaScript bundle for iOS
```

`e2e/smoke.yaml` drives the app in the iOS Simulator, and `e2e/rooms.yaml` then drives a room and a background worker with two Bots that `e2e/run.sh` creates. The **iOS** workflow runs them and keeps the screenshots.
