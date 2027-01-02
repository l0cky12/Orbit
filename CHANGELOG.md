# Changelog

This file lists the changes that matter to people who use Skydocked.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.0.0] - Unreleased

This is a draft. There is no v1.0.0 tag and no release yet. The sections from **Added** to **Security** describe what is on `main`. **In progress** describes what is not.

### Added

#### Desktop app

- A managed Skydocked Home can create computers on Proxmox VE, TrueNAS, vCenter, Hyper-V, VirtualBox and Docker in your own network, also while your desktop is off. A computer there runs `agentctl home network run` and decides which hosts Home may reach
- **Set up browser** downloads Google Chrome for the Bots on Linux and keeps it up to date, so web pages work without a browser of your own
- A log that says which step of a request, call, meeting, reminder or routine failed and why. It stays on this computer, survives a restart, takes up to 25 MB for 30 days, and leaves out messages, names, links and files. **Debug mode** in **Settings > General** keeps more details
- **Report a problem**, which sends your description, facts about the computer and the recent log to the Skydocked team in private. You need no GitHub account, you can read everything first, and **My reports** shows how far each report is
- Skydocked as a native Linux app, with several Bots, a details pane, search, and dark and light themes ([#11], [#13])
- Nine accent colors as swatches in the settings, and a **Compact** chat density next to the usual **Cozy** one
- Hands-free Computer Use keeps working while you move your mouse, waits while you click or type, and ends by itself when the task is done
- Computer Use on Hyprland and Sway, with hands-free sessions and switching between apps. **Esc** stops it without a line in your configuration
- Computer Use on GNOME, KDE Plasma, Cinnamon, COSMIC, Pantheon, niri, labwc, Wayfire and other Wayland desktops. There, touching the mouse or keyboard ends a hands-free session
- On Windows, ask for a desktop task in a local chat and Computer Use starts in your default browser without a confirmation. **Esc** stops it from any app
- **Esc** stops Computer Use from any app on X11, Hyprland, Sway and Windows, also while it starts. With a `hyprland.conf` configuration it is **Ctrl+Alt+Esc**. The Skydocked window stays open meanwhile, and the chat shows each step and the window or browser tab it happens in
- Bots share useful facts with each other by clear rules, and ask first about your health, money and legal matters. **Settings > Memory** shows which Bot saved each fact and opens the message it came from. A newer fact replaces the older one, and **Undo** in the chat brings it back
- **Color** in **Settings > Computer Use**, with eight colors and a picker for any other, for the border, the pointer and the pill that show a Computer Use session
- First-run setup with one Bot, the Chief of Staff. Tell it your name, name it, choose its shape and color, and pick what you want help with. All of it is optional
- Your Bot leads through setup. It thinks while Skydocked starts, works while you sign in, and celebrates when it is ready
- An **AI accounts** page in setup that says whether Skydocked can answer, which subscription each program works with, and what to do when something fails. Open it again from **Settings > General**
- Ideas for a first message to the Chief of Staff, which follow the topics you picked in setup. Skydocked writes the one you choose in the message field, and you send it
- **Search settings** above the pages of Settings. It finds pages, sections and single settings by name, by description or by a common word such as `dark mode`, shows where each one is, and takes you to it. **Ctrl K** finds single settings too
- Skydocked opens on the last Bot you used, also after you close the window to the tray
- Quick Chat window in four layouts, opened with a global shortcut, the tray, or `orbit --quick-chat` ([#13])
- Tray icon and desktop notifications ([#13])
- Startup animation, an eclipse that turns into the Skydocked moon and opens onto your chats. It opens as soon as Skydocked is ready, and you can click and type while it opens
- **Open at login** in the settings, which starts Skydocked in the tray
- Hyprland section in the settings, with an example configuration that Skydocked never applies by itself ([#13])
- Model picker in the message field, and a **Providers** page in the settings ([#16])
- Compact model selector on the right side of the message field, with the version of each model
- One **Providers** list with a search instead of separate subscriptions and API keys. Click a provider, then sign in or paste a key. You no longer name the account
- 29 more providers with an API key, such as Groq, Mistral, DeepSeek, Kimi, Together AI, Hugging Face and OpenCode Zen
- On Linux, 11 coding agents as providers, such as Gemini CLI, GitHub Copilot, Pi, Goose, Kilo and Kiro, and **Add your own agent** for any other that speaks the Agent Client Protocol. Each one runs in a sandbox that cannot see your files
- Switches in the **Providers** page that hide a model from the model picker
- Accounts in the **Providers** page that exist only after you sign in or save a key. You can remove each of them, and the model picker shows only providers that can answer
- A card in the chat when a sign-in or an API key stopped working. Sign in or paste a new key there, then choose **Send again**
- **Install** button for the Claude Code, Codex, Grok, and OpenCode programs, which shows its command and output and then starts the sign-in. It no longer needs Node.js on the computer
- **Set up** in the first-run setup, one button for each AI service. It installs what is missing, opens the sign-in page, and picks a model that makes the usage of your plan last. It says why it picked the model, and your own choice in the model picker always wins
- **Set up** for Ollama, which installs it without an administrator, downloads the best model that your computer runs well, and tries it before a Bot uses it. It says so when a computer is too slow, and can use Ollama's cloud with a paid plan
- API keys that you save, replace, and delete in the settings, without a restart ([#18], [#24])
- Library with the files in the workspace of `agentd`, which you can search, preview, save to your Downloads folder, and delete
- Routines window with run history, approvals, and stop, connected to `agentd` ([#17], [#24])
- Schedule builder in the routine dialog, which shows the next five runs before you save
- **Settings > Vault** for API keys, website logins with 2FA codes, contacts, and payment cards for your Bots. A card always asks before a command or a file gets a value from it, and Bots do not see the user name of a login. It tests keys, imports `.env` files and exports of 1Password, Bitwarden, and Chrome, and makes an encrypted backup. The iPhone app has it too
- Gmail, Google Calendar, Sheets, Docs, and Sites in **Connect apps**, with several accounts for each and one sign-in for each account
- Google sign-in works in a Skydocked that you build yourself, also with `makepkg`. The build downloads the Google client and says so when it cannot.
- [A report of your call](docs/google-meet.md). Write `join the meeting` with a Google Meet link in a Bot’s chat. Skydocked opens the call in your browser, records it without a click, and puts a report into the chat when the call ends, with decisions, open questions, next steps and the minutes for each topic. `mute`, `stop recording` and `what did I miss?` work as messages. Without a link, it takes the call from your calendar. Skydocked writes the words down with a speech model on your computer and saves no audio. On Linux
- Calls that stay on your computer, for one call, from the middle of a call, or for all of them. You get the transcript, and no model gets a word
- **Settings > Meetings** with every recorded call, to read or delete, and the Google profiles that Bots signed in with before
- Slack in **Connect apps**, with several workspaces over Socket Mode or the Events API. A message, a mention, or a reaction can start a routine, and a routine can post its reply to a channel that you allow. Everything else that a Bot posts waits for your approval
- Group rooms start in **Auto**. The Bots decide who should answer each message. Use `@` to ask one or more Bots directly in any mode, and send the next message without waiting
- Choose **Who replies** on desktop or mobile. **Everyone** lets each Bot answer separately. **Speaker** lets one Bot combine the others’ answers. You can also type "only Pip respond to me" or "everyone respond"
- Drag and drop in the sidebar. Drop a Bot on another Bot to make a room, on a room to add it, or between cards and on a section to move it. The Bot's menu does the same from the keyboard
- Sections in the sidebar for Bots and rooms, which you create, rename, move, fold and delete with a right-click
- A sidebar with one line for each Bot, where the open chat sits in a notch. It says which Bot works or asks you something, also when it is collapsed, and a Bot moves only when it has a reason
- Pills above the message field for the background workers of a Bot, with their state, their result, approvals, and **Stop**
- Search results that open the conversation at the message ([#22])
- Tell a Bot "pin yourself" or "use the dark theme", and it changes the setting and offers **Undo**. A Bot can change pins, the look, the send key and the sound. It asks first to change notifications or a Bot's name, or when its chat read something from outside. It cannot change permissions
- Tell a Bot "connect my Hetzner account" or "create a cloud computer". Skydocked shows its own masked form for the key and checks it, and the Bot learns only whether it works. A card always shows the price before anything is created
- Tell a Bot "use my cloud computer dev", and its chat moves there and goes on while your computer is off. A masked form asks for the API key of the model there. **Bring back** in the menu of the Bot undoes it
- A routine that has no Bot shows on the first Bot of the sidebar
- Masked forms in the chat for a password, an API key, or a sign-in that a Bot needs, which save it in the keychain and tell the Bot only its name
- The Ctrl K palette opens skills in Connect apps or in Settings, and routines in the Routines window ([#65])
- Export of a conversation as Markdown or JSON ([#28])
- **Preview** on HTML and SVG code blocks, which shows the result in a sandboxed panel beside the chat, with its source, **Copy**, and **Download**
- Instructions and a model for each Bot in **Manage**, and facts that a Bot saves in its own chat stay with that Bot
- **BYO Cloud** in **Settings > Boxes**: create, start, stop, connect to, and destroy a Skydocked box in your own Fly.io or Hetzner account, with its state and cost. The API tokens stay in the keychain of the computer. The image of the box is public, so **Create box** works without any setup
- **Backup and import** in the settings: save a conversation as a web page, save every conversation in one file, and keep an imported file as read-only copies ([#70])
- Select, find duplicates, export, and import in the settings, under **Memory**. An import shows which facts are new before it adds them
- Filters and search in the activity log, by kind, by how an approval was decided, and by text
- Run history in the Routines window that shows how each run started, how it ended, and the first line of its last reply, with older runs on request. **Run now** says why when a run is still going
- **Copy as Markdown**, **Send again**, and **Ask again** in the message menu. The last two send a new message and keep the old ones
- **Copy Redacted Diagnostics** in the settings, for bug reports ([#51])
- **Settings > Usage** shows the tokens of this week by source, Bot, routine, provider or model, with a bar, a legend and a chart by day. Pick a provider to see its models
- **Weekly limits** in **Settings > Usage** for each Bot and each routine. At the limit, a free Ollama model on your computer goes on, or the Bot stops and says why. After a limit, actions that need a check wait for you
- Links in a reply show as pills with their domain. A reply gets up to three cards with the title and description of pages you sent or a tool returned. `agentd` reads the pages, never the window, and refuses private addresses
- Pages: a Bot writes a report, plan or dashboard with tables, charts, KPI tiles and diagrams, and changes it in place. A card in the chat opens it beside the chat or in the whole window, with its earlier versions, copy and download as Markdown or HTML, and a read-only share link
- Draft & Send cards: a Bot writes an email or a Slack message as a card in the chat, on the desktop and the iPhone. You edit it and select **Send** or **Discard**, and it is sent at most once for each click. Slack cards cannot be sent yet, also when Slack is connected
- A choice to send crash and health reports, which is off until you turn it on. This version sends nothing yet ([#47])
- Tool rules on the **Permissions** page: set each tool to Allow, Ask, or Deny, and export the approval history as CSV or JSON
- A **Computer** view with the real system, Skydocked and Node versions, and the state, uptime, workspace, provider and sandbox of `agentd`
- Voice-to-text on your own computer. The **Voice** page in the settings lists ten models and recommends the best one that fits your hardware. **Use** downloads what is missing and chooses the model ([#97])
- Voice-to-text with Deepgram, ElevenLabs, OpenAI, or xAI, each with your own API key
- **Voice** settings with three tabs, Models, Microphone and Read aloud, and the less common choices under **Advanced**
- A priority list for your microphones, and a ten-second microphone test in the **Voice** settings
- Your own dictionary and a shared one, which give names and terms their right spelling in a dictation
- **Clean up transcripts** in the settings, which lets a model fix the punctuation, numbers, lists, and spoken corrections of a dictation. It is off until you turn it on, and it never sends the sound
- **Play** beside **Copy** on a reply, which reads it aloud with an offline voice, a system voice, xAI, Gemini, ElevenLabs or Deepgram
- Calls answer with the first sentence while the Bot writes the rest, and stay out of the chat. A finished call leaves one line with its length and a report, which the Bot also uses for later messages and calls
- Work that you ask for on a call goes on after you hang up. The chat shows that the Bot is still busy, with a **Stop** button, and then gets the full result as a message that search finds, and a notification tells you. The same holds when the connection drops, the window closes or Skydocked restarts
- A call is a small island at the top of the chat, which opens into a full view of the Bot. The waveform and the face move with the real sound of both voices, and a question that needs your approval shows in the open call. The computer's own voice does not tell how loud it is, so the face then moves on its own
- A voice for each Bot, chosen in its side panel or during a call, with samples and the icons of the Bots that use it. Bots you already had keep their voice
- Voices on your own computer from Piper, KittenTTS and Kokoro, which now has 26 US and UK voices, with a recommendation for your computer in the **Voice** settings
- Hands-free calls in a Bot’s chat, which start at once after the first one, with interruptions, changes to work that already runs, a labelled **Mute** button (Ctrl D) that also works while the call connects, and a local-only option for installed Ollama models. Calls and Play use the voice of the Bot
- **Skydocked Cloud** in **Settings > Account**: sign in, choose a plan, see how many boxes it has left, and create, open, restart, and delete boxes that Skydocked runs for you. It needs the address of a Skydocked Cloud in `cloudUrl`, and there is no public one yet
- Keyboard navigation: `?` opens the shortcut sheet, arrow keys move through the Bots, tabs, settings pages and saved facts, and F6 moves between panes ([#86])
- **Boxes** in the settings: run Bots in Debian 13 desktops on your own Docker host or Proxmox VM, which keep working while your computer is off. `scripts/proxmox-box-host.sh` prepares the VM

#### iPhone app

- The phone app builds for Android, with the same screens as on the iPhone. Voice calls need Android 13 or later and keep the audio on the phone
- A bar at the bottom of the phone app with **Settings**, **Chat** and **More**. Chat is the list of your Bots and rooms, and its number counts those that need you. Routines, Memory and Skills moved from Settings to More. With Skydocked Cloud you talk to your Bots only, so **New chat** is gone, and older chats without a Bot are in **Settings > Other chats**
- **New Bot** in the phone app, under **New**, when you are signed in to a Skydocked Home
- The phone app opens on a list of your Bots and rooms. Settings has seven pages: General, Providers, Voice, Account, Usage, Permissions, and Vault
- The Vault of Skydocked Cloud in the phone app, behind a passphrase that you choose
- **Skills** in the iPhone app, to search, read, write, edit, and delete skills
- Edit a saved memory, and show one kind of memory at a time on the **Memory** screen
- Group rooms and the pills for background workers on the iPhone
- Hold a message in a chat to open **Copy**, **Copy as Markdown**, **Send again**, and **Ask again**
- Create, edit, and delete routines on the iPhone, with a schedule builder that shows the next five runs
- Notifications on the iPhone for replies, routines, and approval cards, with quiet hours and a switch for each Bot. What happens in quiet hours arrives as one message when they end, and a routine with nothing to report stays silent. They come through Apple with a paid account, and through the free ntfy app with a sideloaded Skydocked
- **Ask Skydocked** and **Send to Bot** for Siri, Shortcuts, and the iPhone share sheet, and `orbit://` links to a Bot, a chat, or a card
- Search and filter chips in the **Activity** sheet of an iPhone chat
- **Library** in the settings of the iPhone app, to search, preview, share, and delete the files in the workspace
- **Backup and import** in the settings of the iPhone app: back up your chats in one file that the desktop app can import, share a chat as a web page, and keep an imported file as read-only copies
- Pages in an iPhone chat, below or beside the chat or in the whole screen, with their earlier versions, export and a share link for your tailnet
- A microphone button in the iPhone chat composer that types what you say in the message, for you to check before you send it

#### Daemon and command line

- Fewer tokens for the same work: Bots ask for independent reads together, look up exact lines in a file, and get a skill you pick without an extra model call
- Less text sent twice: a page that a Bot reads again sends only what changed, and a skill you pick again is not repeated. A search with the wrong letter case shows the likely lines instead of a long file, and Bots can add up a spreadsheet column without reading every cell
- Quoted edits such as `In notes.md change "Friday" to "Monday"` finish in about half the time. Bots change one exact match in a file instead of writing the whole file again
- `agentd`, a local daemon that keeps conversations in SQLite and continues open turns after a crash ([#1])
- `agentctl`, a command-line client for messages, approvals, scheduled jobs, and memories ([#1])
- Tools that read, list, and write files in one workspace folder, and run commands inside bubblewrap ([#1])
- Approval before every file write, command, and saved memory, and before MCP tools that you did not mark as safe ([#1])
- Rules per tool that run it without asking, ask first, or never run it, and an approval history that shows which decisions a rule made, at `/v1/tools` and `/v1/approvals/history`
- MCP servers that run as local programs ([#1])
- **Add a custom app** opens a form inside **Apps**, and Skydocked finds out by itself whether a server needs a browser sign-in
- GitLab.com in **Apps**, with a sign-in in the browser
- Connector health in **Connect apps**: a status badge, how long the last check took, **Check now**, **Reconnect**, and the latest tool errors of each server, without keys
- Tailscale connects with a sign-in in the browser, with no key and no Tailscale on the computer. Skydocked joins each tailnet as a device of its own, and you can add several accounts and choose the default. A Tailscale connector from an earlier version asks you to connect an account
- Stop for the active turn, which also ends the commands it started ([#10])
- Routines on cron and interval schedules ([#17])
- Bots that work together: a Bot can message another Bot, wake it, and read what it did lately, and Bots stop after they have woken each other six times
- Background workers, which a Bot starts, checks, redirects, and stops while it stays free to answer you. It hears once when a worker ends, also after a restart
- Triggers: a routine can start on a signed webhook, on pull requests, failed CI, issues, and mentions on GitHub, or on new mail in Gmail, with a filter, a cooldown, an hourly cap, and a log of every event. A run that an event started asks before every write, command, and connector call, whatever your rules say.
- Edit Markdown skills in Connect apps or with `agentctl skill`. Pick one for a message with Use a skill in the chat.
- Search private catalogs in Connect apps. Choose the skills to download and the Bots that can use them. Each update waits for your approval.
- Edit a template’s name, instructions and avatar before you create a Bot.
- Add Email Inbox Manager, Overheard, Projects Manager, Researchy and Tradbot from the template website.
- The skills that you installed for Claude Code, Codex, Grok and OpenCode work for every Bot without an approval, also after an update. **Settings > Skills** sorts them into Work, Personal and Other, and turns a category or a skill off or limits it to some Bots. A skill that you rejected before stays off. Use `agentctl skill on` and `agentctl skill off` in place of `approve` and `reject`
- Obsidian in Connect apps has a page of its own with **Connect**, one switch for all of its skills, and one for each
- With many skills, a Bot sees the name of each one and a short summary, in place of only the first ones
- Model services: Anthropic, OpenAI, xAI, OpenRouter, Gemini, Ollama, and servers with an OpenAI-compatible API ([#1], [#9])
- Claude and ChatGPT subscriptions through the installed Claude Code and Codex programs ([#14])
- Grok and OpenCode as model services, through their installed programs
- Lists of the models that each API key can use, read from the service
- `agentctl doctor`, `agentctl status`, and `agentctl logs`, to check the setup and read the daemon log without secrets, and `agentctl completion` for bash, zsh, and fish
- `agentctl backup` and `agentctl restore`, which save the database and the skills in one file without secrets, check a backup with `--dry-run`, and restore it while `agentd` is stopped

#### iPhone app

- A banner that says when the phone cannot reach the computer and what to check, and goes away when the connection returns. The app reconnects by itself, and a message that did not go out stays until you send it again or delete it ([#74])

#### Packaging

- `PKGBUILD` that builds an Arch package with Skydocked, `agentd`, `agentctl`, and a systemd user service ([#23])
- Workflow that builds the Arch package, a `.deb`, and an `AppImage`, and signs updates when the signing key is set ([#32])
- Node 24 LTS in every package, in place of Node 20 ([#32])

#### Documentation

- Install guide for each v1.0 package, troubleshooting guide, security policy, and issue templates

### Fixed

- **Apps** lists GitHub, Google, Slack, Tailscale and all other apps when you are signed in to Skydocked Home, and you can connect them there. Before, it showed "No such Home endpoint." three times. Custom apps and command-line sign-ins stay on the computer that runs Home
- Tailscale connects on Skydocked Home and in other boxes. Before, their image did not have the part that it needs, and Skydocked told you to build it. An existing Home gets it with its next image
- The sign-in of an app finishes by itself when Skydocked Home runs on another computer. Before, the last page did not load and you had to paste its address
- When you go back and forth between topics in one chat, the Bot knows which one you mean, also while it still works on the last answer. Before, "will it work there?" could get an answer about the wrong topic
- Gemini, OpenRouter and every other API key work on a private Skydocked Home whose owner allows it. Before, only Claude, Codex and Grok did, and the others ended with "No such Home endpoint"
- A new OpenRouter key, or that of another online provider, no longer shows "did not answer in time" when the provider takes more than five seconds to list its models. Skydocked now waits 15 seconds
- A new request in a Bot chat no longer continues an old topic because of a word such as "them", and the Bot no longer asks which request to continue when the message is clear. "And what about VLANs?" finds its topic hours later, and so does "back to the exam" with a Claude model
- **Stop** with a comma or with other words after it stops only the request that it names. "Cancel my gym membership" is a request to the Bot when nothing is running
- A routine with an interval of zero is refused in the app ([#30])
- `agentd` writes a backup of its database before an upgrade changes it, and a failed upgrade leaves the database as it was ([#76])
- `agentd` leaves the database of a newer version as it is when it refuses it ([#76])
- A call no longer takes a knock, a click, typing or a mouse put down for your voice, so the Bot goes on thinking
- Calls with a Claude subscription answer sooner: after the first answer Claude Code waits ready for your next words, and the Bot starts to talk while the rest is still being written
- An update no longer cuts off a Bot that starts to work, a call or a meeting after you choose **Restart to update**
- A lost connection during the download of an update no longer stops all later updates until you restart Skydocked

### Security

- The API keys of the **Providers** page and of voice are encrypted on your computer, with the key in its keyring. Skydocked moves the ones it saved as text before when it starts. An older version cannot read them, so add them again if you go back
- The approval card opens with the whole call in view, and shows invisible characters as codes ([#29])
- The Anthropic client no longer follows redirects, which could send a conversation to another server ([#29])
- A [security audit](docs/security-audit.md) lists the findings that are still open ([#29])

### In progress

These changes are not on `main`. Some of them may move to a later version.

- Connect one Google app or all nine with a single browser sign-in. You can choose a different default account for each app. Skydocked now supports Drive file details, Tasks, Slides and Contacts.
- Before downgrading, back up the Google account files in your Skydocked data directory. Older builds cannot read the new account defaults. Restore a backup made by the older build or move the newer files aside and sign in again.
- **Packages.** An AUR package and a signed `SHA256SUMS` file.
- **Sandbox.** No network for commands by default, limits on memory and processes, and no secrets in the process list ([#33])
- **Restart of agentd.** Tests and limits for how Skydocked restarts a daemon that crashed ([#34])
- **Activity log.** A list of what a Bot did, and one Stop for chats and routines ([#26], [#31])
- **Connectors.** MCP servers over HTTP, sign-in with OAuth, and presets for some services ([#15])
- **Memory.** Durable memory for Bots

### Known limitations

- The app switches in **Manage** are examples only.
- The desktop app does not take attachments.
- The Arch package and the `.deb` do not update themselves. The AppImage and the Windows installers do.
- Skydocked is not tested on a real Hyprland session yet.

## [0.2.0] - 2026-12-28

The first preview that people can download.

### Added

- Installer for Windows 11 on 64-bit x86 computers. It installs Skydocked for your account and needs no administrator
- Links to bot templates open Skydocked after you run the installer

[1.0.0]: https://github.com/l0cky12/grok-bot-clone/commits/main
[#1]: https://github.com/l0cky12/grok-bot-clone/pull/1
[#9]: https://github.com/l0cky12/grok-bot-clone/pull/9
[#10]: https://github.com/l0cky12/grok-bot-clone/pull/10
[#11]: https://github.com/l0cky12/grok-bot-clone/pull/11
[#13]: https://github.com/l0cky12/grok-bot-clone/pull/13
[#14]: https://github.com/l0cky12/grok-bot-clone/pull/14
[#15]: https://github.com/l0cky12/grok-bot-clone/issues/15
[#16]: https://github.com/l0cky12/grok-bot-clone/pull/16
[#17]: https://github.com/l0cky12/grok-bot-clone/pull/17
[#18]: https://github.com/l0cky12/grok-bot-clone/pull/18
[#22]: https://github.com/l0cky12/grok-bot-clone/pull/22
[#23]: https://github.com/l0cky12/grok-bot-clone/pull/23
[#24]: https://github.com/l0cky12/grok-bot-clone/pull/24
[#26]: https://github.com/l0cky12/grok-bot-clone/issues/26
[#28]: https://github.com/l0cky12/grok-bot-clone/pull/28
[#29]: https://github.com/l0cky12/grok-bot-clone/pull/29
[#30]: https://github.com/l0cky12/grok-bot-clone/pull/30
[#31]: https://github.com/l0cky12/grok-bot-clone/pull/31
[#32]: https://github.com/l0cky12/grok-bot-clone/issues/32
[#33]: https://github.com/l0cky12/grok-bot-clone/issues/33
[#34]: https://github.com/l0cky12/grok-bot-clone/issues/34
[#47]: https://github.com/l0cky12/grok-bot-clone/pull/47
[#51]: https://github.com/l0cky12/grok-bot-clone/pull/51
[#65]: https://github.com/l0cky12/grok-bot-clone/pull/65
[#70]: https://github.com/l0cky12/grok-bot-clone/pull/70
[#74]: https://github.com/l0cky12/grok-bot-clone/pull/74
[#76]: https://github.com/l0cky12/grok-bot-clone/pull/76
[#86]: https://github.com/l0cky12/grok-bot-clone/pull/86
[#97]: https://github.com/l0cky12/grok-bot-clone/pull/97
