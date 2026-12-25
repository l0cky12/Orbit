# Orbit for iPhone

This app is a remote control for the Orbit that runs on your computer. You can chat, approve or stop what Orbit does, create, edit and start routines, look through its memory, read, search, and edit its skills, open the files it wrote, and back up your chats. The work still happens on your computer.

You do not need a Mac or a paid Apple Developer account.

## Before you start: let the phone reach your computer

Orbit accepts connections only from the computer it runs on. A small program in this folder, the **relay**, passes requests from your phone on to it over [Tailscale](https://tailscale.com). `tailscale serve` alone does not work, because Orbit refuses requests that carry another computer's name.

1. Install Tailscale on the computer and on the iPhone, and sign in to the same account on both.
2. Start Orbit on the computer.
3. In a copy of this repository on the computer, start the relay. It needs Node.js 20 or later, and nothing else:

	```sh
	node apps/mobile/relay/orbit-relay.mjs
	```

	It prints the address to type in the app, for example `100.101.102.103:7718`. Leave it running. If Orbit runs in WSL, install Tailscale inside WSL too, because the relay needs a Tailscale address of its own.
4. Show the token, which works like a password for your Orbit:

	```sh
	cat ~/.agentd/token
	```

	Get it onto the phone in a private way, for example through your password manager or [Taildrop](https://tailscale.com/kb/1106/taildrop). Anyone who has the token and can reach the relay controls your Orbit.

To start the relay each time you sign in on Linux, save this as `~/.config/systemd/user/orbit-relay.service`. Change `/usr/bin/node` to the path that `command -v node` prints, and the other path to your copy of the repository. Then run `systemctl --user enable --now orbit-relay`.

```ini
[Unit]
Description=Orbit relay for the iPhone app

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
4. Type the relay address, paste the token, and tap **Connect**.

## 2. Install the real app without a Mac

GitHub builds the app on its own Macs. You download `Orbit.ipa` and install it with a sideloading tool, which signs it with your free Apple Account.

### Download Orbit.ipa

1. Sign in to GitHub and open the [iOS workflow](https://github.com/l0cky12/grok-bot-clone/actions/workflows/ios-sideload.yml).
2. Open the newest run with a green check mark. To make a new build, choose **Run workflow**. That button appears after this workflow is on the `main` branch. Before that, each push to the pull request makes a build.
3. Under **Artifacts**, download `Orbit.ipa`. GitHub deletes it after 30 days.

### Install it

| Tool | First install from | How to install Orbit |
|---|---|---|
| [SideStore](https://docs.sidestore.io/docs/installation/prerequisites) | Linux, Windows, or macOS | Set up SideStore with its guide. Save `Orbit.ipa` in the Files app. In SideStore, open **My Apps**, tap **+**, and choose the file. |
| [AltStore](https://faq.altstore.io) | Windows or macOS | Set up AltServer and AltStore. Save `Orbit.ipa` in the Files app. In AltStore, open **My Apps**, tap **+**, and choose the file. |
| [Sideloadly](https://sideloadly.io) | Windows or macOS | Connect the iPhone with a cable, drag `Orbit.ipa` into the window, enter your Apple Account, and choose **Start**. |

If the iPhone does not open the app the first time:

- Turn on **Settings > Privacy & Security > Developer Mode**, and restart.
- Trust your Apple Account in **Settings > General > VPN & Device Management**.

### What a free Apple Account limits

- The app stops opening after 7 days unless the tool refreshes it. AltStore and SideStore can do that for you. With Sideloadly, install it again. Your connection stays saved.
- You can have three sideloaded apps at once, and the store app counts as one.
- SideStore uses its own VPN to install and refresh, and an iPhone runs one VPN at a time. Switch from Tailscale to that VPN to refresh, then switch back to use Orbit.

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

## If it does not connect

| The app says | What to do |
|---|---|
| Cannot reach Orbit | Check that Tailscale is on in both places, and that the relay is running. |
| Orbit is not running on the computer | The relay works, but Orbit does not. Start Orbit. |
| The token does not match | Check that Tailscale is on, then copy the token again. It is one line of 64 characters. |
| This address does not go through the Orbit relay | Use the address that the relay prints, with port 7718. Port 7717 is Orbit itself. |
| This address would send your token unencrypted | Use the Tailscale address, not a home network address such as `192.168.1.20`. |

## Good to know

- Replies appear one message at a time, not word by word, because that is how `agentd` publishes them.
- The app does not send notifications. It catches up when you open it.
- If your Orbit is too old to save a memory from the app, the app offers to do it in a chat instead.
- Skills need an Orbit that has them. If yours is too old, the **Skills** tab asks you to update Orbit on your computer.
- If a skill changes on the computer while you edit it on the phone, the last save wins.
- A Page that a Bot wrote opens from its card in the chat. Its menu has the earlier versions, the export, and a link for the other devices on your tailnet.
- **Settings > Library** shows the files in the workspace of your Orbit. It needs an Orbit that has the Library. If yours is too old, the screen asks you to update Orbit on your computer.
- Orbit lists only the 50 latest chats, so a backup has at most those. The backup does not include imported copies.
- The microphone button in a chat uses the speech recognition of iOS, on the iPhone when it can. It needs the real app, because Expo Go does not include speech recognition, so Expo Go shows no microphone button.
- The address and token are in the iPhone keychain, on this device only. **Settings > Disconnect** deletes them.

## Backup and import

**Settings > Backup and import** opens the iOS share sheet for each file, so you choose where it goes.

- **Back up all chats** writes one JSON file in the format of the desktop app (`orbit-workspace`, version 1). The desktop app can import it.
- **Export one chat as a web page** writes one HTML file that loads nothing from the network and runs no scripts. Orbit cannot import it.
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
- Before each request over plain `http://`, the app asks the other side to prove that it knows the token, and sends nothing if it cannot. This protects the token on a Wi-Fi network that claims the address of your computer while Tailscale is off.
- Tailscale encrypts the connection, so the app allows plain `http://` for Tailscale addresses, names without a dot, and the phone itself. Everything else must use `https://`. The rules are in `src/api/address.ts`, and in `NSAppTransportSecurity` in `app.json`. Since iOS 17, an IP address needs its own entry there, which is why the Tailscale range `100.64.0.0/10` is listed.
- A program of another user on the same computer could pretend to be Orbit while Orbit is not running, and receive the token. `SECURITY.md` describes this open problem. The relay does not change it.

## Work on the app

```sh
npm run typecheck
npm test                 # API client, state, relay, Library, and backup
npm run test:live        # the same code against a real daemon; run `npm ci && npm run build` in the root first
npm run export:ios       # the JavaScript bundle for iOS
```

`e2e/smoke.yaml` drives the app in the iOS Simulator. The **iOS** workflow runs it and keeps the screenshots.
