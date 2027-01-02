# Feature map

Every feature a user can reach today, and the command that proves it. A pull request that adds, changes or removes a feature changes its row here.

`npm run lint:rules` fails when a command names a flow, test or check that does not exist, or when an `agentctl` command, an HTTP route or a provider kind is missing from this page.

Run the commands from the repository root, after this setup:

```sh
npm ci && npm run build && npm --prefix app ci && npm --prefix app run build
```

`npm run verify:live` runs all of its flows at once and saves the proof in `artifacts/verify-live/`. The `home` and `cloud` flows need `SKYDOCKED_CLOUD`, the path of a checkout of the private Skydocked-cloud repository. Without it, a full run skips them.

## Daemon

### Skydocked Home

See [local-first desktop parity](local-first.md), [remote deployment parity](home-parity.md), [provider accounts](home-providers.md), [custom agents](home-acp.md) and [host requirements](home-boxes.md).

| Feature | Reached through | Check |
|---|---|---|
| Sync appearance while keeping the local daemon and device settings | Settings, Account, `POST /v1/home/sync/login`, `GET /v1/home/sync`, `PUT /v1/home/sync` | `npx vitest run test/home-sync.test.ts`, `npm run verify:home-parity` |
| List or revoke private sync enrollments with the server stopped | `agentctl home sync-devices`, `agentctl home revoke-sync` | `npx vitest run test/home-sync.test.ts`, `npx vitest run test/cli-completions.test.ts`, `npm run verify:home-parity` |
| Transfer one encrypted read-only chat copy | Settings, Account, `GET /v1/home/sync/history`, `PUT /v1/home/sync/history` | `node --test app/test/home-history.test.mjs`, `npm run verify:home-parity` |
| Continue work in a remote workspace with the first installation off | Settings, Account, `POST /v1/home/login`, `GET /v1/home/account`, `DELETE /v1/home/session` | `npm run verify:live -- home` |
| Check Home capabilities, permission edits and weekly limits | `GET /v1/home/capabilities`, Settings | `npx vitest run test/home-gateway.test.ts` |
| Manage isolated Home Vault items and lock a session | `POST /v1/home/vault` | `npm run verify:live -- home`, `node tools/visual/home-settings.mjs "Home Vault"` |
| Check a host and manage a private computer on Home | Settings, Boxes | `npx vitest run test/bot-computers.test.ts`, `node tools/visual/home-settings.mjs "Home Boxes"` |
| Search providers and name accounts | Settings, Providers | `npm --prefix e2e test -- provider-directory.spec.ts`, `npm run verify:live -- provider-accounts` |
| Review a registry entry or test a custom ACP command | Settings, Providers, Add your own agent | `npm --prefix e2e test -- acp-agent.spec.ts`, `npx vitest run test/acp-agents.test.ts` |
| Sign in or out on a headless computer, or initialize a private test host | `agentctl home login`, `agentctl home status`, `agentctl home logout`, `agentctl home init` | `npx vitest run test/cli-home.test.ts` |
| Load bots and tasks, check for changes and protect newer edits | `GET /v1/home/revision`, `GET /v1/home/profile`, `PUT /v1/home/profile` | `npx vitest run test/home-profile.test.ts` |
| Generate a bot profile picture from a description with OpenAI | `POST /v1/home/avatar` | `npx vitest run test/home-profile.test.ts` |
| Move once, recover an interrupted move and restore a retired Home's local copy | `POST /v1/home/move`, `GET /v1/home/import-capabilities`, `POST /v1/home/import`, `POST /v1/home/cancel`, `agentctl home restore` | `npx vitest run test/home-continuity.test.ts` |
| Keep unsaved changes on this device | Settings, Account, On this device | `node tools/visual/home-settings.mjs "bot changes and drafts stay visible"` |
| Keep a conflicting routine edit open | Routines, Edit | `node tools/visual/home-settings.mjs "a refused edit stays in the routine form"` |

### Sessions and turns

| Feature | Reached through | Check |
|---|---|---|
| Health answer | `GET /v1/health` | `npm run verify:live -- sessions` |
| Create a session | `agentctl new`, `POST /v1/sessions` | `npm run verify:live -- sessions` |
| List sessions and read one | `agentctl sessions`, `GET /v1/sessions`, `GET /v1/sessions/:id` | `npm run verify:live -- sessions` |
| Send a message and follow the turn | `agentctl send`, `POST /v1/sessions/:id/messages` | `npm run verify:live -- sessions` |
| [Parallel requests, targeted replies and Stop in one Bot chat](concurrent-chat.md) | `POST /v1/sessions/:id/messages?concurrent=1` | `npx vitest run test/concurrent-chat.test.ts` |
| A repeated request starts one turn | `POST /v1/sessions/:id/messages` | `npx vitest run test/daemon.test.ts -t "starts a turn once when a client repeats its request"` |
| A Bot's own instructions in its system prompt | `persona` in `POST /v1/sessions/:id/messages` | `npx vitest run test/personas.test.ts -t "give two Bots different system prompts"` |
| A Bot knows the name that the user gave it | `instructionsOf` in `app/src/native/core.ts` | `node tools/visual/saving.mjs "a new Skydocked has one Bot"` |
| Read the event history | `GET /v1/sessions/:id/events` | `npm run verify:live -- sessions` |
| Search the messages of all conversations | `GET /v1/search` | `npx vitest run test/search.test.ts` |
| Watch events live | `agentctl watch`, `GET /v1/stream`, `GET /v1/sessions/:id/stream` | `npm run verify:live -- sessions` |
| Carry the sound of a voice call both ways, also through the iPhone relay | `GET /v1/sessions/:id/call` | `npx vitest run test/live-call.test.ts -t "carries sound both ways"` |
| List the running calls, without one whose connection dropped | `GET /v1/calls` | `npx vitest run test/live-call.test.ts -t "leaves no call behind"` |
| Resume a stream after a lost connection | `Last-Event-ID` header | `npx vitest run test/daemon.test.ts -t "resumes a stream from the last event a client saw"` |
| Sessions survive a restart | `agentd` | `npm run verify:live -- sessions` |
| A crash repeats no side effect | `agentd` | `npx vitest run test/crash-recovery.test.ts` |
| Long conversations are summarized | `compactAtTokens` | `npx vitest run test/daemon.test.ts -t "summarizes a long conversation and drops the old messages from later requests"` |
| A turn has a limit on model calls | `maxModelCallsPerTurn` | `npx vitest run test/daemon.test.ts -t "ends a turn that never stops calling tools"` |

### Point & Chat

| Feature | Reached through | Check |
|---|---|---|
| Check that the chosen model can control a screen before a session starts | `POST /v1/computer-use/check` | `npx vitest run test/computer-use.test.ts` |
| Propose one action for a locally approved screen | `POST /v1/computer-use/plan` | `npx vitest run test/computer-use.test.ts` |
| Ask a question about a screenshot | `POST /v1/point-and-chat` | `npx vitest run test/point-and-chat.test.ts` |
| Neither the screenshot nor the question is stored | `POST /v1/point-and-chat` | `npx vitest run test/point-and-chat.test.ts -t "shows the model the screen, and stores neither the screen nor the question"` |

### Approvals and stop

| Feature | Reached through | Check |
|---|---|---|
| List calls that wait | `agentctl approvals`, `GET /v1/approvals` | `npm run verify:live -- approvals` |
| Approve a call | `agentctl approve`, `POST /v1/sessions/:id/approvals/:callId` | `npm run verify:live -- approvals` |
| Check for conflicts and confirm a Google Calendar event or time change | `POST /v1/sessions/:id/calendar/:callId` | `npx vitest run test/google.test.ts -t "can keep an overlap once"` |
| Set private reminders from chat or the report of a call, track completion and prepare for an event | `POST /v1/sessions/:id/reminders`, `POST /v1/reminders/claim` | `npx vitest run test/reminders.test.ts`, `node --test app/test/reminders.test.mjs` |
| An event without guests is saved without a question when the time is free | `mcp__orbit-calendar__create_event` | `npx vitest run test/google.test.ts -t "is saved without a question when the time is free"` |
| Auto-review judges a routine by its saved instructions | `POST /v1/routines` | `npx vitest run test/unattended-approvals.test.ts -t "shows the reviewer the saved prompt of a routine"` |
| Auto-review stops payments and checks deletion, sharing and publishing even with a broad rule | `GET /v1/approvals` | `npx vitest run test/unattended-approvals.test.ts -t "checks the actual effect even for an apparently safe tool"` |
| A routine proposes a Bot, and the user decides | `create_bot` | `npx vitest run test/unattended-approvals.test.ts -t "lets a routine propose a bot but never create one alone"` |
| Deny a call with a note | `agentctl deny`, `POST /v1/sessions/:id/approvals/:callId` | `npm run verify:live -- approvals` |
| Two clients approve, the call runs once | `POST /v1/sessions/:id/approvals/:callId` | `npx vitest run test/approval-gate.test.ts -t "runs a call once when two clients approve it at the same time"` |
| An approval survives a restart | `agentd` | `npx vitest run test/crash-recovery.test.ts -t "keeps waiting for an approval it was waiting for, and runs the call once"` |
| Stop a running tool call | `POST /v1/sessions/:id/stop` | `npm run verify:live -- stop` |
| Stop a call that waits for approval | `POST /v1/sessions/:id/stop` | `npm run verify:live -- stop` |
| Stop a model call | `POST /v1/sessions/:id/stop` | `npx vitest run test/stop-control.test.ts -t "ends a turn during a model call, and the session answers the next message"` |
| Stop kills the command and its children | `POST /v1/sessions/:id/stop` | `npx vitest run test/stop-control.test.ts -t "kills the running command and everything it started, and runs no later call"` |

### Question cards

| Feature | Reached through | Check |
|---|---|---|
| A Bot asks on a card with buttons | `ask_question` | `npm run verify:live -- question-cards` |
| Read the cards of a session | `GET /v1/sessions/:id/question-cards` | `npm run verify:live -- question-cards` |
| Answer or skip a card in the chat | `POST /v1/sessions/:id/question-cards/:callId` | `npm run verify:live -- question-cards` |
| An answer that does not fit the card is refused | `POST /v1/sessions/:id/question-cards/:callId` | `npx vitest run test/question-cards.test.ts -t "refuses"` |
| Two devices answer, the Bot goes on once | `POST /v1/sessions/:id/question-cards/:callId` | `npx vitest run test/question-cards.test.ts -t "records one answer and starts one turn when two devices send at the same time"` |
| Cards survive a restart | `agentd` | `npx vitest run test/question-cards.test.ts -t "keeps pending, answered and dismissed cards after agentd restarts"` |

### Tool rules and approval history

| Feature | Reached through | Check |
|---|---|---|
| Read and save permission settings | `GET /v1/permissions`, `PUT /v1/permissions`, Settings, Permissions | `npx vitest run test/permissions.test.ts -t "saves rules, enforces them in the daemon"` |
| List tools with their default and rule | `GET /v1/tools` | `npx vitest run test/tool-policy.test.ts -t "keeps the default for a tool without a rule"` |
| Review a tool without showing a card | `PUT /v1/permissions` | `npx vitest run test/permissions.test.ts -t "uses a separate tool-free review"` |
| Ask before a safe tool | `PUT /v1/permissions` | `npx vitest run test/tool-policy.test.ts -t "ask shows a card for a tool that is safe by default"` |
| Deny a tool, and deny wins | `PUT /v1/tools/:name/rule` | `npx vitest run test/tool-policy.test.ts -t "deny"` |
| Review network commands in app chats | `run_command_with_network` | `npx vitest run test/approval-gate.test.ts` |
| Clear a rule | `DELETE /v1/tools/:name/rule`, Settings, Permissions | `npx vitest run test/tool-policy.test.ts -t "clears a rule"` |
| Rules survive a restart | `agentd` | `npx vitest run test/tool-policy.test.ts -t "keeps only denials when the daemon restarts"` |
| Export the approval history as CSV or JSON | `GET /v1/approvals/history`, Settings, Permissions | `npx vitest run test/tool-policy.test.ts -t "exports the history as JSON and CSV without secrets"` |

### Tools

| Feature | Reached through | Check |
|---|---|---|
| List files in the workspace | `list_files` | `npm run verify:live -- sessions` |
| Read a file in the workspace | `read_file` | `npx vitest run test/confinement.test.ts -t "allows ordinary paths, links inside the workspace and URLs"` |
| Look up exact text in a long file | `read_file` with `containing` | `npx vitest run test/token-use.test.ts -t "returns every matching line"` |
| Write a file after approval | `write_file` | `npm run verify:live -- approvals` |
| File tools cannot leave the workspace | `read_file`, `write_file`, `list_files` | `npx vitest run test/confinement.test.ts -t "refuses paths that leave the workspace, before anyone is asked to approve them"` |
| Run a command after approval | `run_command` | `npx vitest run test/end-to-end.test.ts -t "runs the whole product through agentctl"` |
| A command sees and writes only the workspace | `run_command` | `npx vitest run test/confinement.test.ts -t "hides every file outside the workspace, however the command names it"`, `npx vitest run test/confinement.test.ts -t "writes only to the workspace and a private /tmp"`, on Windows `npx vitest run test/windows-sandbox.test.ts` |
| A command has a time limit | `commandTimeoutMs` | `npx vitest run test/confinement.test.ts -t "kills everything a command started when it times out, including children in their own session"` |
| Review an address before opening it, only on the public internet | `browser_open` | `npm run verify:live -- browser` |
| Read, click, and fill in a page | `browser_read`, `browser_click`, `browser_type` | `npx vitest run test/browser.test.ts -t "fills in a form"` |
| A click must match what was approved | `browser_click` | `npx vitest run test/browser.test.ts -t "refuses a click when the label, the site or the page is not what the user approved"` |
| Typed text goes only into the approved field | `browser_type` | `npx vitest run test/browser.test.ts -t "types and presses Enter only in the approved field"` |
| Bots do not share sign-ins | `browser_open` | `npx vitest run test/browser.test.ts -t "keeps the sign-in of a Bot from other Bots, and shares one Chromium"` |
| Sign in with a saved login, which the Bot never sees | `browser_sign_in` | `npx vitest run test/browser-person.test.ts -t "fill in the page after approval, and the password reaches only the site"` |
| Take a picture of the page | `browser_screenshot` | `npx vitest run test/browser-person.test.ts -t "reaches the model as a picture, without asking the user"` |
| Download a browser for the Bots, without a restart, and recover from a failed download | **Bot details** > **Browser**, `GET /v1/browser/setup`, `POST /v1/browser/setup` | `npm run verify:browser`, `npx vitest run test/managed-chrome.test.ts` |
| Keep that browser up to date, and keep the old version if the new one does not start | `agentd`, once a day | `npx vitest run test/managed-chrome.test.ts -t "updates to a newer version"` |
| The browser runs only while it is used | `browser.idleMs` | `npx vitest run test/browser.test.ts -t "starts with the first page, stops when idle, and stops with agentd"` |
| Tools of MCP servers | `mcpServers` | `npm run verify:live -- stop` |
| Review connected reads even when marked safe | `safeTools` | `npx vitest run test/connectors.test.ts -t "reviews a connected read even if the user marked it safe"` |

### Boxes in your own cloud

| Feature | Reached through | Check |
|---|---|---|
| See every box, its state and why a cloud cannot be reached | `GET /v1/byo-boxes` | `npm run verify:live -- byo-boxes`, `npx vitest run test/byo-boxes.test.ts -t "shows why the cloud cannot be reached, without the token"` |
| Save, replace and remove the API token of a cloud | `PUT /v1/byo-boxes/:cloud/token`, `DELETE /v1/byo-boxes/:cloud/token` | `npm run verify:live -- byo-boxes`, `npx vitest run test/byo-boxes.test.ts -t "keeps the last known token when a new one is refused"` |
| Create a box on Fly.io that sleeps when idle | `POST /v1/byo-boxes/:cloud/boxes` | `npx vitest run test/byo-boxes.test.ts -t "is asked for a Machine that sleeps when idle, wakes on a request and keeps its data on a volume"` |
| Create a box on Hetzner that only the tailnet reaches | `POST /v1/byo-boxes/:cloud/boxes` | `npx vitest run test/byo-boxes.test.ts -t "is asked for a Debian 13 server that nobody can reach from the internet, and that sets itself up"` |
| Create nothing when a cloud cannot download the image | `byoBoxImage` | `npx vitest run test/byo-boxes.test.ts -t "is not created when a cloud server cannot download the image"`, `npx vitest run test/byo-boxes.test.ts` |
| Start the published image on Fly.io, run commands in its sandbox and keep the files of the user | `byoBoxImage` | `npx vitest run test/box-image-live.test.ts` |
| Start and stop a box | `POST /v1/byo-boxes/:cloud/boxes/:box/start`, `POST /v1/byo-boxes/:cloud/boxes/:box/stop` | `npm run verify:live -- byo-boxes`, `npx vitest run test/byo-boxes.test.ts -t "can be started, stopped and destroyed twice"` |
| Open the desktop of a box, and connect a phone | `POST /v1/byo-boxes/:cloud/boxes/:box/connect` | `npx vitest run test/byo-boxes.test.ts -t "gives a link with a ticket that the bridge of the box accepts, and an address and token for the phone"` |
| Destroy a box and its files | `DELETE /v1/byo-boxes/:cloud/boxes/:box` | `npm run verify:live -- byo-boxes`, `npx vitest run test/byo-boxes.test.ts -t "is created, stopped, started and destroyed"` |
| Cloud tokens stay private | `agentd` | `npx vitest run test/byo-boxes.test.ts -t "keeps every token out of answers, logs and readable files, from the first save to the end"` |

### Connectors

| Feature | Reached through | Check |
|---|---|---|
| Connect a local server or a remote one | `POST /v1/connectors` | `npm run verify:live -- connectors`, `npx vitest run test/connectors.test.ts -t "reaches a remote server, lists its tools and runs one from chat"` |
| Presets for GitHub, Google Workspace, Vercel, and Tailscale | `GET /v1/connectors`, `POST /v1/connectors` | `npx vitest run test/connector-accounts.test.ts`, `npx vitest run test/connectors.test.ts -t "build the server of each provider"`, `npx vitest run test/connectors.test.ts -t "connect with the values that the user gives"` |
| Use the sign-in of `gh` or `vercel` | `GET /v1/connectors/cli/:program`, `POST /v1/connectors` | `npm run verify:live -- connectors`, `npx vitest run test/connector-accounts.test.ts -t "reports the sign-in of every tool, and never its token"` |
| Connect Tailscale in the browser, as a device of its own | `POST /v1/connectors/:name/login` | `npm run verify:live -- tailscale`, `npx vitest run test/tailnet.test.ts -t "connects through one page in the browser, with no key"` |
| Sign in to a Tailscale account again | `POST /v1/connectors/:name/accounts/:id/login` | `npx vitest run test/tailnet.test.ts -t "signs in again on a new page when Tailscale signed it out"` |
| Use several tailnets, and choose the default | `PATCH /v1/connectors/:name` | `npm run verify:live -- tailscale`, `npx vitest run test/tailnet.test.ts -t "connect next to the first one, and any of them can be the default"` |
| Remove a Tailscale account and its keys | `DELETE /v1/connectors/:name/accounts/:id` | `npm run verify:live -- tailscale`, `npx vitest run test/tailnet.test.ts -t "sign out of the tailnet and lose their state when they are removed"` |
| Tools for the devices of a tailnet | `agentd` | `npm run verify:live -- tailscale`, `npx vitest run test/tailnet.test.ts -t "answer from the device of Skydocked, and give only the fields that they name"` |
| Connect again after a failure | `POST /v1/connectors/:name/reconnect` | `npm run verify:live -- connectors`, `npx vitest run test/connector-accounts.test.ts -t "is refused for a connector that is off or unknown, and a token for one that uses none"` |
| Replace a token that a service refuses | `PATCH /v1/connectors/:name` | `npm run verify:live -- connectors` |
| See the status and the number of tools | `GET /v1/connectors` | `npm run verify:live -- connectors`, `npx vitest run test/connectors.test.ts -t "reports a server that it cannot reach or start, and keeps running"` |
| Check a connector's health and how long it takes to answer | `POST /v1/connectors/:name/check` | `npx vitest run test/connector-health.test.ts -t "measures how long a check takes and when it ran"`, `npx vitest run test/connector-health.test.ts -t "asks the server once when checks overlap or repeat within seconds"`, `npx vitest run test/connector-health.test.ts -t "shows the error and no latency when a check finds the server down"`, `npx vitest run test/connector-health.test.ts -t "refuses to check a connector that is turned off"` |
| See why a reconnect failed, and measure again once it is back | `POST /v1/connectors/:name/reconnect`, `POST /v1/connectors/:name/check` | `npx vitest run test/connector-health.test.ts -t "shows why a reconnect failed while the server is down, and measures again once it is back"` |
| See the recent tool errors of a connector, without keys | `GET /v1/connectors` | `npx vitest run test/connector-health.test.ts -t "keeps a short list of the newest tool errors, newest first"`, `npx vitest run test/connector-health.test.ts -t "keeps keys out of the tool-error log and cuts long messages"` |
| Sign in with OAuth | `POST /v1/connectors/:name/login`, `GET /oauth/callback` | `npx vitest run test/connectors.test.ts -t "registers, signs in through the browser callback and connects"` |
| Paste the address of a sign-in | `POST /v1/connectors/:name/login/code` | `npx vitest run test/connectors.test.ts -t "finishes from a pasted address when the browser cannot reach the daemon"` |
| Finish a sign-in through Home without pasting | `POST /v1/connectors/:name/login` with `callbackPort` | `npx vitest run test/home-apps.test.ts -t "signs in to an app from another computer"` |
| Cancel a sign-in | `POST /v1/connectors/:name/login/cancel` | `npx vitest run test/connectors.test.ts -t "refuses a callback after the sign-in is cancelled or the connector is removed"` |
| A sign-in renews itself, or asks again | `agentd` | `npx vitest run test/connectors.test.ts -t "renews an access token before it expires"`, `npx vitest run test/connectors.test.ts -t "asks for a new sign-in when the server refuses to renew the old one"` |
| Connect the listed apps from a device that is signed in to Home | `GET /v1/connectors`, `POST /v1/connectors` | `npx vitest run test/home-apps.test.ts -t "lists the same apps as the daemon does directly"`, `npx vitest run test/home-apps.test.ts -t "starts no program for a new custom server"` |
| Turn a connector off and on | `PATCH /v1/connectors/:name` | `npm run verify:live -- connectors`, `npx vitest run test/connectors.test.ts -t "stops the server and takes its tools away when the user turns it off, and brings them back"` |
| Review connector reads even with a legacy safe flag | `PATCH /v1/connectors/:name` | `npm run verify:live -- connectors`, `npx vitest run test/connectors.test.ts -t "refuses to mark a tool safe when its server does not list it as read-only"`, `npx vitest run test/connectors.test.ts -t "does not run a safe tool that stopped being listed as read-only while the server was reconnecting"` |
| Disconnect | `DELETE /v1/connectors/:name` | `npm run verify:live -- connectors`, `npx vitest run test/connectors.test.ts -t "stops the server and deletes its secrets when the user disconnects it"` |
| Connect several Google accounts to each service, and remove them | `GET /v1/google`, `POST /v1/google/login`, `DELETE /v1/google/:service/accounts/:account`, `GET /callback` | `npx vitest run test/google.test.ts -t "lists the accounts of each service on their own, and removes them one by one"` |
| Connect one or all Google apps with Skydocked’s packaged Desktop client | `POST /v1/google/login`, `GET /callback` | `npx vitest run test/gmail-desktop.test.ts`, `npx vitest run test/google-workspace.test.ts` |
| Rename a Google account across apps | `PUT /v1/google/accounts/:account/nickname` | `npx vitest run test/google.test.ts -t "persists identity nicknames"` |
| Uninstall one Google app for every local account | `DELETE /v1/google/:service` | `npx vitest run test/google.test.ts -t "uninstalls every Gmail account"` |
| Choose a default account for each Google app and keep it across restarts | `PUT /v1/google/:service/default` | `npx vitest run test/google.test.ts` |
| One Google sign-in for all services of an account | `POST /v1/google/login` | `npx vitest run test/google.test.ts -t "goes on to a sign-in for every service when Google does not merge the scopes"` |
| Paste the address of a Google sign-in | `POST /v1/google/login/code` | `npx vitest run test/home-apps.test.ts -t "signs in to Google from another computer"` |
| Finish a Google sign-in through Home without pasting | `POST /v1/google/login` with `callbackPort` | `npx vitest run test/home-apps.test.ts -t "sends the browser of both Google steps to the port of the app"` |
| Cancel a Google sign-in | `POST /v1/google/login/cancel` | `npx vitest run test/google.test.ts -t "forgets a sign-in that the user cancels, and says so when Google refuses one"` |
| Google tokens renew themselves, or ask for Reconnect | `agentd` | `npx vitest run test/google.test.ts -t "sends one renewal for calls that arrive together"`, `npx vitest run test/google.test.ts -t "asks for a new sign-in while the keychain does not return the token, and recovers when it does"` |
| Gmail, Calendar, Sheets, Docs, Sites, Drive, Tasks, Slides, and Contacts tools | `mcp__orbit-<service>__<tool>` | `npx vitest run test/google-tools.test.ts` |
| Connect several Slack workspaces, replace their tokens, and remove them | `GET /v1/slack`, `POST /v1/slack/workspaces`, `DELETE /v1/slack/workspaces/:team` | `npm run verify:live -- slack`, `npx vitest run test/slack.test.ts -t "connects several workspaces, shares the link of one app, and removes them one by one"` |
| Slack events over Socket Mode, which reconnects by itself | `agentd` | `npm run verify:live -- slack`, `npx vitest run test/slack.test.ts -t "opens a new link when Slack asks for one, and loses no event in between"`, `npx vitest run test/slack.test.ts -t "comes back when the link breaks or goes silent, and stops when Slack refuses the token"` |
| Slack events over the Events API, only with a valid signature | `POST /slack/events` | `npx vitest run test/slack.test.ts -t "answers the check of the address, and starts a routine from a signed event"`, `npx vitest run test/slack.test.ts -t "refuses a request with a wrong signature, an old one, and one for a workspace that uses Socket Mode"` |
| A Slack event starts a routine, after a local filter | `POST /v1/slack/triggers`, `PATCH /v1/slack/triggers/:id`, `DELETE /v1/slack/triggers/:id` | `npm run verify:live -- slack`, `npx vitest run test/slack-triggers.test.ts`, `npx vitest run test/slack-queue.test.ts`, `npx vitest run test/slack-source.test.ts` |
| Skydocked never reacts to its own Slack messages | `agentd` | `npx vitest run test/slack-triggers.test.ts -t "wakes no model for an event that does not match, or that Skydocked posted"`, `npx vitest run test/slack-source.test.ts -t "never passes on what Skydocked itself posted, in any connected workspace"` |
| Slack tools that ask before they read or post | `mcp__orbit-slack__<tool>` | `npm run verify:live -- slack`, `npx vitest run test/slack.test.ts -t "shows the draft and posts nothing until the user approves it"`, `npx vitest run test/slack.test.ts -t "reads and searches a channel once the user approves"` |
| A routine posts its reply to a Slack channel that its instructions name | `PUT /v1/slack/workspaces/:team/delivery` | `npm run verify:live -- slack`, `npx vitest run test/slack.test.ts -t "delivers the reply of a routine once, and only to a channel that its instructions and the list name"`, `npx vitest run test/slack.test.ts -t "takes no delivery line from the text of an event"` |
| Slack tokens stay in the keychain | `keychain/`, Secret Service | `npm run verify:live -- slack`, `npx vitest run test/slack.test.ts -t "keeps tokens only in the keychain, and out of files, answers and logs"` |
| Keys and tokens stay private | `secrets.json` | `npx vitest run test/connectors.test.ts -t "keeps every key and token out of responses, events and logs, and in a file that only the owner can read"` |

### Calls

| Feature | Reached through | Check |
|---|---|---|
| Record a call by asking, with no click in Skydocked, and get the report in that chat | Bot chat, `POST /v1/sessions/:id/messages`, `POST /v1/meetings/recorder/claim` | `npx vitest run test/recordings.test.ts -t "from a typed link to a report"` |
| Only the user’s own typed words start a recording | `src/meet/commands.ts`, `join_meeting` | `npx vitest run test/meeting-commands.test.ts`, `npx vitest run test/recordings.test.ts -t "does not let a page"` |
| Take the call from the calendar when the message has no link | Bot chat | `npx vitest run test/meeting-calendar.test.ts` |
| Obey a rule that never allows recording | `join_meeting`, **Settings > Permissions** | `npx vitest run test/recordings.test.ts -t "never allow"` |
| Say in the chat why a recording did not start | Bot chat, `POST /v1/meetings/:id/fail` | `npx vitest run test/recordings.test.ts -t "says that the app is closed"` |
| Mute, stop and catch up with messages or in the header | Bot chat, **Recording**, `POST /v1/meetings/:id/mute`, `POST /v1/meetings/:id/stop`, `control_meeting` | `npx vitest run test/recordings.test.ts -t "mutes, catches up and stops"` |
| Keep a call on this computer, away from every model | Bot chat, **Recording**, **Settings > Meetings**, `POST /v1/meetings/:id/local`, `PUT /v1/meetings/settings` | `npx vitest run test/recordings.test.ts -t "stays on this computer"` |
| Hear the browser and the microphone, and end with the call | Desktop app, `POST /v1/meetings/:id/begin`, `POST /v1/meetings/:id/captions`, `POST /v1/meetings/:id/finish` | `cargo test --test recording` in src-tauri |
| Minutes, owners and lost notes are checked by code | `src/meet/report.ts` | `npx vitest run test/meeting-report.test.ts` |
| Try a failed report again | Chat card, `POST /v1/meetings/:id/report` | `npx vitest run test/recordings.test.ts -t "tries again on request"` |
| Read or delete a recorded call | Chat card, **Settings > Meetings**, `read_meeting_notes`, `GET /v1/meetings`, `GET /v1/meetings/:id`, `DELETE /v1/meetings/:id` | `npx vitest run test/recordings.test.ts -t "goes with its meeting"` |
| Remove a Google profile from when Bots joined calls | **Settings > Meetings**, `DELETE /v1/meetings/profiles/:id` | `npx vitest run test/recordings.test.ts -t "lists and removes the Google profiles"` |
| Score the notes against test meetings | `scripts/meeting-notes/evaluate.mjs` | `node scripts/meeting-notes/ami.mjs` |

### Boxes

| Feature | Reached through | Check |
|---|---|---|
| Attach a Docker host, and see why one does not answer | `POST /v1/boxes/hosts`, `GET /v1/boxes` | `npm run verify:live -- boxes`, `npx vitest run test/boxes.test.ts -t "refuses a host that does not answer, a second host with one name, and names that are paths"` |
| Hosts survive a restart, and one that is off hides no other | `GET /v1/boxes` | `npx vitest run test/boxes.test.ts -t "remembers its hosts after a restart, and shows one that is off without hiding the others"` |
| Create a box | `POST /v1/boxes/hosts/:host/boxes` | `npm run verify:live -- boxes`, `npx vitest run test/boxes.test.ts -t "gives a box no capability, its own volumes and a network where boxes cannot reach each other"` |
| Read one box | `GET /v1/boxes/hosts/:host/boxes/:box` | `npx vitest run test/boxes.test.ts -t "attaches a host, runs a box through its life, and detaches the host"` |
| Stop and start a box | `POST /v1/boxes/hosts/:host/boxes/:box/stop`, `POST /v1/boxes/hosts/:host/boxes/:box/start` | `npm run verify:live -- boxes` |
| Open the desktop of a box, through `ssh` when the host is remote | `POST /v1/boxes/hosts/:host/boxes/:box/connect` | `npm run verify:live -- boxes`, `npx vitest run test/boxes.test.ts -t "leads the desktop address through ssh to the port of the box"` |
| Give a phone the address of a box | `POST /v1/boxes/hosts/:host/boxes/:box/connect` | `npx vitest run test/boxes.test.ts -t "publishes a box to the host alone unless the host names its Tailscale address"` |
| Use hosts on your network from a managed Home | `GET /v1/boxes/network`, `agentctl home network` | `npx vitest run test/home-network.test.ts` |
| Find Docker, VirtualBox and Hyper-V on this computer | `GET /v1/boxes/discovery` | `npm run verify:live -- boxes` |
| Try a host before it is saved | `POST /v1/boxes/hosts/check` | `npm run verify:live -- boxes` |
| Trust the certificate of a home server | `POST /v1/boxes/hosts/check` | `npx vitest run test/server-vm.test.ts -t "sends no secret to a server with an unknown certificate, and accepts exactly the one that the user trusted"` |
| Replace the token of a host | `POST /v1/boxes/hosts` | `npx vitest run test/bot-computers.test.ts -t "keeps the token in the keychain only, and takes a new one when the same host is added again"` |
| Set up a computer with its image, and see why that failed | `POST /v1/boxes/hosts/:host/provision` | `npm run verify:live -- boxes`, `npx vitest run test/bot-computers.test.ts -t "setting up a computer in Docker"` |
| Make a VM for a computer, and go on after a restart | `POST /v1/boxes/hosts/:host/provision` | `npx vitest run test/vm-provider.test.ts` |
| Choose the default computer, and the computer of a Bot | `GET /v1/boxes/placement`, `PUT /v1/boxes/placement/default`, `PUT /v1/boxes/placement/bots/:bot` | `npm run verify:live -- boxes`, `npx vitest run test/bot-computers.test.ts -t "who may use a computer"` |
| Open the screen of one Bot | `POST /v1/boxes/placement/bots/:bot/screen` | `npm run verify:live -- boxes` |
| A Bot reads, writes, runs commands and browses in its box only | `POST /v1/box/calls`, `POST /v1/box/file-version`, `PUT /v1/box/files` | `npx vitest run test/bot-computers.test.ts -t "the computer of a Bot"`, `npx vitest run test/bot-computers-live.test.ts` |
| Delete the selected box and its files, refusing stale or name-only requests | `DELETE /v1/boxes/hosts/:host/boxes/:box/instances/:instance`, `DELETE /v1/boxes/hosts/:host/boxes/:box` | `npm run verify:live -- boxes`, `npx vitest run test/boxes.test.ts -t "refuses a stale confirmation even when the replacement predates the first delete lookup"` |
| Detach a host | `DELETE /v1/boxes/hosts/:host` | `npm run verify:live -- boxes` |

### Skydocked Cloud

| Feature | Reached through | Check |
|---|---|---|
| Sign in, see the plan and the boxes, choose a plan, manage billing, and create, open, restart or delete a box | `GET /v1/cloud`, `POST /v1/cloud` | `npm run verify:live -- cloud`, `npx vitest run test/cloud.test.ts` |

### Vault

| Feature | Reached through | Check |
|---|---|---|
| Save, edit and delete API keys, logins, contacts and cards | `GET /v1/vault`, `POST /v1/vault/entries`, `PATCH /v1/vault/entries/:id`, `DELETE /v1/vault/entries/:id`, Settings, Vault | `npx vitest run test/vault.test.ts -t "adds, lists, edits and deletes an entry of every category"` |
| Lock Vault and Website Logins across restarts | `PUT /v1/vault/lock` | `npm run verify:live -- vault`, `npx vitest run test/vault.test.ts -t "keeps the lock after restart"` |
| Block secret references in tool arguments | `agentd` | `npx vitest run test/vault.test.ts -t "never sends a Vault value to a file"` |
| Bots see what is saved, without the secrets | `vault_list` | `npx vitest run test/vault.test.ts -t "lists entries for a Bot with field names and no secret"` |
| The current 2FA code of a login | `GET /v1/vault/entries/:id/code` | `npm run verify:live -- vault`, `npx vitest run test/vault-parsing.test.ts -t "match RFC 6238"` |
| Test a key with its provider | `POST /v1/vault/entries/:id/test` | `npx vitest run test/vault.test.ts -t "once, with the key only in a header"` |
| Import a `.env` file, or an export of 1Password, Bitwarden or Chrome | `POST /v1/vault/import/preview`, `POST /v1/vault/import` | `npm run verify:live -- vault`, `npx vitest run test/vault-parsing.test.ts` |
| Encrypted backup, and restore on another computer | `POST /v1/vault/backup`, `POST /v1/vault/restore` | `npm run verify:live -- vault`, `npx vitest run test/vault.test.ts -t "refuses a wrong passphrase"` |
| Secrets in `secrets.json` move to the Vault | `agentd` | `npx vitest run test/vault.test.ts -t "preserves moved API keys across restarts and keeps provider credentials separate"` |
| Secrets of the Vault stay out of the model, storage, API and logs | `agentd` | `npx vitest run test/vault.test.ts -t "keeps every secret out of the model"` |

### Workspace files

| Feature | Reached through | Check |
|---|---|---|
| List the files in the workspace | `GET /v1/library` | `npx vitest run test/library.test.ts -t "lists the files in every folder with their type, size and time, newest first"`, `npx vitest run test/library.test.ts -t "leaves out links, hidden files and installed packages"`, `npx vitest run test/library.test.ts -t "stops at its limits and says so"` |
| Preview text or an image | `GET /v1/library/preview` | `npx vitest run test/library.test.ts -t "previews text and images"`, `npx vitest run test/library.test.ts -t "bounds a preview and says why there is none"` |
| Show a video thumbnail and duration | `GET /v1/library/thumbnail` | `npx vitest run test/library.test.ts` |
| Read a whole file | `GET /v1/library/content` | `npx vitest run test/library.test.ts -t "sends the whole content of a file that is too large to preview"`, `npx vitest run test/library.test.ts -t "fails the transfer of a file that is cut short, and leaves out what is added meanwhile"` |
| Attach any file of 1 to 100,000,000 bytes to a message | `PUT /v1/attachments` with a URL-encoded `name` query parameter and raw bytes. Older clients use `POST /v1/attachments` with Base64 for files up to 10,000,000 bytes. | `npx vitest run test/attachments.test.ts` |
| Delete a file | `DELETE /v1/library` | `npx vitest run test/library.test.ts -t "deletes one file and nothing else"`, `npx vitest run test/library.test.ts -t "does not delete what is not a regular file"` |
| No route reaches outside the workspace | `/v1/library` | `npx vitest run test/library.test.ts -t "refuses every path that leaves the workspace, goes through a link or is a folder"`, `npx vitest run test/library.test.ts -t "never lists a file from outside while a folder is swapped for a link"` |

### Memories

| Feature | Reached through | Check |
|---|---|---|
| Save a fact after approval | `memory_write`, `remember` | `npm run verify:live -- memory` |
| Delete a fact after approval | `memory_forget` | `npx vitest run test/memory.test.ts -t "writes and forgets only after approval"` |
| Search memory from a chat | `memory_recall` | `npx vitest run test/memory.test.ts -t "writes and forgets only after approval"` |
| Refuse a secret as a fact | `memory_write`, `POST /v1/memories` | `npx vitest run test/memory.test.ts -t "refuses a secret or an unknown fact"` |
| Another session recalls the fact | `agentctl send` | `npm run verify:live -- memory` |
| List memories | `agentctl memory list`, `GET /v1/memories` | `npm run verify:live -- memory` |
| Add a memory | `agentctl memory add`, `POST /v1/memories` | `npm run verify:live -- memory` |
| Search memories | `agentctl memory search`, `GET /v1/memories` | `npm run verify:live -- memory` |
| Remove a memory | `agentctl memory remove`, `DELETE /v1/memories/:id` | `npm run verify:live -- memory` |
| A fact a Bot saves stays with that Bot | `memory_write`, `memory_recall`, `memory_forget` | `npx vitest run test/personas.test.ts -t "keep a fact a Bot saves to that Bot"` |
| Share a fact with every Bot, without a card | `memory_write` with `share` | `npm run verify:live -- memory`, `npx vitest run test/memory-sharing.test.ts -t "shares an ordinary fact without a card"` |
| Ask before sharing a health, money or legal fact | `memory_write` with `share` | `npx vitest run test/memory-sharing.test.ts -t "sharing a fact"`, `npx vitest run test/memory-sharing.test.ts -t "asking the user"` |
| Keep a refused, private or doubtful fact with its Bot | `memory_write` with `share` | `npx vitest run test/memory-sharing.test.ts -t "keeps a refused fact"`, `npx vitest run test/memory-sharing.test.ts -t "a request to keep something private"` |
| Score the sharing checks with a real model | `npm run eval:memory` | `npm run eval:memory -- claude-haiku-5-5 development` |
| Settle facts that disagree, and keep a history | `memory_write`, `POST /v1/memories` | `npx vitest run test/memory-history.test.ts -t "facts that disagree"` |
| Take back a shared fact | `POST /v1/memories/undo-share`, `POST /v1/memories/:id/private` | `npx vitest run test/memory-history.test.ts -t "taking a share back"` |
| List where facts came from, and earlier facts | `GET /v1/memories/sources` | `npx vitest run test/memory-sharing.test.ts -t "other places a fact can come from"` |
| Check each source against the database | `npm run check:memory` | `npx vitest run test/memory-sharing.test.ts -t "finds a broken link"` |
| Ask one question about the chat behind a fact | `memory_look_up` | `npx vitest run test/memory-sharing.test.ts -t "reading the original chat"` |
| Edit a fact and keep its sources | `PATCH /v1/memories/:id` | `npx vitest run test/memory-history.test.ts -t "edits the words in place"` |

### Voice

| Feature | Reached through | Check |
|---|---|---|
| Shared dictionary | `GET /v1/dictionary`, `POST /v1/dictionary`, `DELETE /v1/dictionary/:word` | `npm run verify:live -- voice` |
| Refuse a secret as a dictionary word | `POST /v1/dictionary` | `npx vitest run test/voice.test.ts -t "refuses secrets, empty words and too many words"` |
| Speak each sentence of a call while the model writes, and keep the words out of the chat | `POST /v1/sessions/:id/voice-calls`, `POST /v1/voice-calls/:call/turns` | `npx vitest run test/voice-calls.test.ts` |
| Carry a call into later messages and calls, also after a crash or a failed report | `GET /v1/voice-calls/:call/report` | `npx vitest run test/voice-calls.test.ts -t "knows the chat"` |
| Finish what the caller asked for after the call ends, and give the chat the full result | `POST /v1/voice-calls/:call/end` | `npx vitest run test/voice-calls.test.ts -t "outlives its call"` |
| Answer a question on a call while a tool runs or an approval card waits | `POST /v1/voice-calls/:call/turns` with `aside` | `npx vitest run test/voice-calls.test.ts -t "never lets a question on the side"` |
| Check the selected model before starting a voice call | `POST /v1/voice/preflight` | `npx vitest run test/offline-call.test.ts` |
| Prepare a cleanup while the person dictates | `POST /v1/voice/cleanup/prepare` | `npm run verify:live -- voice` |
| Clean up a transcript | `POST /v1/voice/cleanup` | `npm run verify:live -- voice` |
| Keep the sample of a hosted voice, so it is paid for once | `POST /v1/voice/sample` | `npx vitest run test/voice.test.ts -t "pays for the sample of a voice once"` |
| List the voices of an xAI or ElevenLabs account | `GET /v1/voice/voices` | `npx vitest run test/voice.test.ts -t "lists the voices of each account"` |
| Read text aloud with xAI, Gemini, ElevenLabs or Deepgram | `POST /v1/voice/speech` | `npm run verify:live -- voice`, `npx vitest run test/voice.test.ts` |

### Skills

| Feature | Reached through | Check |
|---|---|---|
| Connect Obsidian, which turns on its seven skills, and disconnect it | `PUT /v1/skill-bundles/obsidian` | `npx vitest run test/obsidian.test.ts` |
| Save a skill from a file | `agentctl skill save`, `PUT /v1/skills/:slug` | `npm run verify:live -- skills` |
| List skills | `agentctl skill list`, `GET /v1/skills`, `skill_list` | `npm run verify:live -- skills` |
| Read a skill | `agentctl skill show`, `GET /v1/skills/:slug` | `npm run verify:live -- skills` |
| Remove a skill | `agentctl skill remove`, `DELETE /v1/skills/:slug` | `npm run verify:live -- skills` |
| Create a skill without replacing one | `POST /v1/skills` | `npx vitest run test/skills.test.ts -t "creates, reads, replaces and deletes a skill"` |
| A new session knows each skill, and reads one when it needs it | `skill_load` | `npm run verify:live -- skills` |
| A skill picked in a menu is read before the first model call | `POST /v1/sessions/:id/messages?skill=` | `npx vitest run test/token-use.test.ts -t "is in the first request, whole and once"` |
| Let every Bot use the skills of every CLI provider without an approval | `GET /v1/pulled-skills`, `agentctl skill pulled` | `npx vitest run test/provider-skills.test.ts` |
| Find new provider skills while the daemon runs | `agentctl skill refresh`, `POST /v1/pulled-skills/refresh` | `npm run verify:live -- skills` |
| Read a provider skill | `agentctl skill review`, `GET /v1/pulled-skills/:id` | `npx vitest run test/provider-skills.test.ts -t "shows everything a bot can read"` |
| Turn a provider skill on or off, or limit it to some Bots | `agentctl skill on`, `agentctl skill off`, `POST /v1/pulled-skills/access` | `npm run verify:live -- skills`, `npx vitest run test/skill-access.test.ts` |
| Tell an older app or `agentctl` where the switches are when it approves or rejects a skill | `POST /v1/pulled-skills/:id/decision` | `npm run verify:live -- skills` |
| A provider skill that changed is live after a refresh, and one that is off stays off | `GET /v1/pulled-skills` | `npm run verify:live -- skills` |
| File each provider skill in a category with a short summary | `GET /v1/pulled-skills` | `npx vitest run test/skill-access.test.ts` |
| A saved skill wins over a provider skill with the same slug | `skill_load`, `GET /v1/skills` | `npm run verify:live -- skills` |
| The assistant saves and deletes a skill after approval | `skill_save`, `skill_delete` | `npm run verify:live -- skills` |
| A skill cannot reach files outside its folder | `skill_load`, `skill_save` | `npx vitest run test/skills.test.ts -t "never follows a link or a path out of a skill"`, `npx vitest run test/skills.test.ts -t "does not write through a linked SKILL.md"` |
| The list of skills in the prompt stays small | `agentctl send` | `npx vitest run test/skills.test.ts -t "keeps the catalog small"` |

### Cron

| Feature | Reached through | Check |
|---|---|---|
| Add a job with a time zone | `agentctl cron add`, `POST /v1/cron` | `npm run verify:live -- cron`, `npx vitest run test/cron.test.ts -t "follows the time zone of the job"` |
| List jobs | `agentctl cron list`, `GET /v1/cron` | `npm run verify:live -- cron` |
| List the runs of a job | `agentctl cron runs`, `GET /v1/cron/:id/runs` | `npm run verify:live -- cron` |
| Remove a job | `agentctl cron remove`, `DELETE /v1/cron/:id` | `npm run verify:live -- cron` |
| A missed slot runs once | `agentd` | `npx vitest run test/cron.test.ts -t "runs once for the latest slot it missed while the daemon was down"` |
| Scheduled turns still ask for approval | `agentctl approvals` | `npx vitest run test/cron.test.ts -t "wakes the agent in its own session, where writes still need approval"` |

### Routines

| Feature | Reached through | Check |
|---|---|---|
| Create a routine on a cron or interval schedule | `POST /v1/routines` | `npm run verify:live -- routines`, `npx vitest run test/routines.test.ts -t "counts an interval from the planned time, so late ticks do not make it drift"` |
| Turn suggestions on or off and reset dismissals | Settings, General, Suggest routines, `GET /v1/routines/suggestions/settings`, `PUT /v1/routines/suggestions/settings` | `npx vitest run test/routine-suggestions.test.ts -t "offers a timed starter only after consent"` |
| Review or dismiss a starter or a repeat suggestion after a Google read | `POST /v1/sessions/:id/routine-suggestions`, `POST /v1/sessions/:id/routine-suggestions/:offerId/dismiss` | `npx vitest run test/routine-suggestions.test.ts -t "uses three local days for repeats"` |
| Create a timed routine limited to the reviewed read | `POST /v1/sessions/:id/routine-suggestions/:offerId/create` | `npx vitest run test/routine-suggestions.test.ts -t "requires the exact offer"` |
| Review access again after a Google connection or model change | `GET /v1/routines/:id/read-access`, `POST /v1/routines/:id/read-access` | `npx vitest run test/routine-suggestions.test.ts -t "pauses after a lost Google grant"` |
| List and read routines | `GET /v1/routines`, `GET /v1/routines/:id` | `npm run verify:live -- routines` |
| Change, pause or resume a routine | `PATCH /v1/routines/:id` | `npm run verify:live -- routines`, `npx vitest run test/routines.test.ts -t "does not run while paused, and plans from now when resumed"` |
| Delete a routine and stop its active run | `DELETE /v1/routines/:id` | `npm run verify:live -- routines`, `npx vitest run test/routines.test.ts -t "stops the active run and its commands when the routine is deleted"` |
| Run a routine now | `POST /v1/routines/:id/run` | `npm run verify:live -- routines` |
| Run a routine in the background and show only its result in the chat | **Bot details** > **Routines** > **Run now** | `node --test app/test/routine-results.test.mjs`, `npm --prefix e2e test -- bot-details.spec.ts` |
| Change, pause or delete a routine with a message | **Bot details** > **Routines** > **Change**, then the message box | `node --test app/test/routine-change.test.mjs`, `npm --prefix e2e test -- bot-details.spec.ts` |
| List the runs of a routine with their outcomes | `GET /v1/routines/:id/runs` | `npm run verify:live -- routines`, `npx vitest run test/routines.test.ts -t "records why a run failed"` |
| List the 100 newest runs per routine for up to 16 routines at once | `GET /v1/routine-runs` | `npx vitest run test/routines.test.ts -t "batches the newest 100 runs per routine and distinguishes empty from deleted"` |
| Restore a desktop routine’s Bot so it can use that Bot’s packs | `POST /v1/routine-owners` | `npx vitest run test/skill-packs.test.ts -t "restores a desktop routine owner"` |
| Give the first line of the last reply of each run | `GET /v1/routines/:id/runs` | `npx vitest run test/routines.test.ts -t "gives the first line of the last reply of each run"` |
| Routine runs ask before gated actions | `GET /v1/approvals` | `npm run verify:live -- routines`, `npx vitest run test/routines.test.ts -t "asks before a gated action in a run, and obeys"` |
| Stop a routine run, also across a crash | `POST /v1/sessions/:id/stop` | `npm run verify:live -- routines`, `npx vitest run test/routines.test.ts -t "when the stop of a run is committed"` |
| Start a routine on a signed webhook | `POST /v1/routines`, `POST /hooks/:id` | `npm run verify:live -- triggers`, `npx vitest run test/trigger-hooks.test.ts` |
| Make or replace the secret of a webhook | `POST /v1/routines/:id/hook-secret` | `npm run verify:live -- triggers`, `npx vitest run test/trigger-hooks.test.ts -t "stops taking the old secret after a rotation, and shows the new one only once"` |
| Start a routine on GitHub activity or new mail, without a public address | `POST /v1/routines` | `npx vitest run test/trigger-pollers.test.ts` |
| Filter events, drop repeats, and cap the runs | `POST /v1/routines` | `npm run verify:live -- triggers`, `npx vitest run test/triggers.test.ts` |
| See each event and why it did or did not start a run | `GET /v1/routines/:id/events` | `npm run verify:live -- triggers` |
| See routine failures and acknowledge skipped matches without running them | `GET /v1/routines/:id`, `POST /v1/routines/:id/review-skipped` | `npx vitest run test/trigger-hooks.test.ts -t "reviews skipped matches"`, `npx vitest run test/trigger-pollers.test.ts -t "offers immediate repair"` |
| Test a filter on samples and recent events | `POST /v1/triggers/test` | `npm run verify:live -- triggers`, `npx vitest run test/triggers.test.ts -t "dry-runs a filter against recent events and samples, and records nothing"` |
| Auto-review asks before commands started by outside events. Run everything allows them. | `GET /v1/approvals` | `npm run verify:live -- triggers`, `npx vitest run test/trigger-hooks.test.ts -t "commands started by outside events"` |
| Skip a slot while the last run is active | `agentd` | `npx vitest run test/routines.test.ts -t "skips a slot while the last run is still active, and runs the next one after it"` |

### Notifications

| Feature | Reached through | Check |
|---|---|---|
| Register an iPhone, also without APNs | `GET /v1/notifications`, `PUT /v1/notifications/devices/:id`, `DELETE /v1/notifications/devices/:id` | `npx vitest run test/notifications.test.ts -t "survives a restart, and never gives the APNs token back"` |
| Replies, routines and cards reach the phone | `orbit://chat/<id>`, `orbit://card/<id>`, `GET /v1/notifications/cards/:id` | `npx vitest run test/notifications.test.ts -t "sends a reply and an approval to the webhook, but not the start of a routine"` |
| Mute a Bot | `mutedBots` | `npx vitest run test/notifications.test.ts -t "is silent for a muted Bot"` |
| Quiet hours | `quietHours` | `npx vitest run test/notifications.test.ts -t "delivers nothing inside them, and everything outside them"` |
| Get one message about what quiet hours held back | `quietHours` | `npx vitest run test/notifications.test.ts -t "holds everything back and gives it as one message when they end, also after a restart"` |
| A routine with nothing to report stays silent | `agentd` | `npx vitest run test/notifications.test.ts -t "a scheduled run"` |
| APNs first, then ntfy, then the phone collects | `apns.json`, `POST /v1/notifications/devices/:id/collect` | `npx vitest run test/notifications.test.ts -t "falls back from APNs to the webhook"` |
| Send a test | `POST /v1/notifications/devices/:id/test` | `npx vitest run test/notifications.test.ts -t "keeps a message for the phone when the webhook refuses it"` |
| The newest chat of each Bot | `orbit://bot/<id>`, `GET /v1/notifications/bots`, `GET /v1/notifications/bots/:id` | `npx vitest run test/notifications.test.ts -t "still finds a Bot after many newer routine runs"` |

### Teammates, rooms and background workers

To check Auto against a live model, run `npm run verify:room-routing` with a signed-in Codex CLI. It uses a temporary room and scripted Bot replies.

| Feature | Reached through | Check |
|---|---|---|
| Ask a Bot to change an app setting, with a card for a risky change or after it read text from outside | `read_settings`, `change_setting`, `request_setting_change`, `POST /v1/desktop/settings` | `npx vitest run test/app-settings.test.ts`, `node --test app/test/app-settings.test.mjs` |
| Ask a Bot to connect a cloud account or create a computer in it, with the key typed in a form of Skydocked | `list_computers`, `connect_cloud`, `create_cloud_computer`, `POST /v1/sessions/:id/vault-forms/:callId` | `npx vitest run test/cloud-from-chat.test.ts`, `node --test app/test/app-forms.test.mjs` |
| Move a Bot to a cloud computer, which works while this computer is off, and bring it back | `use_cloud_computer`, Bot menu, `DELETE /v1/desktop/bots/:id/computer` | `npx vitest run test/moved-bots.test.ts`, `npx vitest run test/moved-bots-live.test.ts`. Set the variable that the file names to run it on a real box image |
| Ask a Bot to create a new Bot with its own chat | `create_bot`, bot list | `npx vitest run test/create-bot.test.ts`, `node --test app/test/created-bots.test.mjs` |
| A Bot messages another Bot and wakes it | `send_to_agent`, `list_teammates` | `npx vitest run test/teammates.test.ts -t "wakes the other Bot at once with priority"` |
| A message without priority waits for the next turn | `send_to_agent` | `npx vitest run test/teammates.test.ts -t "holds a message without priority until the next turn"` |
| A crash delivers nothing twice | `agentd` | `npx vitest run test/multi-agent-crash.test.ts` |
| Two Bots cannot wake each other for ever | `send_to_agent` | `npx vitest run test/teammates.test.ts -t "ends an exchange that two Bots would never end"` |
| A Bot reads what a teammate did, without credentials | `read_transcript` | `npx vitest run test/teammates.test.ts -t "shows what was said and which tools ran"` |
| The list of Bots | `GET /v1/agents`, `PUT /v1/agents` | `npx vitest run test/teammates.test.ts -t "drops what waits for a Bot that is deleted"` |
| Start a background worker and hear of its end once | `spawn_subagent`, `check_subagent` | `npx vitest run test/subagents.test.ts -t "leaves its parent free"` |
| Give a running worker new instructions | `message_subagent` | `npx vitest run test/subagents.test.ts -t "gets new instructions before its next step"` |
| Stop a worker | `stop_subagent`, `POST /v1/subagents/:id/stop` | `npx vitest run test/subagents.test.ts -t "can be stopped by"` |
| List the workers of a conversation | `GET /v1/subagents` | `npx vitest run test/subagents.test.ts -t "shows the approval it waits for"` |
| Filter room members, then submit selected room text from the sidebar | Ctrl+Shift+N, Find a Bot, Ctrl+L, Ctrl+Enter | `npm run verify:live -- rooms` |
| Create, read, change and delete a room | `GET /v1/rooms`, `POST /v1/rooms`, `GET /v1/rooms/:id`, `PATCH /v1/rooms/:id`, `DELETE /v1/rooms/:id` | `npx vitest run test/rooms.test.ts -t "checks its members"` |
| A room message goes to the Bots it names | `POST /v1/rooms/:id/messages` | `npx vitest run test/rooms.test.ts -t "sends a message to each Bot it names"` |
| Auto chooses responders from the request, recent messages and Bot roles | `POST /v1/rooms/:id/messages` | `npx vitest run test/room-routing.test.ts` |
| Switch between Auto, Everyone and Speaker, with direct mentions in each | **Who replies**, `PATCH /v1/rooms/:id` | `npx vitest run test/room-routing.test.ts -t "defaults to Auto"` |
| In Everyone, every Bot gets an unaddressed message and none waits for another | `POST /v1/rooms/:id/messages` | `npx vitest run test/room-replies.test.ts -t "sends a message without a mention to every Bot"` |
| Send the next room message while the Bots still work on the first | `POST /v1/rooms/:id/messages` | `npx vitest run test/room-replies.test.ts -t "starts on a second message"` |
| One Bot replies for the room and combines the answers of the others | "only Pip respond to me", **Who replies** in the room's menu, `PATCH /v1/rooms/:id` | `npx vitest run test/room-replies.test.ts -t "collects the answers of the others"` |
| Every Bot replies again | "everyone respond", the X on **Only Pip replies** | `npm run verify:live -- rooms` |
| Bots in a room stop after six replies to each other | `POST /v1/rooms/:id/messages` | `npx vitest run test/rooms.test.ts -t "ends an endless exchange after the hop budget"` |
| Stop every Bot in a room | `POST /v1/rooms/:id/stop` | `npx vitest run test/rooms.test.ts -t "shows an approval, stops on request"` |
| Rooms and worker pills in the app | Sidebar, **Create room** in its right-click menu, and the pills above the composer | `npm run verify:live -- rooms` |
| Answer a question of a Bot in its room, and read the reply there | Room, question card, `GET /v1/rooms/:id` | `npx vitest run test/rooms.test.ts -t "shows a question, and posts what the Bot says after the answer"` |
| Review a message draft in a room | Room, draft card, `GET /v1/rooms/:id` | `npx vitest run test/rooms.test.ts -t "shows a message draft until somebody discards it"` |
| Fill in a Vault form that a Bot in a room or a worker asks for | Room, worker pill, `POST /v1/sessions/:id/vault-forms/:callId` | `npm run verify:live -- rooms` |
| Answer a worker that ended with a question | Worker pill, `GET /v1/subagents` | `npx vitest run test/subagents.test.ts -t "stays listed while its question waits"` |

### Providers

| Feature | Reached through | Check |
|---|---|---|
| Claude | `provider.kind`: `anthropic` | `npx vitest run test/secret-redaction.test.ts -t "keeps secrets out of the database, the wire, the API and the logs when tools encounter them in workspace files"` |
| Hosted OpenAI-style providers | `provider.kind`: `openai`, `xai`, `openrouter`, `opencode`, `groq`, `mistral`, `deepseek`, `moonshot`, `zai`, `minimax`, `qwen`, `meta`, `cohere`, `perplexity`, `together`, `fireworks`, `cerebras`, `huggingface`, `nvidia`, `vercel`, `deepinfra`, `sambanova`, `nebius`, `novita`, `siliconflow`, `chutes`, `requesty`, `venice`, `poe`, `upstage`, `stepfun`, `ollama-cloud` | `npx vitest run test/providers.test.ts -t "runs a tool turn on"`, `npx vitest run test/api-models.test.ts -t "runs a chat on every hosted provider with its own key"`, `node scripts/hosted-providers/check.mjs` |
| Coding agents that speak ACP | Settings → Providers, `POST /v1/providers/:provider/install` | `npx vitest run test/acp-agents.test.ts`, `node scripts/acp-agents/check.mjs` |
| Add, test, edit, disable or remove an agent of your own | **Add your own agent** in Settings → Providers, `POST /v1/providers/agents`, `POST /v1/providers/agents/:provider`, `DELETE /v1/providers/agents/:provider` | `npx vitest run test/acp-agents.test.ts` |
| Find a provider, and sign in or save a key without a name | Settings → Providers | `npm --prefix e2e test -- smoke.spec.ts` |
| Local or custom servers | `provider.kind`: `ollama`, `openai-compatible` | `npx vitest run test/providers.test.ts -t "runs a tool turn on"`, `npx vitest run test/providers.test.ts -t "needs no key for a local server, and says what to set when the server wants one"` |
| Gemini | `provider.kind`: `gemini` | `npx vitest run test/providers.test.ts -t "runs a tool turn on"` |
| Claude Code subscription | `provider.kind`: `claude-cli` | `npx vitest run test/cli-providers.test.ts -t "runs the tools of agentd through"` |
| Codex subscription | `provider.kind`: `codex-cli` | `npx vitest run test/cli-providers.test.ts -t "runs the tools of agentd through"` |
| Grok subscription | `provider.kind`: `grok-cli` | `npx vitest run test/cli-providers.test.ts -t "runs the tools of agentd through"` |
| OpenCode and the services it is signed in to | `provider.kind`: `opencode-cli` | `npx vitest run test/cli-providers.test.ts -t "runs the tools of agentd through"` |
| Read the CLI status, models and efforts | `GET /v1/providers` | `npx vitest run test/cli-providers.test.ts -t "lists each CLI with its version, sign-in state, models and efforts"` |
| Manage provider accounts, choose a default and pin an account to a chat or Bot | Settings → Providers, `POST /v1/providers/:provider/accounts` | `npx vitest run test/api-keys.test.ts -t "accounts, defaults and explicit selections across restarts"`, `npx vitest run test/cli-providers.test.ts -t "logins and turns in separate profiles"`, `node tools/visual/saving.mjs "provider accounts"` |
| See an account only after signing in or saving a key, and remove every account | Settings → Providers, `GET /v1/providers` | `npx vitest run test/provider-accounts.test.ts`, `npm run verify:live -- provider-accounts` |
| Sign in again or paste a new key in the chat after a message failed, then send it again | The card below the message, `access` of `turn_ended` | `npm run verify:live -- provider-accounts` |
| Sign in to a CLI | `POST /v1/providers/:provider/login`, `GET /v1/providers/:provider/login` | `npx vitest run test/cli-providers.test.ts -t "reports a Codex sign-in that completes and one that fails"` |
| Paste the code of a sign-in | `POST /v1/providers/:provider/login/code` | `npx vitest run test/cli-providers.test.ts -t "signs in to Claude Code with a pasted code, one sign-in at a time"` |
| Cancel a sign-in | `POST /v1/providers/:provider/login/cancel` | `npx vitest run test/cli-providers.test.ts -t "shows the link and code of a Codex device sign-in, and cancels it"` |
| Install a CLI and follow the installation | `POST /v1/providers/:provider/install`, `GET /v1/providers/:provider/install` | `npx vitest run test/cli-install.test.ts -t "installs a CLI with the command that it shows, and then finds the program"`, `npx vitest run test/cli-install.test.ts -t "shows the output of an installation that fails, and starts it again"` |
| Cancel an installation | `POST /v1/providers/:provider/install/cancel` | `npx vitest run test/cli-install.test.ts -t "runs one installation of a CLI at a time, and cancels it"` |
| Read the models of an API provider | `GET /v1/providers` | `npx vitest run test/api-models.test.ts -t "that can chat, with the efforts that it names"` |
| Choose the provider, model and effort | `POST /v1/sessions`, `POST /v1/sessions/:id/messages` | `npx vitest run test/cli-providers.test.ts -t "switches for one turn, returns to the choice of the session, and keeps it after a restart"`, `npx vitest run test/api-keys.test.ts -t "sends each turn to the server of its provider, with the key and model of that provider"` |
| See which providers can run a turn | `GET /v1/providers` | `npx vitest run test/api-keys.test.ts -t "lists every API-key provider, and names the setting that a turn is missing"` |
| Scripted provider for tests | `provider.kind`: `fake` | `npm run verify:live -- sessions` |
| Keys come from the environment or an encrypted file | `provider-keys.enc`, `GET /v1/providers` | `npx vitest run test/api-keys.test.ts -t "uses the environment first and says that it shadows a saved key"` |
| API keys that were saved as text are encrypted | `provider-keys.enc` | `npx vitest run test/saved-keys.test.ts -t "encrypts them at the start"` |
| Save, replace or delete an API key without a restart | `PUT /v1/providers/:provider/key`, `DELETE /v1/providers/:provider/key` | `npx vitest run test/api-keys.test.ts -t "saves, updates and deletes the key of"` |

### Speech providers

| Feature | Reached through | Check |
|---|---|---|
| See the speech providers and the status of their keys | `GET /v1/speech-providers` | `npx vitest run test/speech.test.ts -t "keeps each key encrypted"` |
| Save or delete the key of a speech provider | `PUT /v1/speech-providers/:provider/key`, `DELETE /v1/speech-providers/:provider/key` | `npx vitest run test/speech.test.ts -t "keeps each key encrypted"` |
| Turn a recording into text | `POST /v1/transcriptions` | `npx vitest run test/speech.test.ts -t "sends the recording and the saved key to each provider"` |

### Draft & Send cards

| Feature | Reached through | Check |
|---|---|---|
| A tool drafts an email or a Slack message and never sends it | `draft_external_message`, `GET /v1/draft-cards/:id` | `npx vitest run test/draft-send.test.ts -t "makes a Gmail draft card and sends nothing"`, `npx vitest run test/draft-send.test.ts -t "makes a Slack draft card and sends nothing"` |
| Send a draft with the edits of the user | `PATCH /v1/draft-cards/:id`, `POST /v1/draft-cards/:id/send` | `npx vitest run test/draft-send.test.ts -t "sends what the user edited, from the connected account, and keeps it after a restart"` |
| Check a sent Gmail thread for replies and review a follow-up before sending | `POST /v1/draft-cards/:id/follow-up` | `npx vitest run test/draft-send.test.ts -t "withdraws a reviewed offer"`, `npx vitest run test/draft-send.test.ts -t "requires the reviewed account"` |
| Review the Slack destination and keep a receipt for the edited message | `POST /v1/draft-cards/:id/review`, `POST /v1/draft-cards/:id/send` | `npx vitest run test/draft-send.test.ts -t "posts the reviewed edit once to the selected workspace and keeps the receipt"` |
| A draft is sent once, however often Send is asked for | `POST /v1/draft-cards/:id/send` | `npx vitest run test/draft-send.test.ts -t "calls the connector once for a double click, a repeated request and a second client"` |
| Two devices keep each other's edits, and an outdated Send sends nothing | `PATCH /v1/draft-cards/:id`, `POST /v1/draft-cards/:id/send` | `npx vitest run test/draft-send.test.ts -t "keeps the edits of two devices, and sends nothing that the user did not see"` |
| A send that fails says why, and one that a crash stopped is not repeated | `POST /v1/draft-cards/:id/send` | `npx vitest run test/draft-send.test.ts -t "says that Gmail or Slack is not connected, and sends after the user connects it"`, `npx vitest run test/draft-send.test.ts -t "does not send again after a crash, and says that it does not know"` |
| Discard a draft | `POST /v1/draft-cards/:id/discard` | `npx vitest run test/draft-send.test.ts -t "never sends it, also when a later click asks for that"` |
| Edit, send and discard a draft in the chat | Draft card of the desktop app | `node tools/visual/saving.mjs "a draft card sends the edited email once, and stays sent after a reload" "a draft card that cannot be sent says why, keeps the edits, and can be discarded"` |

### Link previews

| Feature | Reached through | Check |
|---|---|---|
| Preview a link with its title, domain and description | `GET /v1/link-preview` | `npx vitest run test/link-preview.test.ts -t "reads the title, domain and description of a page"`, `npx vitest run test/link-preview.test.ts -t "answers on GET /v1/link-preview and refuses the daemon host itself"`, `npx vitest run test/link-preview.test.ts -t "keeps an answer for a while and asks again after that"` |
| A link preview never reaches a private address | `GET /v1/link-preview` | `npx vitest run test/link-preview.test.ts -t "refuses private and loopback addresses without connecting"`, `npx vitest run test/link-preview.test.ts -t "refuses localhost and any name that resolves to a private address"`, `npx vitest run test/link-preview.test.ts -t "refuses a redirect to a private address"` |
| A link preview has limits on scheme, size, time and content | `GET /v1/link-preview` | `npx vitest run test/link-preview.test.ts -t "refuses every scheme but http and https, and addresses with credentials"`, `npx vitest run test/link-preview.test.ts -t "refuses a body larger than the limit"`, `npx vitest run test/link-preview.test.ts -t "gives up on a server that does not answer in time"`, `npx vitest run test/link-preview.test.ts -t "parses only HTML that is not compressed and was found"`, `npx vitest run test/link-preview.test.ts -t "sends no cookies or credentials, also after a redirect that sets a cookie"` |

### Vault forms

| Feature | Reached through | Check |
|---|---|---|
| Restore a form with custom fields | `POST /v1/vault/backup`, `POST /v1/vault/restore` | `npx vitest run test/vault.test.ts -t "restores arbitrary Vault form fields on a fresh computer without exposing their values"` |
| A Bot asks for a secret in a masked form | `request_secret_form`, `POST /v1/sessions/:id/vault-forms/:callId` | `npx vitest run test/vault-form.test.ts -t "saves a sign-in in the encrypted Vault and tells the turn only the names"` |
| The values stay out of the database, the model, the API and the logs | `POST /v1/sessions/:id/vault-forms/:callId` | `npx vitest run test/vault-form.test.ts -t "keeps the values out of the database, the model, the API and the logs, also after a restart"` |
| Cancel a form, and nothing is saved | `POST /v1/sessions/:id/vault-forms/:callId/dismiss` | `npx vitest run test/vault-form.test.ts -t "writes nothing when it is dismissed, and stays closed"` |
| A form that is submitted twice saves once | `POST /v1/sessions/:id/vault-forms/:callId` | `npx vitest run test/vault-form.test.ts -t "saves only the winning submission"` |
| A saved entry is replaced only when the form says so | `request_secret_form` | `npx vitest run test/vault-form.test.ts -t "replaces a saved entry only when the form says so"` |
| A crash or a stop during a save takes the value back | `agentd` | `npx vitest run test/vault-form.test.ts -t "takes the value back when the turn stops during the save"`, `npx vitest run test/vault-form.test.ts -t "takes the value back after a restart when the rollback write failed"` |
| No turn runs while the keyring is locked | `agentd` | `npx vitest run test/vault-form.test.ts -t "runs no turn while the keyring is locked, and still starts at once"` |
| Fill in the form in the desktop app | `app/src/components/cards/vault-form/` | `node tools/visual/vault-form.mjs "a sign-in form masks the password, sends it once and locks" "Cancel sends no values and closes the form" "a failed save says why and keeps the form open"` |

### Pages

| Feature | Reached through | Check |
|---|---|---|
| A Bot writes, edits, reads and lists Pages | `write_page`, `edit_page`, `read_page`, `list_pages` | `npx vitest run test/pages.test.ts -t "creates, edits, reads and lists one Page"`, `npx vitest run test/pages.test.ts -t "refuses what it cannot do, and saves nothing"` |
| An edit makes the next version of the same Page | `edit_page` | `npx vitest run test/pages.test.ts -t "edits a Page in place, bumps its version and keeps every revision"` |
| List Pages, and open any version of one | `GET /v1/pages`, `GET /v1/pages/:id` | `npm run verify:live -- pages` |
| Tables, charts, KPI tiles and diagrams | `GET /v1/pages/:id` | `npx vitest run test/pages.test.ts -t "draws tables, charts, KPI tiles and diagrams"` |
| Scripts and unsafe links in a Page do nothing | `GET /v1/pages/:id`, `GET /v1/pages/:id/export` | `npx vitest run test/pages.test.ts -t "neutralizes"`, `npx vitest run test/pages.test.ts -t "stays harmless in a viewer that runs HTML"` |
| Export a Page as Markdown or HTML | `GET /v1/pages/:id/export` | `npx vitest run test/pages.test.ts -t "exports a version as Markdown and as HTML"` |
| Share a Page through a read-only link | `PUT /v1/pages/:id/share`, `DELETE /v1/pages/:id/share`, `GET /share/:token` | `npx vitest run test/pages.test.ts -t "serves a shared Page without a token, read-only, until the link is turned off"` |

### Safety of the daemon

| Feature | Reached through | Check |
|---|---|---|
| Only a client with the token gets in | `token` | `npx vitest run test/approval-gate.test.ts -t "refuses requests without the token or with a foreign Host header"` |
| The daemon proves its identity before a client sends the token | `GET /identity`, `agentctl` | `npx vitest run test/identity.test.ts`, `npx vitest run test/client-auth.test.ts` |
| Secrets stay out of the model, storage and logs | `secrets.json` | `npx vitest run test/secret-redaction.test.ts` |
| One daemon for each home, with private files | `AGENTD_HOME` | `npx vitest run test/daemon.test.ts -t "lets only one daemon use a home"`, `npx vitest run test/daemon.test.ts -t "keeps its files private and refuses a readable secrets file"` |
| A short lock on the database makes the daemon wait | `agentd.sqlite` | `npx vitest run test/db.test.ts -t "waits for a short lock of another program"` |
| A backup before the database is upgraded | `agentd.sqlite.v<version>-<time>.bak` | `npx vitest run test/db.test.ts -t "keeps the data, and leaves a private backup of the old version that includes the write-ahead log"` |
| A failed upgrade changes nothing | `agentd.sqlite` | `npx vitest run test/db.test.ts -t "changes nothing when"` |
| The database of a newer version is refused | `agentd.sqlite` | `npx vitest run test/db.test.ts -t "of a newer agentd"` |

### Command line checks

| Feature | Reached through | Check |
|---|---|---|
| Check the setup, with a fix for each problem | `agentctl doctor` | `npx vitest run test/cli-health.test.ts -t "passes against a running daemon and exits 0"`, `npx vitest run test/cli-health.test.ts -t "fails with a fix and exits 1 when the daemon is stopped"` |
| Daemon state, address and counts | `agentctl status` | `npx vitest run test/cli-health.test.ts -t "reports the address and the counts of a running daemon"` |
| Read and follow the daemon log without secrets | `agentctl logs` | `npx vitest run test/cli-logs.test.ts` |
| Learn from the log why something failed, without private text in it | `agentctl logs`, `agentd report` | `npx vitest run test/log-diagnosis.test.ts` |
| Keep the log within its size and 30 days | `~/.agentd/logs` | `npx vitest run test/journal.test.ts` |
| Shell completion for bash, zsh and fish | `agentctl completion` | `npx vitest run test/cli-completions.test.ts` |
| Back up the database and the skills, without secrets | `agentctl backup` | `npx vitest run test/cli-backup.test.ts -t "saves a snapshot of the running database"` |
| Check a backup, and restore it while the daemon is stopped | `agentctl restore` | `npx vitest run test/cli-backup.test.ts -t "prints what a restore would put back, and changes nothing"`, `npx vitest run test/cli-backup.test.ts -t "puts back the same memories, routines and skills"`, `npx vitest run test/cli-backup.test.ts -t "refuses while agentd runs, and explains the rule"` |

## App

In a browser the app shows simulated replies and does not talk to the daemon.
The `agentd` option lets the Connectors, BYO Cloud and meeting controls talk to the daemon. The approved prototype is not listed, because the app replaced it.

The Playwright suite in `e2e/` has one spec for each area of the app it checks in the browser.
Run it with `npm run test:e2e:install && npm run test:e2e`.

### First run

| Feature | Reached through | Check |
|---|---|---|
| A new Skydocked has one Bot, which asks for your name and then for its own when setup did not | First start, when setup is closed on its first page | `node tools/visual/saving.mjs "a new Skydocked has one Bot"` |
| Skip the interview | Skip interview, above the composer | `node tools/visual/saving.mjs "a skipped interview gives the composer back" "skipping the interview works while"` |
| Tell setup your name, name your Bot, choose its look and pick topics, or skip all of it | First start of the desktop app | `npm --prefix e2e test -- onboarding.spec.ts`, `node --test app/test/introduction.test.mjs` |
| See whether Skydocked can answer, and connect an AI account on one screen | First start of the desktop app, after Continue | `npm --prefix e2e test -- onboarding.spec.ts` |
| Set up an AI service with one button, and get a model that fits the plan | Setup, **Set up** next to a service | `npm --prefix e2e test -- onboarding.spec.ts`, `node --test app/test/model-defaults.test.mjs`, `npx vitest run test/cli-providers.test.ts -t "reads the plan of each subscription"` |
| Set up Ollama with the best model for the computer | Setup, **Set up** next to Ollama, `GET /v1/local-ai`, `POST /v1/local-ai/setup`, `POST /v1/local-ai/cancel` | `npm --prefix e2e test -- onboarding.spec.ts`, `npx vitest run test/local-ai.test.ts` |
| Open setup again | Settings, General, Set up Skydocked | `npm --prefix e2e test -- onboarding.spec.ts` |
| See why Bots can't run commands, and chat without them | Setup, below the AI accounts | `npm --prefix e2e test -- onboarding.spec.ts`, `node --test app/test/onboarding.test.mjs` |
| Look around in the offline demo, then go back to setup | Setup, Try the offline demo | `node tools/visual/saving.mjs "one click opens the offline demo"` |
| Start with an idea for the first message, which you send yourself | Above the composer of a new Chief of Staff | `npm --prefix e2e test -- onboarding.spec.ts` |
| See that no provider is set up, and open setup | Notice above the composer | `node tools/visual/saving.mjs "a notice leads to setup" "a signed-in CLI is used at once, without a notice"` |
| Go from Quick Chat to Provider settings when no provider is set up | Notice in Quick Chat | `node tools/visual/saving.mjs "the notice in Quick Chat leads to the Provider settings"` |
| Keep a message until a provider is set up | Composer, Enter | `node tools/visual/saving.mjs "a message without a provider stays in the composer" "Point & Chat asks nothing until a provider is set up"` |
| Keep the Bots of an older Skydocked | Update | `node tools/visual/saving.mjs "a Skydocked from before the Chief of Staff keeps every Bot"` |

### Conversation

| Feature | Reached through | Check |
|---|---|---|
| The app opens | `app/dist/index.html` | `npm run verify:live -- app` |
| [Read the report of a call](google-meet.md), and control a recording | Chat card, Recording, Settings > Meetings | `npm --prefix e2e test -- meetings.spec.ts` |
| Tab from the message field to the visible voice or Send button | Composer, Ctrl I, Tab and Shift Tab | `npm --prefix e2e test -- a11y.spec.ts`, `npm --prefix e2e test -- keyboard.spec.ts` |
| Send a message and get an answer | Composer, Enter | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "Enter sends, Shift Enter does not, and the Bot thinks then answers"` |
| Unsent messages are kept for each Bot | Composer | `node tools/visual/saving.mjs "every Bot keeps its own unsent message"` |
| Choose a model for the next messages | Model selector in the composer, before Dictate | `node tools/visual/saving.mjs "the model picker opens above the composer" "a chosen model survives reload until Use Bot defaults clears the override"` |
| Find a model by name or provider | Model picker | `node tools/visual/saving.mjs "the picker searches the models of every provider" "the provider rail filters the models"` |
| Choose a reasoning level | Model picker | `node tools/visual/saving.mjs "the reasoning pane offers only the levels of the chosen model"` |
| Keep favorite models | Model picker, star | `node tools/visual/saving.mjs "favorite models have their own shelf"` |
| Switch between the first four models | Model picker, Ctrl 1 to Ctrl 4 | `node tools/visual/saving.mjs "Ctrl 1 to 4 choose the first four listed models"` |
| Choose a model in a narrow or Quick Chat window | Model selector in the composer | `node tools/visual/saving.mjs "the picker fits a narrow window" "the picker fits every Quick Chat window"` |
| Compare the three looks of the model selector | `?selector=a`, `?selector=b` or `?selector=c` in the address, which Skydocked then remembers. `a` is the logo and name, `b` the logo, `c` the name and level | `node tools/visual/saving.mjs "the model selector sits below the draft and before Dictate in all three looks"` |
| Add files and tools from the plus menu | Composer, plus button | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "composer menu opens from the plus button and Escape closes it"` |
| Attach up to ten files of any type, up to 100 MB each | Drop on the chat, paste, or choose Attach files in the plus menu | `node tools/visual/saving.mjs "files dropped on the chat" "a pasted screenshot" "binary files and whole CSVs" "a waiting file can be removed" "Send does nothing while" "Attach files in the plus menu" "Enter picks a skill after a slash and keeps"` |
| Choose a skill for a message | Composer, plus button, Use a skill | `node tools/visual/saving.mjs "the skill picker filters, moves with the arrows" "the skill picker says when nothing matches" "the skill picker says when skills load" "the skill picker fits a narrow window"` |
| Choose a skill by typing a slash | Composer, / at the start or after a space | `node tools/visual/saving.mjs "a slash opens the skills" "Tab and the mouse pick a skill after a slash" "Escape closes the skills after a slash" "the skills after a slash"` |
| See when a task is working and copy its code | Composer | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "a task runs its steps and ends in a code block that copies"` |
| Preview an HTML or SVG code block, see its source, copy and download it | Preview on a code block | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "a task runs its steps and ends in a code block that copies"` for the code block, and app/test/artifacts.test.mjs for the preview |
| See when a Bot messages a teammate, with background calls kept in Activity | Chat | `node tools/visual/saving.mjs "MCP calls stay in Activity"` |
| Inspect a task’s steps | Activity log | `node tools/visual/saving.mjs "a running task stays out of chat and its steps open in the Activity log"` |
| Stop a task | Stop button | `npm run verify:live -- app` |
| Allow or decline an approval | Approval card | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "settles the approval card"` |
| Answer or skip a question | Question card | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "answering the open question continues the conversation" "typing a message instead marks the question skipped"` |
| Edit and send a mail draft | Draft card | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "a draft can be edited and sent"` |
| Images in a reply | Conversation | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "images arrive after their placeholders"` |
| Reply to or copy a message | Message menu | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "right-click on a message opens reply, copy and read aloud"` |
| Copy a message as Markdown | Message menu | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "Copy as Markdown copies the source of a message"` |
| Send a message again, or ask for a new reply | Message menu | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "Send again" "Ask again"` |
| React to a message | Message menu | `node tools/visual/saving.mjs "a reaction survives a reload, and so does taking it back"` |
| Find in the conversation | Ctrl F | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "find counts matches, steps through them and closes"` |
| Dictate a message | Ctrl D | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "dictation puts words in the composer"` |
| Dictate with the chosen engine | Ctrl D, with a model or a provider chosen in Settings, Voice | `node tools/visual/saving.mjs "a local dictation lands after the words that are already in the composer" "a cancelled local dictation leaves the draft alone, also while it is written" "a local dictation that cannot start or crashes says why and gives the composer back" "Dictate asks for a model until one is chosen"` |
| Mute the microphone in a call, also while it connects | **Mute** on the call, or Ctrl D | `node --test app/test/call-navigation.test.mjs` |
| Call a Bot, interrupt it and open the report | Voice button, then **Open** on the call | `node --test app/test/voice-call.test.mjs` |
| Open a call over the chat, fold it, and take it to other chats and Settings | The island at the top during a call | `npm --prefix e2e test -- voice-call.spec.ts` |
| Voice chat, simulated in the browser | Voice button | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "voice chat starts, mutes and ends"` |
| Read a reply aloud | Play beside Copy, or the message menu | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "read aloud moves through the words, pauses and stops"`, `node tools/visual/saving.mjs "Copy and Play sit on a reply, and Play turns into Stop until the reply is read"` |
| Read a reply aloud with a hosted voice, in the desktop app | Play, on a Bot with a voice from xAI, Gemini, ElevenLabs or Deepgram | `node tools/visual/saving.mjs "a hosted voice gets the text of the reply only, and says why it fails"` |
| Clean up a dictation, in the desktop app | Dictation, with **Clean up transcripts** on in Settings, Voice, Advanced | `node tools/visual/saving.mjs "cleanup sends the text and the nearby draft, and writes the answer" "a cleanup that is cancelled leaves the draft alone"` |

### Pages

| Feature | Reached through | Check |
|---|---|---|
| Open a Page beside the chat or in the whole window | Page card in the chat | `npm run verify:live -- pages` |
| Earlier versions, copy, download and share link | Header of the Page | `npm run verify:live -- pages` |

### Point & Chat

| Feature | Reached through | Check |
|---|---|---|
| Ask about the screen and see drawings on it | Super Shift Space, tray menu, `skydocked --point-and-chat` | `node tools/visual/saving.mjs "a question about the screen is answered with drawings on it"` |
| Turn a 3D model | Drag or arrow keys on its card | `node tools/visual/saving.mjs "a 3D model turns with the mouse and the arrow keys"` |
| Clear the drawings | Clear | `node tools/visual/saving.mjs "Clear removes the drawings and keeps the screen"` |
| Dismiss Point & Chat | Escape | `node tools/visual/saving.mjs "Escape dismisses Point & Chat at once, also while it answers"` |
| Type when there is no voice input | Microphone button | `node tools/visual/saving.mjs "Point & Chat asks for typing when there is no voice input"` |

### Bots and sidebar

| Feature | Reached through | Check |
|---|---|---|
| Create a Bot | Plus button in the sidebar, Ctrl N | `npm run verify:live -- app`, `node tools/visual/saving.mjs "a new Bot keeps its look, its question and its place after a reload"` |
| Change the shape and color of a Bot | Avatar in the details pane | `node tools/visual/saving.mjs "a new shape and color show in every place and survive a reload"` |
| Edit a Bot and block connected apps across accounts | Bot settings | `node tools/visual/saving.mjs "Bot settings save the name and profile as they are typed"`, `npx vitest run test/bot-apps.test.ts` |
| Give a Bot its own rules, model and reasoning level | Bot settings | `npx vitest run test/personas.test.ts -t "follow an edit on the next turn"` |
| Delete a Bot | Bot settings, Bot menu | `node tools/visual/saving.mjs "a deleted Bot is gone after a confirmation, also after a reload"` |
| Pin or archive a Bot, or mark it unread | Bot menu for pin and archive, Ctrl Shift U for unread | `node tools/visual/saving.mjs "pinned, archived and unread Bots survive a reload"` |
| Open the archived Bots and unarchive one | Archived, below the Bots | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "a Bot can be pinned, archived and unarchived from its menu" "pinning an archived Bot takes it out of the archive" "the Bot shortcuts reach an archived Bot only while the archive is open"` |
| A Bot that answers in the background is unread | Notification state | `node tools/visual/saving.mjs "a Bot that answers in the background marks itself unread"` |
| Group Bots and rooms in sections, and create, rename, move, fold and delete a section | Right-click in the sidebar, Bot menu, room menu, Ctrl K | `node tools/visual/saving.mjs "a new section and its Bots survive a reload"` |
| Drag a Bot on a Bot or a room, and drag cards into sections or a new order | Sidebar | `npm --prefix e2e test -- sidebar-drag.spec.ts` |
| Keep the order of Bots and rooms | Sidebar | `node --test app/test/arrangement.test.mjs` |
| Collapse and expand the sidebar | Sidebar button, Ctrl B, Cmd B | `node tools/visual/saving.mjs "collapses and expands the sidebar" "a collapsed sidebar stays collapsed after a reload, and an expanded one expanded" "the rail of a small window opens over the chat and leaves the saved choice alone" "the drawer of a narrow window opens and closes with every toggle and gives focus back" "the focus stays on a control that stays, and moves when its sidebar leaves the window" "the sidebar toggle works beside open Bot details"` |
| Open a pinned Bot | Top of the [sidebar](images/sidebar.png) | `npm --prefix e2e test -- sidebar-avatars.spec.ts` |
| See which Bot is working, asks you, has an unread reply or has an unsent draft | Sidebar. A Bot moves only for one of these reasons | `npm --prefix e2e test -- sidebar.spec.ts` |
| Jump to a Bot that asks you and is out of sight | Count at the top of the sidebar, or above the plus button when it is collapsed | `npm --prefix e2e test -- sidebar.spec.ts` |
| Open Apps or install an update | Account menu at the bottom of the sidebar | `node tools/visual/saving.mjs "Apps lists Google and the connectors, and Settings has the installed skills" "the sidebar offers only an available desktop update and opens its details without installing"` |
| Find a Bot or a settings page | Ctrl K | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "the palette filters, moves with arrows and opens a Bot" "the palette opens a settings page"` |
| Find a message and open its conversation there | Ctrl K | `node tools/visual/saving.mjs "the desktop palette shows what agentd found and opens the conversation at that message" "the conversation opened from a search result is open after a reload" "a message that agentd finds before the window has it is opened when it arrives" "the desktop palette searches the loaded conversations while agentd does not answer" "the desktop palette drops an old answer when agentd stops answering" "the desktop palette marks the best message when agentd answers"` |
| Find a skill or a routine | Ctrl K | `node tools/visual/saving.mjs "the palette finds a skill and shows it in Apps" "the palette finds a routine with its Bot and opens it" "skills that load late join the palette and leave the marked row alone"` |

### Details pane

| Feature | Reached through | Check |
|---|---|---|
| Open and close the pane | Header button, Ctrl Alt B | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "the details pane closes and opens from the header"` |
| Open the computer, files, routines, skills and browser of a Bot | Details pane | `npm --prefix e2e test -- bot-details.spec.ts` |
| Turn off the notifications of one Bot | Details pane > **Notifications** | `node --test app/test/notifications.test.mjs`, `npm --prefix e2e test -- bot-details.spec.ts` |
| Give a skill to a Bot, or take it away | **Bot details** > **Skills** | `npm --prefix e2e test -- bot-details.spec.ts` |
| Filter, search and clear the Library | **Bot details** > **Library** | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "the library filters by type, searches and clears"` |
| Search, preview, save and delete workspace files | **Bot details** > **Library** in the desktop app | `node tools/visual/saving.mjs "the desktop Library lists, previews, saves and deletes workspace files" "the desktop Library shows the files that a turn left behind"` |
| Remove and reorder Library items | **Bot details** > **Library** | `node tools/visual/saving.mjs "an item removed from the Library stays removed" "the order of the Library survives a reload"` |
| Add, edit and switch off routines | Routines tab | `node tools/visual/saving.mjs "routines that are added, edited and switched off survive a reload"` |
| Choose when a routine runs, and see its next runs | New or edit routine | `node tools/visual/saving.mjs "the schedule builder shows the next runs, and a routine opens on its own schedule"` |
| List, create, edit, pause and delete routines | Routines window | `npm run verify:live -- routines-app`, `node tools/visual/saving.mjs "deleting a routine during a run removes the run and what it saved"` |
| Run a routine now, and allow or deny what it asks | Routines window | `npm run verify:live -- routines-app`, `node tools/visual/saving.mjs "a routine run that waits for approval still waits after a reload, and can be allowed"` |
| Stop a routine run | Routines window | `npm run verify:live -- routines-app`, `node tools/visual/saving.mjs "a reload in the middle of a routine run stops it"` |
| Start a routine on a webhook, GitHub or Gmail, test its filter, and copy or rotate the secret of its webhook | Routines window | `npm run verify:live -- triggers-app` |
| See each event of a routine, and which ones the filter dropped | Routines window | `npm run verify:live -- triggers-app` |
| Read the run history of a routine | Routines window | `npm run verify:live -- routines-app`, `node tools/visual/saving.mjs "data saved before routines had runs still opens"` |
| See when and how each run started, how it ended and what it said, newest first, with older runs on request | Routines window | `node tools/visual/saving.mjs "the run history shows when and how each run started, how it ended and what it said, newest first"` |
| See why Run now did not start a run, and that a paused routine waits | Routines window | `node tools/visual/saving.mjs "Run now says so when a run is still going, and a paused routine says it waits"` |
| Filter, search and clear the Activity log | Details pane | `node tools/visual/saving.mjs "the Activity log filters by kind and by approval outcome" "the Activity log is searched and cleared, and a found tool opens its steps" "the Activity log keeps the keyboard when the opened entry leaves the list" "the Activity log of a Bot that did nothing says so and has no filters" "the Activity log says when it cannot read activity" "a filter on the desktop reads older runs before it says that nothing matches"` |
| Watch the browser of a Bot | **Bot details** > **Browser** in the desktop app, `GET /v1/browser/bots/:bot/stream` | `npm run verify:live -- browser`, `node tools/visual/saving.mjs "the Browser tab says what is missing, and opens an address when no page is open" "a larger view of the page works like the small one and closes" "nothing follows the browser of a Bot that nobody looks at"` |
| Click, type, scroll and go back in the page of a Bot | **Bot details** > **Browser** in the desktop app, `POST /v1/browser/bots/:bot/actions` | `node tools/visual/saving.mjs "the user clicks, types, scrolls and goes back in the page of a Bot" "Shift+Tab leaves the page of a Bot, and an action that fails says why"` |
| Choose the voice and speed of a Bot, and hear samples | Details pane, or **Change voice** in a call | `node tools/visual/saving.mjs "a sample plays without a choice, one at a time" "voice models install, cancel, retry and are removed"`, `node --test app/test/bot-voices.test.mjs` |

### Window and settings

| Feature | Reached through | Check |
|---|---|---|
| Theme and accent | Settings | `node tools/visual/saving.mjs "theme, accent, panes and the chosen tab survive a reload"` |
| Pick an accent from swatches, readable in light and dark | Settings | `node tools/visual/saving.mjs "arrow keys move through the accent swatches" "text on every accent is readable in light and dark"` |
| Compact or Cozy chat density | Settings | `node tools/visual/saving.mjs "Cozy is the first density" "the desktop app keeps density and accent" "settings saved before density existed"` |
| Find a page, a section or a setting | **Search settings** in Settings | `npm --prefix e2e test -- settings-search.spec.ts`, `node --test app/test/settings-search.test.mjs` |
| Other settings | Settings, Ctrl , | `node tools/visual/saving.mjs "every switch in Settings keeps its new position"` |
| Open Skydocked at login, in the desktop app | Settings | `node tools/visual/saving.mjs "Open at login shows the entry of the desktop" "Open at login keeps its position and says why"` |
| Get a notification for a reply, an approval, a failure or a routine run, and click it to open that chat or run | Settings, Notifications | `npm run verify:live -- routines-app` for the runs, and app/test/notifications.test.mjs for the notifications |
| See the state of the Claude Code, Codex, Grok and OpenCode CLIs | Settings, Providers | `node tools/visual/saving.mjs "the Providers page shows each state of a CLI"` |
| Install a CLI, then sign in to it | Settings, Providers | `node tools/visual/saving.mjs "a failed install shows its output"` |
| Sign in to a CLI | Settings, Providers | `node tools/visual/saving.mjs "signing in to Claude Code takes the pasted code" "signing in to Codex shows a device code" "a sign-in can be cancelled"` |
| Save and delete a login for a website | Settings, Vault, `GET /v1/browser/logins`, `PUT /v1/browser/logins/:site`, `DELETE /v1/browser/logins/:site` | `npm run verify:live -- browser`, `node tools/visual/saving.mjs "the Vault saves and deletes a website login and never shows its password"` |
| Download a speech model with one click, and find the best one for this computer | Settings, Voice | `node tools/visual/saving.mjs "the Voice page opens on Local with the best model for this computer first" "Use downloads a model with its progress, then Dictate uses it, also after a reload" "a download can be cancelled, and one that fails says why" "the model list can be searched and filtered, and says what does not fit" "the Voice page still lists the models when the hardware cannot be read"` |
| Use a model file, a model folder or a speech server of your own | Settings, Voice, Models, **Add custom model** | `node tools/visual/saving.mjs "a custom model file or folder is added from its path" "a custom speech server is added by its address"` |
| Dictate with Deepgram, ElevenLabs, OpenAI Whisper or xAI Grok | Settings, Voice, Models | `node tools/visual/saving.mjs "a cloud provider needs its key, and Dictate then sends the recording there"`, `npx vitest run test/speech.test.ts` |
| Order the microphones, and test one | Settings, Voice, Microphone | `node tools/visual/saving.mjs "the microphones keep their order, also one that is not connected" "the microphone test plays the recording back, or says why it cannot record" "the microphone test ends the dictation of the composer, and closing or hiding the window ends the test"` |
| Download and remove voice models, and choose the one for new Bots, in the desktop app | Settings, Voice, Read aloud | `node tools/visual/saving.mjs "voice models install, cancel, retry and are removed, and a Bot that loses its voice asks again"`, `node --test app/test/speaking.test.mjs` |
| Get a voice when a Bot has none that works | Play | `node tools/visual/saving.mjs "a Bot without a voice that works asks for one, and settings download it"` |
| See that voice-to-text needs the desktop app, in the browser | Settings, Voice | `node tools/visual/saving.mjs "the browser says that voice needs the desktop app and keeps its simulated dictation"` |
| Keep your own and shared words for dictation | Settings, Voice, Advanced | `node tools/visual/saving.mjs "both dictionaries take words and drop them, and a dictation is written with their spelling"` |
| See which API keys are set and how to set up one | Settings, Providers | `node tools/visual/saving.mjs "the API key rows show what agentd uses"` |
| Switch a model off, so the model picker hides it | Settings, Providers, the models of a provider | `node tools/visual/saving.mjs "a model that is switched off leaves the picker"` |
| See what used this week's tokens by source, Bot, routine, provider or model, inspect one day, and filter to one provider | Settings, Usage | `npm run verify:live -- usage` |
| Limit the tokens of a Bot or a routine for each week, and choose the local model that goes on after it | Settings, Usage, `GET /v1/usage-limits`, `PUT /v1/usage-limits` | `npx vitest run test/usage-limits.test.ts`, `npm --prefix e2e test -- usage.spec.ts` |
| Read what each recorded model call used, and whether you, a routine or a Bot caused it | `GET /v1/usage` | `npx vitest run test/usage.test.ts` |
| Copy a redacted report for a bug report | Settings, `agentd diagnostics` | `node tools/visual/saving.mjs "Copy Redacted Diagnostics copies the report" "a report that cannot be collected or copied"`, `npx vitest run test/diagnostics.test.ts` |
| Send a problem report without a GitHub account, read it first, and choose whether the log goes along | About Skydocked, Settings, Report a problem | `node tools/visual/saving.mjs "bug report"`, `npm --prefix infra/report-service test` |
| See how far your report is | About Skydocked, My reports | `node tools/visual/saving.mjs "bug report shows what it sends"` |
| Save a problem report in one file when the build cannot send it | About Skydocked, Settings, Report a problem | `node tools/visual/saving.mjs "bug report in a build without the service"` |
| Keep a more detailed log | Settings, General, Debug mode | `node tools/visual/saving.mjs "Debug mode turns on without a restart"` |
| Save every conversation in one file, and import a file as read-only copies | Settings, Backup and import | `node tools/visual/saving.mjs "a backup of this Skydocked is all duplicates" "an imported copy cannot run" "a file that is not a good export" "an import that cannot be saved" "only when it is on the disk" "wait for conversations" "imported copies cannot fill" "copy that another tab saves" "the disk may hold a copy" "the import preview follows"` |
| See your Skydocked Cloud plan and how many boxes it has left, upgrade, and create, open or delete a box | Settings, Account | `npm run verify:live -- cloud` for the page, and app/test/cloud.test.mjs for its states |
| Save a conversation as a web page | Settings, Backup and import | `node tools/visual/saving.mjs "a conversation is saved as a web page"` |
| See the state of this computer and agentd | Details, Computer | `node tools/visual/saving.mjs "the computer view shows this computer and a running agentd" "the computer view says when agentd is stopped"`, `npx vitest run test/diagnostics.test.ts -t "names the workspace that config.json chooses"` |
| Open on the last Bot after the window closes or Skydocked quits | Start of the app | `node tools/visual/saving.mjs "closing the desktop window" "the desktop app starts on the last Bot"` |
| Chat in a small window in one of four layouts | Super Space, tray menu, `skydocked --quick-chat`; the layout is in Settings, Quick Chat | `node tools/visual/saving.mjs "the picker fits every Quick Chat window"` |
| Choose whether to send crash and health reports | Settings | `node tools/visual/saving.mjs "crash and health reports are off until the user turns them on"` |
| Choose the Stable or Nightly update channel, check for an update, read its notes, and update and restart | Settings, Updates | `node tools/visual/saving.mjs "the desktop Updates section shows the installed version" "notes as text and installs with progress" "an update check that fails says why" "updates apply only to the desktop app"` |
| Add, search and delete saved facts | Settings, Memory | `node tools/visual/saving.mjs "the Memory page adds, finds and deletes a fact"` |
| Show one category of facts | Settings, Memory | `node tools/visual/saving.mjs "the Memory page shows one category at a time"` |
| See which Bot reads a fact | Settings, Memory | `npx vitest run test/personas.test.ts -t "keep a fact a Bot saves to that Bot"` |
| Open the message, call or room that a fact came from | Settings, Memory | `npm --prefix e2e test -- memory.spec.ts`, `npm run verify:live -- memory` |
| See the sharing rules and earlier facts | Settings, Memory | `npm --prefix e2e test -- memory.spec.ts` |
| Undo a shared fact from the chat | The line under the message | `npm run verify:live -- memory` |
| Select several facts and delete them with one confirmation | Settings, Memory, Select | `node tools/visual/saving.mjs "Select mode deletes the chosen facts"` |
| Find near-duplicate facts and keep one of each group | Settings, Memory, Find duplicates | `node tools/visual/saving.mjs "the duplicate finder keeps the chosen fact"` |
| Export memory as JSON, and import the new facts of such a file after a preview | Settings, Memory, Export all and Import | `node tools/visual/saving.mjs "memory exports as JSON"` |
| Add Docker’s eleven skills, read their helper files and uninstall the pack | Apps, Developer tools, Docker, `POST /v1/skill-packs/decision`, `skill_load` | `npx vitest run test/docker-skills.test.ts`, `npm --prefix e2e test -- marketplace.spec.ts` |
| Search for a pack, select skills and Bots, and approve a download | Apps, Skills | `node --test app/test/skill-packs.test.mjs` |
| Browse an index and preview one skill | `GET /v1/skill-packs`, `POST /v1/skill-packs/refresh`, `POST /v1/skill-packs/preview` | `npx vitest run test/skill-packs.test.ts -t "browses metadata only"` |
| Keep a downloaded pack offline and review an update before using it | Apps, Skills, Manage or Review update, `POST /v1/skill-packs/decision` | `npx vitest run test/skill-packs.test.ts` |
| Limit a pack to selected Bots in chats and routines | `skill_list`, `skill_load` | `npx vitest run test/skill-packs.test.ts -t "checks the acting bot"`, `npx vitest run test/skill-packs.test.ts -t "uses the routine owner"` |
| Add a bundled or newly published Bot template from the website | Apps, Bot templates, `skydocked-bot://install/<id>/<version>` | `node --test app/test/live-templates.test.mjs` |
| Edit a Bot template before creating a Bot | Apps, Bot templates | `node --test app/test/native.test.mjs` |
| Create, edit and delete skills | Apps, Skills | `node tools/visual/saving.mjs "Apps creates, edits and deletes a skill" "a new skill never replaces one with the same folder"` |
| Turn a category or a provider skill on or off, pick its Bots, read it and move it | Settings, Skills | `node tools/visual/saving.mjs "provider skills are on in Settings" "the Skills page"` |
| Connect Obsidian, and turn its skills on or off | Apps, Obsidian | `npm --prefix e2e test -- marketplace.spec.ts` |
| See where a skill comes from, and why the list is empty | Apps, Skills | `node tools/visual/saving.mjs "Apps shows where a skill comes from, and Escape goes back to it" "Apps says when skills load, cannot be read or are missing"` |
| Connect, manage and disconnect MCP servers | Apps | `npm run verify:live -- connectors` |
| Connect Slack, set up its triggers and delivery channels, and see its health | Apps, Slack | `npm run verify:live -- slack` |
| Health badges, Check now, Reconnect and recent tool errors | Apps | `npx vitest run test/connector-health.test.ts` |
| Run Skydocked in your own Fly.io or Hetzner account, with its state and cost | Settings, Boxes, BYO Cloud | `npm run verify:live -- byo-boxes` |
| See which cloud tokens are stored | Settings, Vault | `npm run verify:live -- byo-boxes` |
| Find a connector or a Google service, and sign in to Google | Apps, Ctrl Shift M | `node tools/visual/saving.mjs "Apps lists Google and the connectors, and Settings has the installed skills" "the search in Apps filters Google and the connectors" "a Google account signs in and is removed in Apps"` |
| Share, manage, apps, new Bot and computer dialogs | Their buttons | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "opens a dialog that Escape closes"` |
| Revisit Bots and preview a switch before committing | Ctrl+[ and Ctrl+], hold Ctrl and press Tab or Shift+Tab, Escape cancels | `node --test app/test/visits.test.mjs` |
| Append selected chat text, send from the header, change unread state or open the catalog | Ctrl+L, Ctrl+Enter, Ctrl+Alt+U, Ctrl+Shift+W | `npm --prefix e2e test -- desktop-shortcuts.spec.ts` |
| Resize docked panes and remember typing preferences | Drag the edge or focus it and press arrows, double-click to reset. Settings → General → spelling | `npm --prefix e2e test -- desktop-shortcuts.spec.ts` |
| Open the room form, zoom or enter full screen | Ctrl+Shift+N, Ctrl+plus/minus/0 and F11 in the desktop window | `npm --prefix e2e test -- desktop-shortcuts.spec.ts` for the unavailable state and [native checks](../replica/test-plan.md) for window controls and room creation |
| Keyboard shortcuts | Ctrl /, ? | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "every listed shortcut runs without an error"` |
| Layout for narrow windows | Window width | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "below 1100" "below 900" "below 620" "resizing across every width"` |
| Everything is saved on this device | Reload | `node tools/visual/saving.mjs "a sent message and its reply survive a reload"` |
| Damaged saved data is kept, and the sample opens | Reload | `node tools/visual/saving.mjs "opens the sample and keeps the old copy"` |
| Put the sample data back | Settings, with `?demo` in the address | `node tools/visual/saving.mjs "Settings can put the sample back, and Cancel changes nothing"` |
| Screen readers hear new messages | Live region | `node tools/visual/saving.mjs "each new message of a Bot is announced once, and the rest of the conversation is not"` |
| Every button works | All Bots and tabs | `SKYDOCKED_PAGE=app/dist/index.html node tools/visual/interact.mjs "every button works for"` |

### iPhone app

The features of the iPhone app have their checks in `apps/mobile`. Run them there with `npm test` and `npm run test:live`:

- The list of Bots and rooms, which is the first screen: `test/bots.test.ts`
- **Settings > Providers**, **Usage** and **Permissions**: `test/settings.test.ts`
- The Android app: `test/android.test.ts`
- Make a new Bot in a Skydocked Home: `test/new-bot.test.ts`, `test/live/home.test.ts`
- Voice calls: `test/local-call.test.ts`, and by hand with `modules/local-call/README.md`
- Notifications, mutes, quiet hours and ntfy, in **Settings > General > Notifications**: `test/notifications.test.ts`, `test/live/notifications.test.ts`
- Save, edit, delete, test and import Vault entries, show a 2FA code, back up and restore, in **Settings > Vault**: `test/vault.test.ts`, `test/live/daemon.test.ts`
- `orbit://` links, and links that lead nowhere: `test/links.test.ts`, `e2e/links.yaml`
- **Ask Skydocked** and **Send to Bot** in Siri, Shortcuts and the share sheet: `test/inbox.test.ts`
- Edit, send and discard the draft of an email or a Slack message, in a chat: `test/draft-send.test.ts`
- Search, preview, share and delete workspace files, in **Settings > General > Library**: `test/library.test.ts`
- Group rooms in the list of Bots, and the pills for background workers in a chat and a room: `test/rooms.test.ts`
- Back up chats, share a chat as a web page, and import a file as read-only copies, in **Settings > General > Backup and import**: `test/backup.test.ts`
- Fill in or dismiss a Vault form in the chat: `test/vault-form.test.ts`, `test/live/daemon.test.ts`
- Open a Page from its card, below or beside the chat or in the whole screen: `test/pages.test.ts`, and `e2e/pages.yaml` in the iOS Simulator
