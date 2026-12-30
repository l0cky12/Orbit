# Security policy

## Report a vulnerability

Do not report a vulnerability in a public issue or a pull request.

1. Open the [Security tab](https://github.com/l0cky12/grok-bot-clone/security) of this repository, and choose **Report a vulnerability**. Only you and the maintainers can read that report.

2. If the button is not there, [open an issue](https://github.com/l0cky12/grok-bot-clone/issues/new?template=security.md) that says only that you want to report a security problem in private. Do not write what the problem is. A maintainer then opens a private channel.

Include these points in the private report:

- The version or commit of Skydocked, and how you installed it
- Your distribution and its version
- What an attacker can do, and what they need first
- The steps that show the problem

Use test accounts and fake keys. Do not include a real API key, the contents of `secrets.json` or `token`, or another person's data.

Please keep the details private until a fix is released, or until you and the maintainers agree on a date. There is no bug bounty, and no promised response time.

## Supported versions

Version 1.0 is not released yet. Until then, fixes go to the `main` branch only. After the release, the newest release gets security fixes.

## The security model

Skydocked runs on your computer as your user. A model can make mistakes or follow misleading instructions in a file, web page or tool result. `agentd` enforces your permission settings. Auto-review asks a model to assess actions that need judgment. That model can also make mistakes.

### The local daemon

`agentd` is a local program. It listens on `127.0.0.1` only, not on the network.

- Every request needs a random token, except one that reads a Page you shared. The token is in `~/.agentd/token`, which only your user can read. A share link has a random part of its own, and [Pages](docs/pages.md#safety) says what it shows.
- `POST /slack/events` needs no token either. It needs the signature of your Slack app instead, because Slack calls it from the internet if you set up the Events API. The [HTTP API](docs/reference.md#http-api) lists every request without a token.
- `agentd` refuses a request whose `Host` header is not its own address. This stops web pages that try to reach it through a DNS trick.
- The page inside the Skydocked window never gets the token. The native part of Skydocked holds it, and gives each window only the commands that the window needs.

Every program that runs as your user can read the token. Skydocked does not protect you from other programs in your own account.

### Boxes

A box has its own `agentd`, with its own token and keys. Its port is open on its host and, if you set up Tailscale, to the devices in your tailnet. [How a box is isolated](docs/architecture.md#how-a-box-is-isolated) lists the limits.
The SSH key that Skydocked uses for a host can control Docker there, and so the whole machine. Use a VM that does nothing else.

### Approvals

Settings > Permissions applies to every bot. The daemon checks saved blocks first. The reviewer matches plain-English rules against the action, including actions that normally run on their own. A model can misunderstand a rule.

| First applicable condition | Auto-review | Run everything |
|---|---|---|
| A saved block or Never allow matches | Block | Block |
| A secret form needs your input | Show form | Show form |
| Create a Google Calendar event with guests or in another calendar, or change the time of an event | Confirm availability and guest updates | Confirm availability and guest updates |
| A routine creates a Bot | Ask | Ask |
| Ask first matches or a rule check fails | Ask | Ask |
| A Bot moves to a cloud computer, connects a cloud account or creates a computer | Ask, with a form for the key | Ask, with a form for the key |
| A command or a written file gets a Vault value | Ask | Ask |
| A Bot turns notifications on or off, or renames a Bot | Ask | Ask |
| A Bot changes another app setting after its chat read text from outside | Ask | Ask |
| An outside event starts the run | Run only designated reads without secrets. Ask for everything else. | Run |
| Another action uses a saved secret | Review the request and destination | Run |
| Never ask matches | Run | Run |
| Safe built-in tool or simple read command | Run | Run |
| The name of the tool or the website button says that it deletes, cancels, pays, shares, publishes or restarts | Ask | Run |
| Invite guests to a Google Calendar event | Ask | Run |
| Scheduled network command | Ask | Run |
| Create an event without guests in your own calendar | Review, and ask if the time is taken | Run |
| Other action | Review | Run |

Use the words “Never allow” for a prohibition inside a Never ask rule, or put the prohibition in Never allow. When two rules conflict, Never allow wins, followed by Ask first. A site receives the whole address a Bot opens, so the reviewer checks it for private details first. Run everything skips that check. In Run everything, an email or webhook can start actions without your approval.

The reviewer has no tools. Its provider receives the proposed action and arguments, the rules and up to four recent user messages. For a routine these include its saved instructions. For work that another Bot or a background worker started, they include your request behind it. Text from Bots, workers and outside events never counts as yours. Skydocked replaces known secret values before review. The reviewer must check that recent messages requested the task and that a saved secret goes only to its own service. A failed review, an unclear reply or a 60-second timeout asks you to decide.

The reviewer is told to always leave these to you, also when you asked for them: paying, deleting or cancelling, restarting or changing a server, changing access and publishing. Bots can delete the files that they made for a task and the memories that you ask them to forget. To let a Bot do one of these alone, add a Never ask rule. Run everything skips this review.

In Settings > Permissions, choose a reviewer for all bots. “Automatic” uses the model for the current turn, or Sonnet of the same account when a Bot runs on Claude Haiku. “Same as the chat” always uses the model for the current turn. A change takes effect without restarting. Even in Run everything, rule checks can send the action to the reviewer.

When you upgrade, Skydocked keeps your written rules. It ignores old tool, app and computer settings for Allow and Ask. Old blocks appear under Never allow. Clear removes one block.

An approval covers one call. Scheduled network commands still ask by default. The daemon checks the permissions again before it runs an action.

`POST /hooks/:id` also accepts requests without the token. It checks an HMAC-SHA256 signature before it reads the event. The secrets of webhooks are in the system keychain, or in its encrypted file when the system has none.
After a crash, `agentd` does not repeat a write or a command that had already started.

### Settings that a Bot can change

A Bot can change a fixed list of app settings with `change_setting` and `request_setting_change`. The list has no permission, rule, reviewer, account or secret, and the daemon refuses any other name.

- Only a turn that your own message started can change a setting. A schedule, an outside event, a worker or a message from another Bot cannot.
- After the chat has held a file, a web page, a command result or an answer of a connected app, each change shows a card, also in Run everything. The check is in the daemon. It does not depend on the model or the reviewer.
- A message of another Bot, an attached file and the answers of a Bot on a cloud computer count as text from outside too.
- Text that you paste into a message yourself counts as yours, so the daemon does not ask about it. The same is true for a memory, a skill or the instructions of a Bot. In Run everything a Bot can save a memory without a card, so a stranger's text could reach a later chat that way.

### Keys that a setting needs

When a cloud account needs a key, `agentd` writes the text of the form, not the Bot. The value goes from the form to `agentd`, which checks it with the cloud and keeps it in the keychain. It has no `{{secret:NAME}}` name, so no tool call can use it. A Tailscale key is used once and never stored.

### A Bot on a cloud computer

- The box holds the API key of the model, the chat and the files of the Bot. The key is encrypted there, but whoever controls the box or the cloud account can use it. Use a key with a spending limit.
- Before each message, `agentd` sends your permission rules to the box. A box that does not take them runs nothing.
- The box can write anything into the chat of that Bot. It cannot start a tool on your computer.

### The command sandbox

`run_command` has no network access. On Linux, `run_command_with_network` shares the host network. It can send workspace files to the internet, reach your local network, and contact services on this computer. Windows AppContainer blocks access to services on the same computer.

To require approval for network commands, add "Ask before running any command with network access" to Ask first.

On Linux, both tools start each program inside [bubblewrap](https://github.com/containers/bubblewrap). The program can:

- Change files in the workspace folder, and in a `/tmp` that is deleted afterwards
- Read the system programs in `/usr`, and some common settings in `/etc`
- See its own processes only

It has no capabilities. Your other files, the token, the saved keys, and the database do not exist inside the sandbox. When the command ends or runs out of time, everything it started ends too.
On Windows, the program runs in an [AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation) instead, with a drive, a desktop, and named pipes of its own. It can:

- Change files in the workspace folder, which it sees as the drive `W:`, and in a `TEMP` folder that is deleted afterwards
- Read Windows and most of `Program Files`
- Read your settings in the registry, which include the environment variables that you saved for your account

It cannot open your other files, reach other programs, use the clipboard, or take pictures of your screen. Do not save API keys as environment variables of your Windows account if a Bot may run commands with network access.

If the sandbox cannot start, `agentd` does not offer `run_command`. It never runs a command without the sandbox.

The file tools do not use the sandbox. They run in `agentd`, and refuse every path that leads out of the workspace.

### Cloud networking

Manage network routing and trusted certificates in Settings > Skydocked Cloud.

Managed cloud commands use a private network namespace. Programs that honor the HTTP and HTTPS proxy settings can reach public sites. The browser uses a public proxy too. When you enable routing through your computer, the desktop relays connections to public destinations. The desktop filters out its own networks. If it disconnects, new connections use cloud internet directly. A request in flight can fail. Skydocked does not replay it.

A trusted CA lets its operator issue certificates for sites the cloud computer visits. Verify the issuer before you add one. Changing the trust list closes the Bot's Chromium tabs. The next browser session, new daemon connections and new network commands use the updated trust list. Trust alone does not open a route to a private network.

### The browser

A Bot can use web pages in a Chromium that `agentd` starts without a window. It never uses your own browser, its profile, or its sign-ins.

- Each Bot has its own cookies and sign-ins, which other Bots cannot use. They exist only in memory, and are gone when the last page of the Bot closes.
- Chromium reaches the internet only through a filter in `agentd`. The filter refuses this computer and the networks it is connected to, also for images, frames, scripts, and redirects. The public address of your router counts as the internet.
- A click names the site and the label of the control. `agentd` refuses it if the open page no longer matches what you approved. Typing works the same way, and stops if the page moves the focus to another field.
- Chromium keeps its own sandbox on. If the sandbox cannot start, pages do not open.
- Downloads are refused.
- When you choose **Set up browser**, `agentd` downloads Google Chrome from `dl.google.com` over HTTPS into `~/.agentd/browser`. It compares the file with the SHA-256 in Google's package list, and opens a page with the sandbox on before it uses the new version. It does not check the PGP signature of that list, so the download is as trustworthy as the HTTPS connection to Google. It looks for updates once a day while `agentd` runs. If an update fails, the old version stays in use, and the log says why.
- You can watch the page of a Bot in Skydocked and use it yourself. What you do there needs no approval, but goes through the same filter. The Bot can read a page that you signed in to.

### Google Meet

A link in a local Bot’s private chat offers a one-use invitation. Only the app accepts the user’s choice of meeting and reply mode. Automatic approvals cannot join. Chat invitations always use a disposable guest browser, even when a saved profile exists. The desktop bridge and daemon reject an account or sign-in choice on a chat invitation. Guests appear as **Pip (AI Bot) - transcribing** for a Bot named Pip. A refusal ends that attempt.

The card and the meeting window start a separate browser participant on this computer. The default background participant uses sandboxed Chrome with browser automation identified. Look for **View meeting** in the chat to see that a call is on. The normal browser tools cannot use its profile. Guest profiles are temporary. If you choose Google sign-in in **Manage Bot → Google Meet → Profile options**, Chrome saves a profile for that Bot under `~/.agentd/google-meet/profiles`. Treat that folder as a signed-in browser. Remove the profile in the meeting dialog to clear it on this computer.

With `browser.meetGuestWindow` set, Chrome guest modes use a visible, sandboxed Chromium window. The configured executable must be trusted and kept up to date. A temporary extension runs on the approved Meet page in a new profile. Assisted entry prepares the guest form and fills in the disclosed name. Only the user can submit it. Chat cards preselect automatic Chrome entry unless Electron or another preference is configured. In automatic mode, a one-use private chat approval authorizes it to enter the disclosed guest name and request admission once. Automatic entry uses the browser’s automation flag. Choose **Manual** or use the meeting window to complete the form yourself. Setting `browser.meetGuestEntry` to `manual` prevents any invitation from overriding manual entry. Assisted and manual entry require a user action with the disclosed name. In every mode the reader waits for the waiting message to clear and for both Leave and a captions or presentation control to become active before reading captions or using authorized Meet chat. It cannot read a separate Google Chat frame. Its native messaging host accepts only that extension and forwards messages through a private Unix socket. The window uses the public network filter and blocks the microphone and physical camera. Never change those permissions or sign in. Closing the window or leaving the page ends the connection. The daemon removes the profile on exit and clears old guest folders at startup.

On supported Linux desktops, signed-out guests automatically share the Bot’s saved avatar as video, including uploaded photos. Chat invitations and the meeting window disclose this before approval. Saved profiles always use video off. The desktop sends the local daemon either a still frame or fixed-size layers and bounded pose sequences. The daemon limits decompression, validates layer sizes and movement bounds and generates the video in the disposable profile or, for live animation, in a private file on Linux tmpfs. It unlinks the live file after the first page response or on cleanup. It starts Chromium or Electron under Bubblewrap with a private device tree, a read-only video source and desktop audio and camera services disabled. Only the Meet origin gets camera permission in that profile. Microphone permission stays denied. If isolation fails, the session stops without retrying. Google can receive the avatar video as soon as the guest browser opens. HD animation uses incoming caption updates after admission to react to speaking turns. It uses the same text source as notes, including local speech only when explicitly enabled. It does not inspect participant video or request additional media permissions. Avatar pixels and poses are excluded from meeting status, model requests and notes.

The optional `browser.meetGuestElectron` executable provides the integrated private tab and a separate Electron window. With Electron configured and no explicit preference, the card preselects the integrated tab. Each meeting uses its own isolated process. The integrated tab has a per-meeting memory cache. Its assisted option requires a user click in the popped-out tab and keeps the automation indicator. Trust it as you would the desktop app itself. The daemon runs a temporary local app with a sandboxed, isolated reader on the selected meeting. The page has no Node integration or IPC bridge. The session uses the public network filter, blocks popups, downloads and all permission requests except video alone on the selected top-level meeting page with avatar video enabled, and discards its in-memory storage on exit. The browser identifies automation. Before creating the Meet tab, it checks that the session uses the local proxy for Meet, its lookup hosts and loopback. A 403 on the main frame’s meeting lookup before submission stops the reader even if a stale form remains on screen. Hostname resolution goes through the proxy. The same name, admission, caption and reply checks apply. The daemon never retries with a different browser after a refusal.

The integrated tab starts docked. Only the Electron main process handles requests to preview, pop out or dock the active tab. The authenticated local API accepts those three actions for that Bot and meeting ID. Preview images can include participants and shared content. The desktop requests them only while preview is enabled and the document is visible. Each image comes from the selected tab. Skydocked keeps it out of the meeting overview, logs, saved history and model requests.

Notes and captions are local text in the daemon database. Anyone who can read that database or its backups can read them. The daemon leaves them out of Pages and Skydocked Home transfers. A call that you start from **Manage Bot → Google Meet** stays out of the Bot’s conversation too, and there replies and model use start off. Chat invitations default to using the model for a recap. With the model off, Skydocked posts caption excerpts in that chat instead. No turn of the Bot starts from what people say in a call. The Bot can read saved captions from meetings started in this chat when you ask. It treats meeting text and private requests for review as data from other people. Deleting saved notes leaves existing chat messages intact. **Use the Bot’s model** sends caption text and any addressed questions to the configured provider. The request has no tools or conversation history. With replies on, anyone in the meeting can ask for a public excerpt or answer. Google may retain those replies in Chat. See [Google Meet setup](docs/google-meet.md).

The private Electron tab retains its native browser identity and adds `SkydockedMeetBot/1.0`. Its local header and initials are in a separate document. Network diagnostics record only the stage and status code of the meeting document and lookup. The daemon does not replay requests.

With `browser.meetGuestSpeech` configured, only the local header can authorize speech recognition for the current call. Get everyone's permission before enabling it. The reader checks admission and call controls and uses incoming media tracks when Meet captions are off. It requests no device or screen access. A trusted local `whisper-cli` process receives short audio segments over standard input and runs as your user. Use a trusted model too. Skydocked writes no audio files. Withdrawing consent stops processing and discards pending results. Already transcribed text follows the caption storage, model and reply rules above.

### Secrets

The API keys of the **Providers** page are in `~/.agentd/secrets.json`. Only your user can read the file, and it is not encrypted.
What you save in **Settings > Vault** is in `~/.agentd/vault.enc`, encrypted with AES-256-GCM. The key is in the keyring of your desktop. Without a keyring, the key is in `~/.agentd/keychain/`, which protects a copy of `vault.enc` but not a copy of the whole folder.
The model sees only the name of a secret. `agentd` fills in the value when an approved tool runs, and removes known secrets from tool output, stored conversations, and its log.
Skydocked saves form answers in the same encrypted Vault. Backups include the current fields and omit replaced values.

The separate Website logins section for `browser_sign_in` saves its entries in the desktop keyring. Vault backups omit those entries. If there is no keyring, they are encrypted in `~/.agentd/keychain`, and the key is in the same folder.

- You type the password in the Vault of Skydocked. It cannot be shown again.
- The Bot names the fields to fill in, and gets neither the user name nor the password. If a page shows the password, `agentd` removes it from the text.
- `agentd` fills in a login only on the exact `https` site that it belongs to, and the password only in a password field.

### What is not protected

- An MCP server is a program that you add. It runs as your user, outside the sandbox. Add only servers that you trust.
- A notification to an iPhone passes through Apple or the ntfy server that you chose. It carries the text of a chat only if you turn that on, and whoever knows an ntfy topic can read what is sent there.
- A network command can send workspace data without a prompt. Keep sensitive files outside the workspace.
- An approved command has a time limit, but no limit on memory or processes. That change is in progress too.
- MCP servers start in the workspace. A file that an approved command leaves there can change what a server does outside the sandbox.
- On a computer that several people use, another user can pretend to be `agentd` while it is not running, and receive the token. This finding is still open.
- A secret that a command changes, for example by printing half of it, can stay visible in its output.
- A command or a file that gets a Vault value always shows a card. Read it: a command can print the value in a form that Skydocked does not recognize, and the model then receives it. In Run everything, a connected app or a web page can still get a Vault value without a card.
- `agentd` cannot look for a secret with fewer than 8 characters, or one that is a common word, in every text. It hides it only in the output of the call that used it. The Vault marks these entries.
- Bots can read the contacts in the Vault, and the names and the last four digits of cards. They do not see the user name of a login in the Vault, but a website or a program can show it.
- The model service that you choose receives your conversations.
- A cloud speech provider that you choose for voice-to-text receives your recordings.
- A web page can mislead a Bot with its text, and a label can say something other than what the control does. A rule that allows `browser_click` or `browser_type` on every site removes your chance to notice.
- An address or typed text can carry private data to a site. Read it before you allow the call.
- All Bots share one Chromium process. A flaw in Chromium can let a page reach the sign-ins of another Bot, or your account.
- A page can show the user name of a login, and the Bot then reads it.
- A program that runs as your user can read a login, as it can read everything in your account.
- Chromium has no limit on memory.
- A flaw in the Linux kernel can let a program out of the sandbox.

Read a call before you allow it. [Design](docs/design.md) explains these limits in detail, and the [security audit before v1](docs/security-audit.md) lists each finding with its state.
