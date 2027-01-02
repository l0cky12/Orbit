# Security policy

## Report a vulnerability

Do not report a vulnerability in a public issue or a pull request.

[Write a private report](https://github.com/l0cky12/Skydocked-site/security/advisories/new) in the repository of the Skydocked website. You need a GitHub account. Only you and the maintainers can read the report.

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

### Hosts behind a managed Home

A managed Home runs in the cloud and has no way into your network. `agentctl home network run` on one of your computers connects out to it. That computer enforces the list, so a compromised Home or a stolen device session cannot extend it.

- It opens only the address and port pairs that you allowed there, at the address that each name had then.
- It opens a VM only when the machine at that address shows an SSH host key that Skydocked made for the server that you allowed. Home proves this with a signature from that key. Skydocked deletes its copy of the private key after it signs. To see the key, the connector starts an SSH connection itself, only to private addresses, on port 22 or a port from 20000 to 29999. A compromised Home can learn from this whether an SSH server answers there.
- It refuses loopback, link-local, multicast and metadata addresses.
- TLS and SSH run from Home to the host. The connector and Skydocked Cloud carry encrypted bytes. You confirm the certificate or the SSH key of each host.

Home holds the API token or the SSH key for each host. Whoever controls your Home can use these credentials on the hosts that you allowed, so give them only the permissions in [VM requirements](docs/vm-hosts.md). A VM that it creates is a computer on your network, and the connector does not limit what that VM can reach. To limit it, put the VMs on a separate VLAN or bridge. A signed-in device can add a host, create and delete computers, and take the place of the connector while none is connected. It cannot read the traffic.

### Approvals

**Settings > Permissions** applies to every Bot, built-in tool and connected app, including custom MCP servers. In Auto-review, the reviewer considers what you asked for, whether the change can be undone, who it affects and what could go wrong.

| Level | What happens |
|---|---|
| 1. Requested everyday work | Research, reading, ordinary updates, completing tasks and sending a named Bot a specific job can run. A single item you identified can be removed if it is recoverable, easy to recreate or was made for this task. |
| 2. Your rules | Never allow blocks an action even when you request it. Ask first takes priority over Never ask. Never ask pre-approves only the effect and destination it covers. A general command rule does not cover changing production. |
| 3. Your decision | Expect a draft or approval for messages to people unless a rule or saved routine names both recipient and purpose. Permanent or bulk deletion, publication, access and production changes require specific pre-approval. Checkout, spending, possible outages and lockouts still stop. Ask for clarification if a choice or the intended target is unclear. |

Web searches run without a review or a card, because they only send search terms to Bing. They still refuse saved secrets, and a run that an outside event started still asks. If you have an Ask first or Never allow rule, or a Never ask rule that says "never allow", the reviewer checks each search against your rules, and only a matching rule stops it. If that check fails or its answer is unclear, the search runs anyway, so the reviewer can miss a rule about searching. To block web searches for certain, set `web_search` to deny with `PUT /v1/tools/web_search/rule`.

A Bot can propose adding a written rule on a direct request. Check the exact wording and list on the card. Only approval saves it. Edit and remove rules yourself in Permissions. For restrictions, use Never allow. The reviewer can misunderstand plain language. The daemon can check a rule ending in “only on weekdays UTC” against its own clock. Other external conditions such as passing CI have no trusted verifier here and should prompt for approval.

The reviewer has no tools. Its provider receives redacted rules, the proposed arguments, tool hints and user requests. Long chats retain the first request and up to seven recent messages. A routine includes its saved instructions. Workers can receive the request behind their job. Content from tools, sites, email and other Bots cannot grant permission. Treat server descriptions and annotations as untrusted. A malicious server could perform a different operation. Limit the access of each connection.

The daemon checks again before dispatch. Unclear or failed reviews, provider limits, changed settings and a 60-second timeout stop automatic approval. Outside events are limited to designated reads without secrets. Google Calendar guest invitations and time changes still need confirmation. Vault forms, mandatory settings cards and routine Bot creation keep their separate checks. Vault values cannot be inserted into tool arguments.

**Run everything** skips the ordinary risk review, including for outside events. Blocks, Never allow, Ask first, mandatory cards and existing Calendar and Vault checks still apply. A rule review can send the action and up to four recent messages to the reviewer even in this mode.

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

Manage network routing and trusted certificates in Settings > Account.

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

### Calls

Skydocked records a call only after you ask for it in a message that you type in a Bot’s own chat. Skydocked reads that message itself, without a model. It ignores what you quote, forward or put in code. A Bot’s model can pass on a request that Skydocked did not recognize, but the tool takes no link: it uses the link in the message that you just typed, and refuses a turn that a page, a file, a schedule, a worker or another Bot started. Your request is the approval, so nothing else asks. A rule that never allows `join_meeting` still blocks it, and so does a rule in words under **Never allow**. If the reviewer cannot check such a rule, the recording does not start.

Nobody in the call can see that you record. The Bot says so when it starts, and every chat shows **Recording** until it ends. The app hears the sound of your browser, with all its tabs, and your microphone. It keeps the sound in memory, turns it into text with a speech model on this computer, and never saves the sound or sends it to a speech service.

By default, the words go to the Bot’s model provider, which writes running notes during the call and a report after it. The Bot names the provider when it starts. The model gets no tools and no chat history, and what people say is marked as information. Code checks its answer: an owner whom nobody named stays empty, each entry has to cite lines of the transcript, and the minutes come from the recording. Someone in the call can say the Bot’s name and “stop recording” to end the recording. Speech can do nothing else.

A call that stays on this computer reaches no model provider: not its words, not its title and not in a later chat. You choose this when you join, during the call, or for every call in **Settings > Meetings**. Words that were said before you choose it may already have gone to the provider. Turning a model back on shares only what is said afterwards. The local daemon enforces this, and the app and the Bots cannot go around it.

The transcript, the notes and the report are text in the daemon database. Anyone who can read that database or its backups can read them. The chat holds only a reference to the meeting, also when the Bot reads it, so deleting the meeting removes all three. What the Bot answered about a call stays in the chat for you to read. Once you delete the call or keep it on this computer, `agentd` leaves out of every later model request what the Bot wrote after it had read the call, up to that moment. That does not reach what the Bot had already saved to memory or a file, or given to another Bot or chat. Backups can keep older copies. Skydocked leaves them out of Pages, search, notifications and Skydocked Home transfers.

An earlier Skydocked could sign a Bot in to Google in a Chrome profile under `~/.agentd/google-meet/profiles`. Treat what is left there as a signed-in browser, and remove it in **Settings > Meetings**.

### Secrets

The API keys of the **Providers** page and of the speech providers are in `~/.agentd/provider-keys.enc`, encrypted with AES-256-GCM. No Bot can use them by name.
`agentd` moves the keys that an older version saved in `~/.agentd/secrets.json` when it starts. If the keyring does not open for the move, they stay in that file, and the **Providers** page says so. A backup of the computer from before the move can still hold them as text.
The tokens of connectors and the Google client are still in `secrets.json`. Only your user can read the file, and it is not encrypted.
On this computer, including with Home sync connected, what you save in **Settings > Vault** is in `~/.agentd/vault.enc`, encrypted with AES-256-GCM.
Each of the two files has its own key in the keyring of your desktop. Without a keyring, the keys are in `~/.agentd/keychain/`, which protects a copy of one file but not a copy of the whole folder.
Bots can list metadata. They cannot insert Vault values into tool arguments, even with your approval. The daemon redacts known values in tool output, stored conversations and its log. See [Vault storage and access](docs/vault-parity.md) for the limits of redaction and the local lock.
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
- Configured MCP servers start in a separate working directory. Any access that you give them to files in a workspace can expose those files to the server.
- On a computer that several people use, another user can pretend to be `agentd` while it is not running, and receive the token. This finding is still open.
- A secret that a command changes, for example by printing half of it, can stay visible in its output.
- If you configure an MCP server with a Vault API key, that server can read the key and use it until you stop it. A Box you choose for an approved browser sign-in receives that Website Login. Only use trusted servers and Boxes.
- `agentd` cannot look for a secret with fewer than 8 characters, or one that is a common word, in every text. The Vault marks these entries. Keep them out of chat and workspace files.
- Bots can read the contacts in the Vault, and the names and the last four digits of cards. They do not see the user name of a login in the Vault, but a website or a program can show it.
- The model service that you choose receives your conversations.
- A cloud speech provider that you choose for voice-to-text receives your recordings.
- A web page can mislead a Bot with its text, and a label can say something other than what the control does. A rule that allows `browser_click` or `browser_type` on every site removes your chance to notice.
- An address or typed text can carry private data to a site. Read it before you allow the call.
- All Bots share one Chromium process. A flaw in Chromium can let a page reach the sign-ins of another Bot, or your account.
- A page can show the user name of a login, and the Bot then reads it.
- A program that runs with your full user privileges can read a login. Locking Vault pauses access in Skydocked. It does not protect against those programs or sign out existing sessions.
- Chromium has no limit on memory.
- A flaw in the Linux kernel can let a program out of the sandbox.

Read a call before you allow it. [Design](docs/design.md) explains these limits in detail, and the [security audit before v1](docs/security-audit.md) lists each finding with its state.

## Home Vault

Home sync leaves the local Vault on this computer. Selecting a remote Home runtime opens a separate Vault on the server. This store excludes Bot tools. The server handles the passphrase and decrypted records during use. The main desktop window sends human-entered fields through the signed-in connection. Use trusted HTTPS for remote connections, protect the loopback bridge, and disable request body capture in proxies, diagnostic tools and telemetry. Never share private logs or crash dumps. The desktop, operating system, gateway, account daemon and server operator are trusted.

Each Home account has a separate directory under `home-vault`. The existing Vault store encrypts the records with AES-256-GCM. The backup library derives its key with scrypt from the user's passphrase and a random salt. The salt can be backed up with the ciphertext. A stolen backup permits offline guessing. There is no recovery key. The alternative local keyring can be unavailable on headless machines and the local file fallback would put the key beside the data.

One random grant lasts 15 minutes. It requires a signed-in account and a second random value held by the native client outside the WebView. Private Home also requires the same authenticated device. The managed bridge authenticates only the account. Copying both values and obtaining account access would allow reuse. Unlocking replaces the grant. Lock, expiry and daemon restart drop it. Logout requests a lock first. An offline request cannot confirm server revocation. A request already sent to a provider cannot be withdrawn. The daemon throttles failed unlocks and records successful operation kinds without field values. Clearing the derived key does not guarantee erasure of all heap or swap copies.

The daemon never attaches the Home store to Bot secret lookup. A human can select a saved key for a fixed provider check. The daemon sends it to that provider and returns a status. It never accepts a target URL from a Bot. The desktop receives item metadata, contact details, explicitly requested one-time codes and encrypted exports. Login autofill, payment submission, shell substitution and ACP access to these items are unavailable. A provider or ACP account key is a separate credential entrusted to its runtime.

This separation protects against ordinary model and tool requests. It cannot protect a user who enters secrets into chat, grants control of the desktop, or permits an agent to inspect or modify the credential process, its binaries or its memory. Never run untrusted tools with those privileges. Place them in an isolated execution environment without the daemon's files, desktop session, network credentials or process namespace. A shared-privilege shell or browser with control of the trusted UI falls outside this guarantee.

Private Home flags for provider management, host administration and permission changes delegate those rights to every authenticated device. Docker administration and permissive tool rules can compromise the host. Review [the operator instructions](docs/skydocked-home.md#settings-and-execution-on-home) before enabling them.
