# Desktop ownership, sync and recovery

**Signing in to sync leaves the local workspace running.** On a compatible private Home it synchronizes five settings. A separate action transfers one encrypted, read-only chat copy. Active conversations, workspace changes, accounts, memory, skills and automations do **not** continuously replicate. The managed Cloud controller lives outside this repository and needs its own sync enrollment support. Existing remote workspaces remain available through an explicit selection.

## How routing changed

At `0e11df14` the desktop supervised agentd and used its authenticated API, local documents, SQLite database and credential stores. Docker, cloud computers, chat, memory, skills and Vault were already local. Compare that tree with `67fcd7c0` (remote workspace), `4ce182f3` (account switching) and `b03ba11c` (move protection). History here is source evidence. The preview and nightly tags do not establish which releases individual users installed.

Before these changes, sign-in selected a different connection. The desktop stopped the local daemon, rebound sessions and documents, and sent ordinary requests to an account gateway. Its explicit allowlist protects remote execution. A local installation and a server can have very different credentials and resources. On the pre-#472 build, opening Boxes and Vault reproduced “No such Home endpoint” against a disposable private Home. Forwarding more requests can configure a server but cannot restore access to the original computer during an outage. The local network relay in the two home-route modules handles opted-in egress. It does not select the desktop workspace.

Upstream #472 added [remote capabilities](home-parity.md). This branch preserves those checks for explicit remote sessions. The CLI Home client, phone and remote desktop still use network authentication, account-scoped data, server-side scheduling and remote approvals. In remote mode the app checks capabilities, disables device-only actions, uses the server's accounts and reroutes chat, profile refreshes, follow-ups, meetings, files, tools and app integrations. Remote failure never starts a second local copy of that workload.

```mermaid
flowchart LR
  UI[Desktop] --> IPC[Local native connection]
  IPC --> Docs[Device documents and sessions]
  IPC --> D[Local agentd]
  D --> DB[Local database and keyring]
  D --> Exec[Chosen provider, command or host]
  UI --> Sync[Sync worker]
  Sync --> Native[Native enrollment and session check]
  Native --> G[Private Home gateway]
  G --> Rows[Account settings and encrypted copy]
  UI -. explicit remote selection .-> Remote[Remote workspace client]
  Remote --> Gate[Workspace gateway with capability checks]
  Gate --> Server[Remote agentd and separate stores]
```

See [desktop selection](../src-tauri/src/home.rs), [enrollment](../src-tauri/src/home/sync.rs), [sync worker](../app/src/native/preference-sync.ts), [gateway](../src/home/gateway.ts) and [account storage](../src/home/sync.ts). Sync enrollment does not run the move, pause follow-ups, switch sessions or touch the local daemon's token. The main window checks every 15 seconds and after edits. Closing the app ends the worker.

## Feature parity matrix

The first column of behavior describes the source baseline. “Connected” means ordinary sync enrollment. “Local” in a state column means it uses the same local code and prerequisites, including an external service when selected. It does not assert a live test of every action. **Integration** uses production components with disposable profiles. **Simulated** identifies substituted services or UI. **Unverified** indicates a path inferred from code. See the [feature map](feature-map.md) for individual commands, endpoints and the wider test inventory.

| Feature | Original local | Current local | Home connected | Home unavailable | Root cause | Fix | Verification |
|---|---|---|---|---|---|---|---|
| General | Device settings | Device settings | Five fields sync | Local, pending edits | Workspace switch changed documents | Separate enrollment | Integration, two profiles |
| Providers, keys and subscriptions | Local adapters | Search, named accounts, CLI profiles | Local | Local | Server policy replaced device catalog, separate setup paths | [Provider matrix](provider-parity.md) | Integration with fixtures, paid access unverified |
| Models, defaults, custom endpoints and pricing | Provider selection | Pin model and account | Local | Local, discovery can fail | Missing catalog could drop a pin | Preserve selection, show source rates only | Unit and simulated browser |
| Voice and dictation | Device audio | Device or speech service | Local | Local | Server cannot own microphone | Keep device bridge | Page and native tests, hardware unverified |
| Account | Local profile | Optional enrollment | Sync status and transfer | Disconnect or retry | Sign-in used to replace workspace | Independent credentials | Integration |
| Usage and limits | Local activity | Daemon ledger | Local | Local | Gateway had no weekly limit route | Keep local ledger | Page integration, metering external |
| Bot and instructions | Local Bots | Local documents | Local | Local | Remote profile replaced roster | Keep Bot and session IDs | Native and simulated editor |
| Memory | Local facts | Local database | Local | Local | Remote daemon selected a different database | Retain database | Native and page integration |
| Skills, packs and marketplaces | Local directories | Local installation | Local | Local, downloads need network | Registry and executable trust belong to host | Never apply from sync | Simulated marketplace, page integration |
| Boxes and host placement | Docker, VMs added later | Local and remote hosts | Local | Local, host must answer | Gateway rejected host management | [Infrastructure matrix](boxes-parity.md), reserve before setup | Live Linux Docker management, simulated native and VM contracts |
| BYO Cloud | Fly and Hetzner | Separate cloud accounts | Local | Provider network required | Gateway lacked BYO operations | Keep direct adapter | Simulated lifecycle |
| Permissions and approvals | Tool decisions | Device grants | Local | Local | Remote policy differs | Keep grants local | Gateway and daemon tests |
| Vault and website logins | Local store | Lock, edit, search, backup | Local | Local | Local Vault had no remote route | [Vault security model](vault-parity.md) | Synthetic login and native contracts |
| Payment | Card storage | Storage only | Local | Local | No trusted payment consumer | No automated spending | Partial, spending unsupported |
| Chats and history | Local sessions | Local database | Local, manual copy | History remains available | Remote sessions displaced local ones | Keep sessions, import inert copies | Native chat and browser transfer with simulated messages |
| Projects, rooms, teammates and workspaces | Local room and session state | Existing workspace model | Local | Local | Remote account changes scope | Preserve scope | Room browser tests simulated, no separate project replication |
| Library, files, attachments, Pages and drafts | Local files and records | Existing paths | Local | Local | Files belong to selected computer | Keep paths and handles here | Simulated browser and native file checks |
| Custom ACP agents | Added after baseline | Registry, commands, tests | Local | Local, adapter may need network | Agent maintenance restricted remotely | [ACP setup and trust](acp-parity.md) | Real Linux processes, simulated inference |
| Tools, local commands and computer use | Host tools | Permission and sandbox checks | Local | Local | Host privileges cannot be forwarded safely | Preserve execution target | Daemon integration, live desktop control unverified |
| Remote commands and screens | Selected Box | Selected Box | Same Box | Needs host, no fallback | Device placement | Retain assignment | Simulated hosts |
| Routines, triggers, reminders and follow-ups | Local scheduler | Local scheduler | Local | Local | Remote sign-out could pause work | Sync logout only revokes sync | Daemon and browser tests, external triggers unverified |
| Apps, MCP, calendar, Slack and Google | Local connectors | Local accounts | Local | Service access required | Remote connector restrictions | Keep local authorization | Simulated service contracts |
| Search, notifications, shortcuts and window state | Device | Device | Local | Local | Device context and OS integration | Keep local | Simulated UI, OS integration unverified |
| Calls, meetings, local model management and tunnels | Varies by version | Device or selected service | Local | Service access required | Device hardware and network | Keep local bridge | Partial, live services unverified |
| Remote workspace, move and mobile | Absent | Explicit remote option | Separate session | Remote work unavailable | One server owns execution | Preserve existing recovery path | Native move tests, managed deployment blocked |
| Continuous active workspace sync | Absent | Absent | Missing | No automatic replay | No portable operation log for these records | No implicit overwrite or execution | Unimplemented |

## Synchronization policy

| Data type | Local ownership | Sync behavior | Conflict policy | Security requirements |
|---|---|---|---|---|
| Theme, density, accent, spelling, line wrapping | Saved per profile | Automatic after initial confirmation | Merge disjoint changes, ask on overlaps | Strict enum and boolean schema, authenticated transport |
| Other preferences and model choices | Device | None | Keep local | Never change command, send shortcut or destination on another device |
| Conversations and messages | Active local session | One user-requested history copy up to 2 MiB | Reject replacement, deduplicate import, retain original | Passphrase encryption, account binding, read-only import |
| Projects, rooms, workspace membership and drafts | Local | None | No merge | Avoid mixing identities and pending actions |
| Files, voice data, library and attachments | Local paths and bytes | No automatic upload | Keep local | Exported chat may include names and message content |
| Provider configuration and account metadata | Local provider store | None | Choose accounts separately | Verify endpoint and sign in on each device |
| API keys, tokens, OAuth, SSH, OS keyring | Device or selected service | None | Reconnect | Never put in a sync record |
| Skills, ACP and other executable configuration | Installation | None | Install and authorize independently | No automatic install or execution |
| Memory and instructions | Device database | None | No merge | Can include private data and affect tool use |
| Bots, routines, queues and triggers | Single executing daemon | None | No scheduling from copies | No duplicate execution from sync |
| Permissions, approvals and device access | Device | None | Reauthorize locally | No replicated grants |
| Box definitions, hosts, placement and resources | Device and provider | None | Inspect provider before retry | Verify host identity, credentials and ownership |
| Vault, Website Logins, payment and lock state | Device | None | Separate encrypted manual backup | No Home key escrow, see Vault recovery |
| Usage, logs, caches, downloads and running processes | Device | None | Recompute locally | No telemetry or diagnostic payload in sync |

The server can read the five preferences. It sees copy size, timing and account identity. The desktop encrypts the validated export with the age library and a separate passphrase. Use a unique high-entropy passphrase. Someone with the ciphertext can try guesses offline. Home cannot recover the passphrase or revoke downloaded copies. Review the chat first. A user can paste confidential material into chat, and the receiving profile stores the imported copy like ordinary history. This feature provides no protection against a compromised desktop or another process with the same OS authority.

## Recovery and upgrade

1. Before an upgrade, close Skydocked on each machine and preserve the desktop data directory, agentd home, OS keyring and host configuration together. Protect backups as credentials. Use the separate passphrase-protected Vault backup. Never publish a profile, log or raw test directory.
2. A local installation opens its existing documents and sessions. Signing in without either workspace option saves a separate private enrollment. It does not copy, renumber, replace or delete local records. For an empty account, review the five values and choose **Upload settings**. A new account, missing checkpoint or unreadable checkpoint requires confirmation before the first upload. When two copies differ on first use, review them before choosing. An offline installation can still open and edit local data.
3. For an existing **remote-only** installation, open the remote workspace deliberately, export history and check the export before signing out. Sign out to return to local mode. Import into read-only copies and check the preview for duplicates. Keep the remote workspace for data unavailable through export, including active sessions, memory, skills and scheduled jobs. There is no automatic conversion of a remote database to a functioning local workspace. Do not enable a second copy of a scheduled job.
4. If you previously chose **Move**, keep the original installation retired. The generation marker chooses a new local directory on sign-out. Never remove that marker to reactivate the old scheduler. Follow the [move and recovery guide](skydocked-home.md) for interrupted moves. Ordinary sync never starts a move.
5. For conflicting profiles keep both originals. A transfer retains exported Bot ID, message IDs and supported timestamps, strips runtime-only fields and creates a separate imported copy. It cannot resume a running chat. Check for an existing encrypted copy before retrying a transfer. Remove it only after checking the receiving device. Removing the server copy leaves downloaded copies alone.
6. If Home is offline, leave the device enrolled and retry later. Disconnect removes the local session and attempts remote revocation. If offline, an outstanding token may remain valid until expiry. On a private server, [remove the old sync device](skydocked-home.md#remove-a-private-sync-device) if necessary. Private sessions expire after 14 days. The server keeps only token digests and expiry times in a separate `home-sync-devices-<account UUID>.json` file. The workspace device list never receives a sync grant. When restoring an older server backup, do not restore old grants. Stop the server, set the sync grant file aside securely and re-enroll the devices you still trust. Disconnect and sign in again after expiry. An unreadable enrollment can be set aside for recovery. Protect that file like a password. Malformed preference checkpoints are preserved under a separate document name before consent is requested.
7. After switching accounts, the desktop keeps its local workspace. An account change does not create an OS security boundary. Use separate OS profiles for separate people. A change of server or account invalidates the old merge base. Before publishing to a different empty account, review and confirm. Previously imported histories stay local and require a new explicit action to send.

## Experiments and independent review

| Decision | Alternatives and success condition | Observation and outcome |
|---|---|---|
| Where requests execute | Compare switching the whole API with retaining local IPC. Boxes and Vault must survive an outage. | Old gateway returned 404. Independent enrollment kept the same daemon, login and Box placement. |
| Offline writes | Compare replacing a snapshot with comparing revisions and merging fields. Two editors must retain disjoint changes. | Stale revisions get 409. Field comparison merges separate edits. Overlapping changes need a decision bound to both observed versions. After a restart the second profile displayed Green and Pink. Choosing Green persisted on both profiles. |
| Crash and lost response | Compare recording only a successful write with journaling before PUT. An undo must survive a second outage. | Repeated outage tests lost the undo with the old base. Save the observed remote snapshot and attempted local and merged values before sending. Ambiguous peer reversals require review. |
| Deletion and recovery | A stale client must not recreate deleted data or overwrite a restored server. | Clearing keeps a versioned empty record. A lower revision or different contents at the same version require review. |
| Provider identity | Compare implicit default and pinned account after model discovery fails. | A fallback row dropped the pin. The configured model now retains an explicit account across a default change. Keyless accounts upgraded to authenticated access require credentials even after an interrupted save. |
| Agent execution | Compare whitespace parsing and ordered arguments. A real process must complete a turn without inheriting unrelated credentials. | ACP fixtures preserved spaces. Pi and OpenCode ran with isolated profiles and simulated inference. |
| Host lifecycle | Compare in-memory checks with persistent placement before effects. A failed write must prevent creation. | Real placement files and simulated hosts reproduced duplicate setup, stale deletes, missing VM records and owner mismatches. Serialize target changes, verify the private owner label and bind deletion to the observed container and mounted volumes. |
| Credential boundaries | Compare tool substitution with approved service-specific consumers. A Bot must never read a Vault field through a generic tool. | Synthetic checks reject substitution. Login aliases and imported titles were removed from model-facing metadata. Same-OS-owner compromise remains outside this boundary. |
| History | Compare uploading workspace state with an explicit read-only copy. Import twice without enabling anything. | Production import validation prevents runtime metadata from crossing. Encrypting structured JSON once keeps near-limit escaped messages within the transport limit. |

Review also covered late replies after disconnect, damaged enrollment, denied writes, stale conflict decisions, device revocation, legacy ACP configuration, expired sign-in, and the distinction between workspace and sync grants. Contract tests check both methods for each sync resource and separate workspace and sync authorization across server versions. See the [decision log](local-first-decisions.tsv). Review evidence and limits belong with the tests above. No third-party security certification is implied.

## Verification

Follow the [two-profile procedure](../app/.agents/skills/verify/features/home-parity.md) and the subsystem guides linked above. The browser uses a built app, two independent native runtimes, separate on-disk profiles, two local daemons and a disposable private Home. It substitutes Chromium for the native webview and supplies synthetic chat events. Opening a Settings page verifies routing and rendering. The action tests give stronger evidence for the individual operations they exercise. No production host, real billing account or live hosted inference is required.
