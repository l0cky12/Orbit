# Skydocked Home

## Keep working on this computer

Use Skydocked without signing in, or open **Settings → Account → Skydocked Home**. Use a trusted server that supports sync. Leave both workspace options unchecked. On an empty account, review your settings and choose **Upload settings**. Skydocked then synchronizes theme, accent, density, spell check and line wrapping. If settings differ, compare them before choosing. Disconnecting keeps your local work. See [ownership and recovery](local-first.md).

To carry a chat to another device, open it, choose **Check for a copy** and enter a separate strong passphrase twice. On the second computer, check for a copy and import it with the same passphrase. Imported copies are read-only and remain on the computer after disconnect. Remove the encrypted copy from Home after checking the import. Each account holds one copy at a time. Use file export for larger chats. No live conversations, Bots, credentials or scheduled jobs are automatically replicated.

## Remove a private sync device

In **Settings → Account → Manage sync**, check the sync device ID on the computers you still use. Each sign-in has its own ID. To remove an old or lost device, stop the private Home daemon on its server. Run `agentctl home sync-devices` there with the server's original `AGENTD_HOME`. Match the 16-character IDs and expiry dates against the devices you want to keep. Use `agentctl home revoke-sync <device-ID>` for the unwanted enrollment and list devices again before restarting the server.

These commands take the server's exclusive lock. Revocation ends future sync with that sign-in. It preserves local profiles, downloaded copies, settings on Home and separate remote workspace sessions. Someone with the account password can sign in again. If you suspect account compromise, also secure the server and credentials.

## Existing remote workspaces

The rest of this guide covers the earlier remote workspace. Choose **Open an existing remote workspace instead** to use it. This pauses local services and requires a working connection. Existing remote installations keep this selection on upgrade. Sign out to return to local operation. A prior move keeps its original local copy retired.

In this mode Skydocked Home keeps one working copy of your Bots on a private Skydocked Cloud box. Your desktop can be off when your laptop signs in. A scheduled routine can run while both are off. When you reopen the desktop, you get the laptop's saved work.

Local Skydocked still works without an account. To use Home, your operator must deploy Skydocked Cloud and the matching box image. Your plan needs one available box. The repository includes a [test setup](#try-the-round-trip-without-a-cloud-account) that needs no subscription.

## Move an existing installation

1. On the computer with your work, open Settings > Account. Create an account or sign in and choose a plan. If an operator has configured `cloudUrl`, Skydocked uses that service. Otherwise enter the trusted HTTPS service address in Skydocked Home.
2. Finish active work and answer pending approvals. Wait for any Bot and routine deletions to finish. Review [what moves](#what-moves), including the contents of your messages.
3. In Settings > Account, choose “Sign in to Skydocked Home” and enter the same email and password. Check “Move this installation to an empty Skydocked Home”. Choose “Sign in and move”. Skydocked stays open and changes to the account. The first sign-in can take a few minutes to provision the box. Retry if Skydocked says it is starting.
4. Check your Bots, a known conversation and the routine history. In Settings > Providers, add a key for the model you want to run on the box, or [sign in to a subscription](#providers-on-a-private-home) if your operator allows it. Your computer's model logins and keys stay local. Review any scheduled work that needs a provider, local file or connected service before relying on it.
5. Wait for “Bots saved to Skydocked Home” in Settings > Account. Check for unsent messages too. Quit the desktop and turn it off.
6. On the laptop, open Skydocked Home, select **Open an existing remote workspace instead**, leave the move box unchecked and sign in. Open the same chat and send a reply. Wait for the reply, change a Bot, wait for the save confirmation and quit Skydocked. Reopen the first computer and check both changes.

You can sign in on a new device before the move. Reading an empty account leaves it empty. Once you create work in it, Skydocked refuses to replace it. There is no automatic merge of two existing installations.

To join on an [iPhone](../apps/mobile/README.md#sign-in-to-skydocked-cloud), choose Skydocked Cloud on the connection screen. To join on a Linux server with no desktop, use the CLI. The password prompt reads without echo. Use your operator's service address in place of the example.

```sh
agentctl home login https://cloud.example.com me@example.com
agentctl home status
agentctl sessions
agentctl approvals
agentctl home logout
```

The CLI has its own device session in `$AGENTD_HOME/home-session.json`. It works without a local daemon. If Cloud says the workspace is starting, retry the login in a minute. `agentctl home init` creates a separate, single-account loopback host for development. Skip it when using managed Skydocked Cloud.

## Providers on a private Home

A single-account server initialized with `agentctl home init` can opt in with `SKYDOCKED_PRIVATE_HOME_CLI=1` on the daemon. Its devices can then save API keys, sign in to Codex, Claude Code and Grok, and install and sign in to coding agents. Without it, **Settings → Providers** says that the owner has not allowed this. Install the Codex, Claude Code and Grok executables on the server's PATH before starting it. Use a dedicated unprivileged user with a persistent private `AGENTD_HOME`, no personal CLI profiles or API keys, and a trusted HTTPS connection. Every signed-in device can manage and use the accounts, including any existing server sign-ins. Only enable this on a server and devices you control.

On a Skydocked Cloud that you run yourself, the operator allows Codex, Claude Code and Grok sign-ins for every new Home. API keys always work there, and coding agents do not. Build the box image with the three CLIs and set `HOME_CLI=1` on the control plane. Each account has its own box, so its sign-ins stay apart from those of other accounts. The setting is off by default, and boxes that are not a Home ignore it.

In **Settings → Providers**, choose a provider, then **Sign in** or **Add API key**. Follow the device-code prompt for Codex or Grok, or finish Claude's browser flow and paste the returned code into Skydocked. Select a model from that provider. If Codex, Claude Code or Grok is missing, check its version and PATH as the service user, because a device cannot install these. A device can install a coding agent that Skydocked offers, but it cannot add an agent of its own. An agent whose sign-in page only works on its own computer takes an API key here.

An added account uses its own server directory. Removing it deletes that local sign-in. It does not cancel a subscription or revoke sessions elsewhere. A pre-existing server account can only be disconnected from Skydocked. To disable new remote CLI account changes, unset the flag and restart the daemon. A box keeps the setting it was created with. Remove accounts first if you also want to stop existing Bots from using them.

## Connect apps

**Apps** on a signed-in device shows the apps of the computer that runs Home. The connections and their keys stay on that computer, and every signed-in device manages the same ones. [Connect an app through Skydocked Home](connectors.md#connect-an-app-through-skydocked-home) has the steps.

A signed-in device can connect, sign in to, turn off and disconnect the apps that Skydocked lists. The Home gateway marks each request that it forwards. For a marked request, the daemon refuses a local command, a server address of your choice and the sign-in of a command-line program. It also hides the connectors that you set up in those ways on the computer that runs Home. So a stolen device session cannot use **Apps** to run a command there.

A box image from before this feature refuses **Apps**. The page then says that Home runs an older version. Update the image, or the Skydocked that runs a private Home. Tailscale also needs a box image that includes it.

## What moves

| Data | Where it lives |
|---|---|
| Bots, their tasks and preferences, and the chat ID for each Bot | The Home profile. A new device reads the profile before it can save changes. |
| Chat and tool history, rooms, memories, shared dictionary, pages, background work and run history | SQLite on the Cloud box. Work started there can wait for approval on another device. |
| Timed routines and cron jobs | The box owns the schedule. The original copy stops scheduling before the import. |
| Routines saved from a Google Tasks or Calendar suggestion | The routine arrives paused with its run history. Google access and suggestion history stay on the original computer. To replace it, save any history you need, remove the old routine, then connect Google on Home and review a new suggestion. If Home needs an update, Skydocked stops the move before uploading the workspace. |
| Email, GitHub and webhook routines | The routine and its history arrive paused. The connection and webhook secret stay on the original computer. Use Run now or choose a timed schedule on desktop and resume it. |
| [Skill packs](reference.md#skill-packs-and-bot-templates) and Bot access | Downloads and approvals stay in the original workspace. Home needs its own GitHub connection to read private catalogs. Earlier tool results may still contain skill text. |
| Device settings, message drafts, permissions, local workspaces, attachment files, Vault, provider keys and connector logins | Stay on the original device. A file referenced in an old chat may be unavailable on the box. Files created on the box belong to that workspace. |
| Device sessions | The desktop shell and CLI keep private files. The iPhone uses Keychain. Skydocked Cloud stores hashes of device tokens. |

The move selects records by table and column. It excludes retired Bot chats and provider reasoning blocks and redacts known secrets. Content you put in a chat, tool result, memory or page can still include private information, such as a file path or quoted text. Review it before moving. The move accepts up to 128 MiB of JSON, including up to 8 MiB of desktop profile input. A refusal leaves the original work in place.

## When a connection drops

- A message draft stays on that device until you send it. On desktop, Settings > Account shows the number of drafts and the status of Bot changes. “Try again” reconnects. “Save now” retries a local edit. A disconnected device cannot run work on behalf of the account.
- If another device changed the Bot list first, the desktop keeps your unsaved version. Copy the change you want to keep before choosing “Reload saved bots”. Confirming that action discards the local Bot edits. You can then apply the change to the latest version. Message drafts stay put.
- A conflicting routine edit stays in its form. Copy your text before closing the form and reopening the latest routine. The form is not a durable offline queue.
- On iPhone, “Draft kept on this iPhone” confirms local storage. “Not sent” leaves a message available to edit or retry. An expired session keeps those drafts for the same account. Explicit sign-out warns before deleting them on the phone.
- Signing out on desktop leaves that account's drafts on the device. After a move, sign-out opens a new, separate local workspace. The original installation stays paused. Joining without a move returns to the previous local workspace on sign-out.

If the move loses its reply, sign in to the same account and choose the move again. Skydocked records an operation ID and freezes the original before the upload. The box commits the import and its receipt together. A retry gets the same result. A confirmed cancellation lets the source work again and blocks a late upload. Without a receipt the source stays paused, including after restart.

## Rollback

For ordinary use, sign out. The Cloud box continues to run. You can return by signing in.

To go back to the snapshot taken at the move, first have the operator permanently retire the Cloud workspace and prevent its scheduler from restarting. A suspended subscription or a disconnected computer can come back online. Neither retires the workspace. Preserve a separate copy of newer Cloud work before retirement. Restoring the original does not bring those changes back.

1. Sign out on the original desktop and quit Skydocked. Stop any independent local `agentd` service. Back up the original daemon directory and desktop data folder together. Keep each pair together if you have made several moves.
2. On the original machine run `agentctl home restore --server-retired` with `AGENTD_HOME` pointing at the paused source. The first installation normally uses `~/.agentd`. The command requires exclusive access. The flag records your confirmation. It cannot retire a remote box for you.
3. For the first move, with Skydocked still closed, rename the signed-out `home.json` in `${XDG_DATA_HOME:-$HOME/.local/share}/com.skydocked.Desktop` to an unused backup name. Without a selection file the desktop opens the original documents and session map. Keep the separate `local-1` folder. Later local generations use `local-N/agentd` and their matching `local-N` documents. For a later move, restore the signed-out selection for that generation together with its directories.
4. Reopen Skydocked and check the expected Bot and chat before enabling routines. The restore pauses routines and advances cron jobs to their next future occurrence. It skips work that the old server may already have run.

## Check a schedule before leaving your computer off

On desktop, create a routine and check the host and provider above **Create**. A separate box listed under Boxes does not move a local schedule. Local checks need this computer awake and agentd running. On Home, the box must stay available. Hosting and provider fees can apply even when your computer is off.

Choose **Start paused**, then open the routine in **Routines**. Sign in to the same Home account on your iPhone. Choose **Run now** once with harmless instructions. This runs the actual job and can incur charges. Compare the run time and reply on both devices before choosing **Resume**. Check the next **On schedule** result separately to confirm the schedule fired.

## Try the round trip without a Cloud account

On Linux with Node 24, in a clean checkout, run the following commands. You also need a checkout of the private Skydocked-cloud repository, which holds the control plane. The test creates disposable directories and two test subscriptions. It uses the real control plane, bridge and daemon with stand-ins for billing, hosting and model calls.

```sh
npm ci
export SKYDOCKED_CLOUD=/path/to/Skydocked-cloud
npm run verify:live -- home
npx vitest run test/home-continuity.test.ts test/home-profile.test.ts test/home-gateway.test.ts test/cli-home.test.ts
```

For the packaged path, build the same image that runs on the host. This test uses Docker host networking on Linux. It starts and removes two temporary containers. The mobile flag signs in with the iPhone client code under Node. The test keeps the device session in memory.

```sh
npm --prefix apps/mobile ci
docker build --tag orbit-box:home-test --file docker/orbit-box-debian13/Dockerfile .
SKYDOCKED_HOME_TEST_IMAGE=orbit-box:home-test SKYDOCKED_HOME_TEST_MOBILE=1 npm run verify:live -- home
```

Look for `PASS home` and inspect `artifacts/verify-live/report.json`. The test checks a fresh login, task progress, search, memory, Bot ownership, an unattended run, event history, a stale edit, a service outage and restart, revocation and a second account. A headless CLI checks the same chat and memory. The daemon tests also drop an import reply, restart both ends and retry. They exercise rollback and an approval handed to another device.

With the mobile flag, the iPhone client pairs, checks for empty history and loses network access before the slot. After reconnecting it checks for exactly one run and one matching fake reply, then repeats the check after a box restart. It also retries a message and verifies that the desktop sees one copy. This runs under Node and does not verify a powered-off laptop, physical phone or push delivery.

By default the test advances the slot in the database. To wait for an actual one-minute interval with a local test host, run the following after installing the root and mobile dependencies. The report includes the marker, run ID, scheduled time, start time and reconnect time.

```sh
SKYDOCKED_HOME_TEST_REAL_SLOT=1 SKYDOCKED_HOME_TEST_MOBILE=1 npm run verify:live -- home
```

For the client checks, build the daemon first. The desktop tests need Chromium and the [Linux desktop build dependencies](install.md). The mobile tests run the iPhone client code under Node.

```sh
npm run build
npm --prefix app ci
npm --prefix app run build
npm --prefix app test
(cd src-tauri && cargo test --locked --test home)
npm --prefix apps/mobile ci
npm --prefix apps/mobile test
npm --prefix apps/mobile run test:live
```

## Why one daemon

The [prototype](../prototypes/home.ts) ran each design five times on Linux with Node 24.22.1 and 14 available CPUs. It used separate disposable directories, real daemons and the fake provider. Run `npx tsx prototypes/home.ts` to produce JSON with each result and timing range. These medians measure local operations. They exclude WAN latency, billing and VM provisioning.

| Design | Setup | First laptop read | Restart and read | Concurrent edits visible on A | Starts for one due time |
|---|---:|---:|---:|---:|---:|
| One running daemon | 111.47 ms | 1.96 ms | 77.14 ms | 2 of 2 | 1 |
| Server holds a SQLite snapshot | 98.06 ms | 79.15 ms | 68.67 ms | 1 of 2 | 2 |
| Direct peer, desktop off | 102.74 ms | 98.48 ms, empty | 81.21 ms | 1 of 2 | 1 after A returned |

Setup includes creating a routine and writing and reading a memory. Handoff measures opening B and reading the saved memory. Recovery starts after the daemon stops. Each design reopened its last durable state in all five trials.

The shared daemon and snapshots delivered both sequential edits. The snapshot prototype copied 1,179,648 bytes per round trip for this small database. It lost the first writer's concurrent edit and started the same slot twice in every trial. A production replica design would also need a merge protocol, deduplication and a scheduler lease. A peer had no way to reach A, so B missed A's work every time. The direct design also had no scheduler while both devices were off.

One running daemon needs one persistent volume and one active compute instance per account. A 30-day month uses 720 instance-hours. Fly defaults to two shared CPUs, 2 GiB RAM and 10 GB of encrypted storage. Hetzner defaults to a cx23 server and charges even while it is stopped. Add traffic, backups and model use at the operator's rates. No real hosting or billing charges were measured. Snapshot storage alone costs less compute but still needs an online worker to run unattended jobs.

### How the shared copy works

The desktop shell opens the selected account at startup, changes accounts without a restart, and keeps the device token out of the webview. The phone and CLI connect separately. The control plane resolves the account's one box. It signs each request for that box. The bridge checks the signature and forwards supported paths to the local daemon. The daemon owns SQLite, approvals and the scheduler.

Saving a Bot list compares the account revision inside the same transaction that stores the Bot preferences and chat IDs. The visible desktop checks for a new revision every 15 seconds and on focus. It leaves dirty changes alone. Chat events stream separately. To detect stale edits, pauses and deletes, [send the version read by the editor](reference.md#routines). Only requests with `baseUpdatedAt` get a conflict when that version changes. Timed runs record the routine and scheduled time in a transaction and skip a slot already recorded. The existing scheduler can skip slots when the previous run is busy. External services can still fail after receiving a request. A single recorded run cannot guarantee exactly one external side effect.

### Platform coverage

| Platform | Checked here | Still needed |
|---|---|---|
| Linux x86-64 | Native desktop with isolated data folders, Rust integration, Chromium UI checks, CLI and Docker | Operator staging with a deployed service and real storage recovery |
| Headless Linux | CLI login and shared history, service restart, Debian box with both clients closed | Provisioning and recovery on a paid Fly or Hetzner account |
| iPhone | Expo iOS bundle export, sign-in, draft recovery, duplicate-send handling and live daemon tests under Node | Run the app on an iPhone or iOS Simulator and check Keychain and background behavior |
| macOS | No native build run | Port Linux-specific desktop services and sandbox integration, package and test sign-in, sleep and resume |
| Windows | No native build run | Replace Unix file modes and process controls with Windows equivalents, port desktop services and sandboxing, package and test |

## Settings and execution on Home

Upgrade the Home server (including the box image for managed deployments) before updating the desktop app. Restart the daemon after changing flags. If support cannot be checked, reopen Settings after reconnecting. [Deployment parity and verification](home-parity.md) lists the checks and limitations.

- [Providers](home-providers.md) searches all available runtimes and accounts. [Custom commands](home-acp.md) require a local sandbox.
- [Boxes](home-boxes.md) uses the server's network. A dedicated private Home requires `SKYDOCKED_PRIVATE_HOME_BOXES=1`. This gives every signed-in device host administration and potentially billable provisioning rights.
- Permission rules on a private server are read-only unless its owner sets `SKYDOCKED_PRIVATE_HOME_PERMISSIONS=1`. This allows every signed-in device to change approval requirements. Enable only on a trusted, single-owner Home. Removing the flag leaves existing rules in effect.
- All signed-in devices can set or remove weekly Bot and routine limits. These are shared workspace preferences. Enforce spending limits with the billing provider. Only the server can select its local fallback model.
- Create a separate Home Vault with a strong, unique passphrase. Save it outside Skydocked. To transfer supported items manually, use an encrypted Vault backup. Backups containing Bot forms must be restored locally. Lock before leaving the device. See [security boundaries](../SECURITY.md#home-vault).
